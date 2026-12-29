import { ConflictException, ForbiddenException, HttpException, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash, randomUUID } from 'node:crypto';
import { DataSource, EntityManager } from 'typeorm';
import { AuditLog } from '../audit/entities/audit-log.entity';
import { PermissionsService } from '../rbac/permissions.service';
import { InterviewSession } from './entities/interview-session.entity';
import { RecruitmentProfile } from './entities/recruitment-profile.entity';
import { MEETING_CONSENT_VERSION, MEETING_POLICY_VERSION, MeetingIntent, MeetingStatus, meetingIntent, nextMeetingStatus } from './interview-meeting-policy';
import { MeetingMediaRegistry } from './speech/meeting-media.registry';

export interface MeetingRow {
  id: string; sessionId: string; status: MeetingStatus; version: number;
  policyVersion: string; consentVersion: string; consentedAt: Date;
  createdAt: Date; updatedAt: Date; leftAt: Date | null; turnGeneration: number;
}
export interface MeetingCommandOutcome {
  requestId: string; sessionId: string; meetingId: string;
  status: MeetingStatus; version: number; appliedAt: string;
}
const conflict = (code: string, message: string) => new ConflictException({ code, message });

@Injectable()
export class InterviewMeetingService {
  constructor(private readonly db: DataSource, private readonly config: ConfigService, private readonly permissions: PermissionsService, private readonly media: MeetingMediaRegistry) {}

  enabled() { return this.config.get<string>('INTERVIEW_MEETING_ENABLED', 'false') === 'true'; }

  browserSignalsEnabled() {
    return this.enabled() && this.config.get<string>('INTERVIEW_MEETING_SIGNALS_ENABLED') === 'true';
  }

  /** Internal only: caller must own a SERIALIZABLE transaction, never a request-supplied manager. */
  async lockOwn(em: EntityManager, user: string, sessionId: string, permission: string) {
    const [account] = await em.query("SELECT id FROM users WITH(UPDLOCK,HOLDLOCK) WHERE id=@0 AND status='active'", [user]);
    const access = account && await this.permissions.accessSnapshot(user, em);
    if (!access || !access.permissions.has(permission)) throw new ForbiddenException({ code: 'MEETING_ACCESS_REVOKED', message: 'Quyền truy cập phiên không còn hiệu lực.' });
    const session = await em.getRepository(InterviewSession).createQueryBuilder('s').setLock('pessimistic_write')
      .where('s.id=:sessionId AND s.userId=:user', { sessionId, user }).getOne();
    if (!session) throw new NotFoundException({ code: 'INTERVIEW_NOT_FOUND', message: 'Interview session not found.' });
    return session;
  }

  /** A departure is an observed policy event, not an assessment of the candidate's answers. */
  async fullscreenDepartures(user: string, sessionId: string, incidentId?: string) {
    return this.db.transaction('SERIALIZABLE', async em => {
      const permission = incidentId ? 'recruitment.answer.own' : 'recruitment.view.own';
      const session = await this.lockOwn(em, user, sessionId, permission);
      const ledger = em.getRepository(AuditLog);
      const criteria = { actorId: user, targetType: 'interview_session', targetId: session.id, action: 'interview.fullscreen.departure' };
      let count = await ledger.countBy(criteria);
      if (incidentId && count < 4 && session.status === 'in_progress' && session.expiresAt && session.expiresAt.getTime() > Date.now()) {
        const detail = JSON.stringify({ incidentId: incidentId.toLowerCase() });
        if (!await ledger.existsBy({ ...criteria, detail })) {
          await ledger.insert({ ...criteria, detail });
          count++;
          if (count === 4) {
            session.status = 'cancelled';
            await em.save(session);
            await em.update(RecruitmentProfile, {
              id: session.profileId, userId: user, currentInterviewSessionId: session.id, status: 'interview_in_progress',
            }, { status: 'failed' });
            await ledger.insert({ ...criteria, action: 'interview.fullscreen.limit_exceeded', detail: JSON.stringify({ count }) });
          }
        }
      }
      return { count, limit: 4, ended: count >= 4 };
    });
  }

  async room(em: EntityManager, sessionId: string): Promise<MeetingRow | null> {
    const rows: MeetingRow[] = await em.query(`SELECT id,sessionId,status,version,policyVersion,consentVersion,consentedAt,createdAt,updatedAt,leftAt,turnGeneration
      FROM interview_meetings WITH(UPDLOCK,HOLDLOCK) WHERE sessionId=@0`, [sessionId]);
    const row = rows[0];
    return row ? { ...row, id: row.id.toLowerCase(), sessionId: row.sessionId.toLowerCase() } : null;
  }

  async snapshot(user: string, sessionId: string) {
    return this.db.transaction('SERIALIZABLE', async em => {
      const session = await this.lockOwn(em, user, sessionId, 'recruitment.view.own');
      const expired: Array<{ id: string }> = await em.query(`UPDATE interview_speech_jobs SET status='interrupted',errorCode='SPEECH_INTERRUPTED',completedAt=SYSUTCDATETIME()
        OUTPUT inserted.id WHERE sessionId=@0 AND status='running' AND leaseUntil<=SYSUTCDATETIME()`, [sessionId]);
      for (const job of expired) await em.save(em.create(AuditLog, { actorId: user, action: 'interview.speech.interrupted', targetType: 'interview_speech_job', targetId: job.id,
        detail: JSON.stringify({ sessionId, reason: 'lease_expired', replayed: false }) }));
      const meeting = await this.room(em, sessionId), now = new Date();
      const status = session.status === 'in_progress' && session.expiresAt && session.expiresAt <= now ? 'expired' : session.status;
      const [currentTurn] = meeting ? await em.query(`SELECT id,questionId,kind,roomVersion,generation,promptHash,status,transcript,transcriptHash,createdAt,confirmedAt,errorCode
        FROM interview_meeting_turns WHERE meetingId=@0 AND generation=@1`, [meeting.id, meeting.turnGeneration]) : [];
      if (currentTurn) { currentTurn.id = String(currentTurn.id).toLowerCase(); currentTurn.questionId = String(currentTurn.questionId).toLowerCase(); }
      const [speechJob] = await em.query(`SELECT TOP(1) id,questionId,questionKind,operation,status,roomVersion,generation,workerId,
        createdAt,startedAt,completedAt,leaseUntil,heartbeatAt,provider,configuredModel,observedModel,audioDurationMs,executionMs,turnId,errorCode
        FROM interview_speech_jobs WHERE sessionId=@0 ORDER BY createdAt DESC,id DESC`, [sessionId]);
      if (speechJob) for (const key of ['id', 'questionId', 'workerId', 'turnId']) if (typeof speechJob[key] === 'string') speechJob[key] = speechJob[key].toLowerCase();
      return { enabled: this.enabled(), meeting, currentTurn: currentTurn ?? null, speechJob: speechJob ?? null, serverNow: now.toISOString(),
        effectiveStatus: status !== 'in_progress' ? status : meeting?.status ?? 'not_joined',
        interview: { id: session.id.toLowerCase(), status, attemptNumber: session.attemptNumber, startedAt: session.startedAt,
          expiresAt: session.expiresAt, submittedAt: session.submittedAt },
        policy: { version: MEETING_POLICY_VERSION, consentVersion: MEETING_CONSENT_VERSION, recordingEnabled: false,
          retainedRecordingEnabled: false, audioProcessing: 'transient_server_processing', rawAudioRetentionSeconds: 0,
          textFallbackAllowed: true, supervision: 'client_reported_events_only', browserSignalsEnabled: this.browserSignalsEnabled() } };
    });
  }

  /** Only SQL effects: journal, state and audit commit together. No external mutation/replay. */
  async command(user: string, sessionId: string, raw: unknown): Promise<MeetingCommandOutcome> {
    const intent = meetingIntent(raw);
    const hash = createHash('sha256').update(JSON.stringify([user.toLowerCase(), sessionId.toLowerCase(), intent])).digest('hex');
    const applied = await this.db.transaction('SERIALIZABLE', async em => {
      const session = await this.lockOwn(em, user, sessionId, 'recruitment.answer.own');
      const [prior] = await em.query(`SELECT actorId,requestHash,responseJson FROM interview_meeting_commands WITH(UPDLOCK,HOLDLOCK)
        WHERE sessionId=@0 AND requestId=@1`, [sessionId, intent.requestId]);
      if (prior) {
        if (prior.actorId.toLowerCase() !== user.toLowerCase() || prior.requestHash !== hash)
          throw conflict('MEETING_INTENT_CONFLICT', 'Mã yêu cầu đã được dùng cho nội dung khác.');
        // Acknowledges the original command only; the caller reads snapshot for current state.
        return { outcome: JSON.parse(prior.responseJson) as MeetingCommandOutcome, cancelMedia: false };
      }
      if (['join', 'resume'].includes(intent.action) && !this.enabled())
        throw new ServiceUnavailableException({ code: 'MEETING_DISABLED', message: 'Meeting chưa khả dụng. Bạn vẫn có thể tiếp tục phỏng vấn bằng văn bản.' });
      if (intent.action !== 'leave' && (session.status !== 'in_progress' || !session.expiresAt || session.expiresAt <= new Date()))
        throw conflict('INTERVIEW_NOT_ACTIVE', 'Phiên không còn hoạt động hoặc đã hết thời gian.');
      if (intent.action !== 'leave' && session.questionCount !== 10)
        throw conflict('MEETING_UNSUPPORTED_INTERVIEW', 'Phiên này chỉ hỗ trợ phỏng vấn bằng văn bản.');
      const room = await this.room(em, sessionId);
      if ((room?.version ?? 0) !== intent.expectedVersion)
        throw conflict('MEETING_VERSION_CHANGED', 'Phiên đã thay đổi trên một cửa sổ khác. Hãy tải lại trạng thái.');
      if (room && intent.action !== 'leave' && room.policyVersion !== MEETING_POLICY_VERSION && !(intent.action === 'join' && room.status === 'left'))
        throw conflict('MEETING_POLICY_CHANGED', 'Chính sách meeting đã thay đổi. Hãy rời phiên và xác nhận lại.');
      const [count] = await em.query('SELECT COUNT(*) total FROM interview_meeting_commands WHERE sessionId=@0', [sessionId]);
      if (count.total >= 256) throw new HttpException({ code: 'MEETING_COMMAND_LIMIT', message: 'Đã đạt giới hạn thao tác meeting; hãy tiếp tục bằng văn bản.' }, 429);
      const outcome = await this.apply(em, user, sessionId, intent, hash, room);
      return { outcome, cancelMedia: room !== null && room.status !== outcome.status && outcome.status !== 'active' };
    });
    if (applied.cancelMedia) this.media.cancelSession(sessionId);
    return applied.outcome;
  }

  private async apply(em: EntityManager, user: string, sessionId: string, intent: MeetingIntent, hash: string, room: MeetingRow | null) {
    const status = nextMeetingStatus(room?.status ?? null, intent.action), changed = !room || status !== room.status;
    const id = room?.id ?? randomUUID(), now = new Date().toISOString(), version = (room?.version ?? 0) + Number(changed);
    if (!room) {
      await em.query(`INSERT INTO interview_meetings(id,sessionId,status,version,policyVersion,consentVersion,consentedAt,createdAt,updatedAt)
        VALUES(@0,@1,@2,@3,@4,@5,CONVERT(datetime2,@6,127),CONVERT(datetime2,@6,127),CONVERT(datetime2,@6,127))`,
      [id, sessionId, status, version, MEETING_POLICY_VERSION, MEETING_CONSENT_VERSION, now]);
    } else if (changed) {
      await em.query(`UPDATE interview_meetings SET status=@1,version=@2,updatedAt=CONVERT(datetime2,@3,127),
        leftAt=CASE WHEN @1='left' THEN CONVERT(datetime2,@3,127) ELSE NULL END,
        consentedAt=CASE WHEN @4='join' THEN CONVERT(datetime2,@3,127) ELSE consentedAt END,
        policyVersion=CASE WHEN @4='join' THEN @5 ELSE policyVersion END,
        consentVersion=CASE WHEN @4='join' THEN @6 ELSE consentVersion END WHERE id=@0`,
      [id, status, version, now, intent.action, MEETING_POLICY_VERSION, MEETING_CONSENT_VERSION]);
      if (status !== 'active') await em.query(`UPDATE interview_meeting_turns SET status='cancelled',errorCode='MEETING_MEDIA_PAUSED',updatedAt=SYSUTCDATETIME()
        WHERE meetingId=@0 AND status='ready';
        UPDATE interview_speech_jobs SET status='cancelled',errorCode='SPEECH_CANCELLED',completedAt=SYSUTCDATETIME()
        WHERE meetingId=@0 AND status='running'`, [id]);
    }
    const response: MeetingCommandOutcome = { requestId: intent.requestId, sessionId: sessionId.toLowerCase(), meetingId: id.toLowerCase(), status, version, appliedAt: now };
    await em.query(`INSERT INTO interview_meeting_commands(sessionId,requestId,actorId,action,requestHash,responseJson)
      VALUES(@0,@1,@2,@3,@4,@5)`, [sessionId, intent.requestId, user, intent.action, hash, JSON.stringify(response)]);
    await em.save(em.create(AuditLog, { actorId: user, action: 'interview.meeting.' + intent.action, targetType: 'interview_session', targetId: sessionId,
      detail: JSON.stringify({ requestId: intent.requestId, meetingId: id, from: room?.status ?? null, to: status, version, changed, policyVersion: MEETING_POLICY_VERSION }) }));
    return response;
  }
}
