import {
  BadRequestException, ConflictException, HttpException, Injectable, Logger, NotFoundException,
  OnApplicationBootstrap, OnApplicationShutdown, ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource, EntityManager } from 'typeorm';
import { AuditLog } from '../audit/entities/audit-log.entity';
import { lockActiveAdmin } from '../rbac/active-admin';
import { InterviewMeetingTurnsService } from './interview-meeting-turns.service';
import { InterviewMeetingService, MeetingRow } from './interview-meeting.service';
import {
  MEETING_SIGNAL_LIMIT, MEETING_SIGNAL_POLICY, MEETING_SIGNAL_RETENTION_DAYS,
  meetingSignalTimestampAllowed, readMeetingSignal, readMeetingSignalConsent,
} from './meeting-signal-policy';

interface ConsentRow {
  granted: boolean;
  policyVersion: string;
  roomVersion: number;
  version: number;
}

@Injectable()
export class InterviewMeetingSignalsService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(InterviewMeetingSignalsService.name);
  private retentionTimer?: NodeJS.Timeout;
  private retentionRun?: Promise<void>;

  constructor(
    private readonly db: DataSource,
    private readonly config: ConfigService,
    private readonly meetings: InterviewMeetingService,
    private readonly turns: InterviewMeetingTurnsService,
  ) {}

  private enabled() {
    return this.meetings.browserSignalsEnabled();
  }

  onApplicationBootstrap() {
    if (!this.enabled() && this.config.get<string>('INTERVIEW_MEETING_SIGNAL_RETENTION_ENABLED') !== 'true') return;
    this.retentionTimer = setInterval(() => {
      if (this.retentionRun) return;
      this.retentionRun = this.purgeExpired().finally(() => { this.retentionRun = undefined; });
    }, 60000).unref();
  }

  async onApplicationShutdown() {
    clearInterval(this.retentionTimer);
    await this.retentionRun;
  }

  /** Bounded maintenance entry point. Contains no collection or scoring mutation. */
  async purgeExpired() {
    try {
      await this.db.query(`WITH expired AS (
        SELECT TOP (1000) meetingId,id FROM interview_meeting_signals
        WHERE receivedAt<DATEADD(day,@0,SYSUTCDATETIME()) ORDER BY receivedAt,meetingId,id
      ) DELETE FROM expired`, [-MEETING_SIGNAL_RETENTION_DAYS]);
    } catch {
      this.logger.warn('Meeting signal retention failed.');
    }
  }

  async state(user: string, sessionId: string) {
    return this.db.transaction('SERIALIZABLE', async em => {
      await this.meetings.lockOwn(em, user, sessionId, 'recruitment.view.own');
      const room = await this.meetings.room(em, sessionId);
      return this.summary(room, room ? await this.consentRow(em, room.id) : null);
    });
  }

  async adminTimeline(actor: string, sessionId: string, query: Record<string, unknown>) {
    const rawPage = query.page ?? '1';
    if (Object.keys(query).some(key => key !== 'page') || typeof rawPage !== 'string' || !/^[1-9]\d{0,5}$/.test(rawPage)) {
      throw new BadRequestException({ code: 'MEETING_SIGNAL_PAGE_INVALID' });
    }
    const page = Number(rawPage), pageSize = 25;
    return this.db.transaction('SERIALIZABLE', async em => {
      await lockActiveAdmin(em, actor, 'settings.read');
      const [session] = await em.query(`SELECT m.id meetingId FROM interview_sessions s
        LEFT JOIN interview_meetings m ON m.sessionId=s.id WHERE s.id=@0`, [sessionId]);
      if (!session) throw new NotFoundException({ code: 'INTERVIEW_NOT_FOUND' });
      if (!session.meetingId) return { page, pageSize, total: 0, items: [] };
      const cutoff = new Date(Date.now() - MEETING_SIGNAL_RETENTION_DAYS * 86400000).toISOString();
      const selection = 'FROM interview_meeting_signals WHERE meetingId=@0 AND receivedAt>=CONVERT(datetime2,@1,127)';
      const parameters = [session.meetingId, cutoff];
      const [{ total }] = await em.query(`SELECT COUNT(*) total ${selection}`, parameters);
      const items = await em.query(`SELECT id,type,roomVersion,turnGeneration,observedAt,receivedAt ${selection}
        ORDER BY receivedAt DESC,id DESC OFFSET @2 ROWS FETCH NEXT @3 ROWS ONLY`, [...parameters, (page - 1) * pageSize, pageSize]);
      await em.save(em.create(AuditLog, {
        actorId: actor, targetType: 'interview_session', targetId: sessionId, action: 'interview.meeting.signals.viewed',
        detail: JSON.stringify({ page, count: items.length }),
      }));
      return { page, pageSize, total, items };
    });
  }

  async consent(user: string, sessionId: string, raw: unknown) {
    const input = readMeetingSignalConsent(raw);
    if (!input) throw new BadRequestException({ code: 'MEETING_SIGNAL_CONSENT_INVALID' });
    return this.db.transaction('SERIALIZABLE', async em => {
      const session = await this.meetings.lockOwn(em, user, sessionId, 'recruitment.answer.own');
      const room = await this.meetings.room(em, sessionId);
      if (input.granted) {
        this.requireEnabled();
        this.turns.active(session, room, input.roomVersion);
      }
      if (!room || room.version !== input.roomVersion) throw this.changed();
      const prior = await this.consentRow(em, room.id);
      if (input.consentVersion !== (prior?.version ?? 0)) throw this.changed();
      if (this.matchesRoom(room, prior) && prior.granted === input.granted) return this.summary(room, prior);
      if (!prior && !input.granted) return this.summary(room, null);

      const next: ConsentRow = {
        granted: input.granted, roomVersion: room.version, policyVersion: MEETING_SIGNAL_POLICY,
        version: input.consentVersion + 1,
      };
      const parameters = [room.id, next.roomVersion, next.version, next.policyVersion, next.granted];
      if (prior) {
        await em.query(`UPDATE interview_meeting_signal_consents SET roomVersion=@1,version=@2,policyVersion=@3,
          granted=@4,updatedAt=SYSUTCDATETIME() WHERE meetingId=@0`, parameters);
      } else {
        await em.query(`INSERT INTO interview_meeting_signal_consents(meetingId,roomVersion,version,policyVersion,granted)
          VALUES(@0,@1,@2,@3,@4)`, parameters);
      }
      await em.save(em.create(AuditLog, {
        actorId: user, targetType: 'interview_session', targetId: sessionId,
        action: next.granted ? 'interview.meeting.signals.granted' : 'interview.meeting.signals.revoked',
        detail: JSON.stringify({ roomVersion: next.roomVersion, consentVersion: next.version, policyVersion: next.policyVersion }),
      }));
      return this.summary(room, next);
    });
  }

  async record(user: string, sessionId: string, raw: unknown) {
    const signal = readMeetingSignal(raw);
    if (!signal) throw new BadRequestException({ code: 'MEETING_SIGNAL_INVALID' });
    return this.db.transaction('SERIALIZABLE', async em => {
      const session = await this.meetings.lockOwn(em, user, sessionId, 'recruitment.answer.own');
      this.requireEnabled();
      const room = await this.meetings.room(em, sessionId);
      this.turns.active(session, room, signal.roomVersion);
      const consent = await this.consentRow(em, room.id);
      if (!this.matchesRoom(room, consent) || !consent.granted || consent.version !== signal.consentVersion) throw this.changed();

      const [prior] = await em.query(`SELECT type,observedAt,receivedAt,roomVersion,consentVersion
        FROM interview_meeting_signals WHERE meetingId=@0 AND id=@1`, [room.id, signal.id]);
      if (prior) {
        if (prior.type !== signal.type || prior.observedAt.toISOString() !== signal.observedAt
          || prior.roomVersion !== signal.roomVersion || prior.consentVersion !== signal.consentVersion) {
          throw new ConflictException({ code: 'MEETING_SIGNAL_ID_CONFLICT' });
        }
        return { id: signal.id, receivedAt: prior.receivedAt.toISOString() };
      }
      if (!meetingSignalTimestampAllowed(signal.observedAt, new Date())) {
        throw new BadRequestException({ code: 'MEETING_SIGNAL_TIME_INVALID' });
      }
      const [{ total, recent }] = await em.query(`SELECT COUNT(*) total, COUNT(CASE WHEN receivedAt>=DATEADD(minute,-1,SYSUTCDATETIME()) THEN 1 END) recent
        FROM interview_meeting_signals WHERE meetingId=@0`, [room.id]);
      if (total >= MEETING_SIGNAL_LIMIT || recent >= 12) throw new HttpException({ code: 'MEETING_SIGNAL_LIMIT' }, 429);
      const [{ receivedAt }] = await em.query(`INSERT INTO interview_meeting_signals(meetingId,id,roomVersion,consentVersion,turnGeneration,type,observedAt)
        OUTPUT inserted.receivedAt VALUES(@0,@1,@2,@3,@4,@5,CONVERT(datetime2,@6,127))`,
      [room.id, signal.id, room.version, signal.consentVersion, room.turnGeneration, signal.type, signal.observedAt]);
      return { id: signal.id, receivedAt: receivedAt.toISOString() };
    });
  }

  private async consentRow(em: EntityManager, meetingId: string): Promise<ConsentRow | null> {
    const [row] = await em.query('SELECT granted,policyVersion,roomVersion,version FROM interview_meeting_signal_consents WHERE meetingId=@0', [meetingId]);
    return row ?? null;
  }

  private matchesRoom(room: MeetingRow, consent: ConsentRow | null): consent is ConsentRow {
    return !!consent && consent.roomVersion === room.version && consent.policyVersion === MEETING_SIGNAL_POLICY;
  }

  private summary(room: MeetingRow | null, consent: ConsentRow | null) {
    return {
      enabled: this.enabled(), policyVersion: MEETING_SIGNAL_POLICY, retentionDays: MEETING_SIGNAL_RETENTION_DAYS,
      granted: !!room && this.matchesRoom(room, consent) && consent.granted,
      roomVersion: room?.version ?? 0, consentVersion: consent?.version ?? 0,
    };
  }

  private requireEnabled() {
    if (!this.enabled()) throw new ServiceUnavailableException({ code: 'MEETING_SIGNALS_DISABLED' });
  }

  private changed() {
    return new ConflictException({ code: 'MEETING_SIGNAL_SCOPE_CHANGED', message: 'Phiên hoặc lựa chọn chia sẻ đã thay đổi.' });
  }
}
