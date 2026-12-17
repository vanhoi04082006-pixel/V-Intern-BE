import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { createHash } from 'node:crypto';
import { AuditLog } from '../audit/entities/audit-log.entity';
import { InterviewMeetingService } from './interview-meeting.service';
import { RecruitmentService } from './recruitment.service';

export const INTERVIEW_VIDEO_BYTES = 1024 * 1024;
const allowedAge = 'createdAt >= DATEADD(day,-7,SYSUTCDATETIME())';
const checksum = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

@Injectable()
export class InterviewVideoService implements OnApplicationBootstrap, OnApplicationShutdown {
  private timer?: NodeJS.Timeout;
  private cleanup?: Promise<unknown>;
  private readonly logger = new Logger(InterviewVideoService.name);

  constructor(private readonly db: DataSource, private readonly config: ConfigService,
    private readonly meetings: InterviewMeetingService, private readonly recruitment: RecruitmentService) {}

  enabled() { return this.config.get('INTERVIEW_VIDEO_ENABLED') === 'true'; }

  onApplicationBootstrap() {
    if (!this.enabled() && this.config.get('INTERVIEW_VIDEO_RETENTION_ENABLED') !== 'true') return;
    this.timer = setInterval(() => {
      if (this.cleanup) return;
      this.cleanup = this.db.query(`WITH expired AS (
        SELECT TOP (10) sessionId,id FROM interview_video_segments WHERE createdAt < DATEADD(day,-7,SYSUTCDATETIME()) ORDER BY createdAt,sessionId,id
      ) DELETE FROM expired;`)
        .catch(() => this.logger.warn('Interview video retention sweep failed'))
        .finally(() => { this.cleanup = undefined; });
    }, 60_000).unref();
  }

  async onApplicationShutdown() {
    clearInterval(this.timer);
    await this.cleanup;
  }

  async save(actor: string, sessionId: string, segmentId: string, video: Buffer | undefined) {
    if (!this.enabled()) throw new NotFoundException();
    if (!video || video.length < 4 || video.length > INTERVIEW_VIDEO_BYTES || video.readUInt32BE(0) !== 0x1a45dfa3) {
      throw new BadRequestException({ code: 'INTERVIEW_VIDEO_INVALID' });
    }
    return this.db.transaction('SERIALIZABLE', async em => {
      const session = await this.meetings.lockOwn(em, actor, sessionId, 'recruitment.answer.own');
      await em.query(`DECLARE @ret int; EXEC @ret=sys.sp_getapplock @Resource=N'vintern.interview-video.capacity',
        @LockMode='Exclusive', @LockOwner='Transaction', @LockTimeout=2000;
        IF @ret<0 THROW 51000,'Video storage busy',1;`);
      const [prior] = await em.query('SELECT media FROM interview_video_segments WHERE sessionId=@0 AND id=@1', [session.id, segmentId]);
      if (prior) {
        if (checksum(prior.media) !== checksum(video)) throw new ConflictException({ code: 'INTERVIEW_VIDEO_DUPLICATE' });
        return { saved: true };
      }
      if (session.status !== 'in_progress' || !session.expiresAt || session.expiresAt.getTime() <= Date.now()) {
        throw new ConflictException({ code: 'INTERVIEW_VIDEO_SESSION_CLOSED' });
      }
      const [budget] = await em.query('SELECT COUNT(*) AS pieces, COALESCE(SUM(mediaBytes),0) AS bytes FROM interview_video_segments WHERE sessionId=@0', [session.id]);
      if (Number(budget.pieces) >= 90 || Number(budget.bytes) + video.length > 24 * INTERVIEW_VIDEO_BYTES) {
        throw new ConflictException({ code: 'INTERVIEW_VIDEO_LIMIT' });
      }
      const [allocation] = await em.query('SELECT COALESCE(SUM(mediaBytes),0) AS bytes FROM interview_video_segments');
      if (Number(allocation.bytes) + video.length > 256 * INTERVIEW_VIDEO_BYTES) throw new ConflictException({ code: 'INTERVIEW_VIDEO_STORAGE_LIMIT' });
      await em.query('INSERT INTO interview_video_segments(sessionId,id,media) VALUES(@0,@1,@2)', [session.id, segmentId, video]);
      if (!Number(budget.pieces)) {
        await em.insert(AuditLog, { actorId: actor, action: 'interview.video.started', targetType: 'interview_session', targetId: session.id });
      }
      return { saved: true };
    });
  }

  async list(actor: string, candidate: string) {
    await this.recruitment.getCandidateProfile(candidate, actor);
    const sessions = await this.db.query(`SELECT id,attemptNumber,status,roleCode,startedAt,submittedAt
      FROM interview_sessions WHERE userId=@0 AND status NOT IN('created','in_progress')
      ORDER BY attemptNumber DESC, createdAt DESC, id`, [candidate]);
    if (!this.enabled()) return { sessions, items: [] };
    const items = await this.db.query(`SELECT v.id,v.sessionId,v.createdAt,s.attemptNumber
      FROM interview_video_segments v JOIN interview_sessions s ON s.id=v.sessionId
      WHERE s.userId=@0 AND s.status NOT IN('created','in_progress') AND v.${allowedAge}
      ORDER BY s.attemptNumber DESC,v.createdAt,v.id`, [candidate]);
    return { sessions, items };
  }

  async read(actor: string, candidate: string, sessionId: string, segmentId: string): Promise<Buffer> {
    await this.recruitment.getCandidateProfile(candidate, actor);
    if (!this.enabled()) throw new NotFoundException();
    return this.db.transaction(async em => {
      const [row] = await em.query(`SELECT v.media FROM interview_video_segments v JOIN interview_sessions s ON s.id=v.sessionId
        WHERE s.userId=@0 AND s.id=@1 AND v.id=@2 AND s.status NOT IN('created','in_progress') AND v.${allowedAge}`,
      [candidate, sessionId, segmentId]);
      if (!row) throw new NotFoundException();
      await em.insert(AuditLog, { actorId: actor, action: 'interview.video.viewed', targetType: 'interview_session', targetId: sessionId, detail: JSON.stringify({ segmentId }) });
      return row.media;
    });
  }

  async authorizeTranscript(actor: string, candidate: string, sessionId: string) {
    await this.recruitment.getCandidateProfile(candidate, actor);
    const [row] = await this.db.query(`SELECT 1 AS present FROM interview_sessions
      WHERE id=@0 AND userId=@1 AND status NOT IN('created','in_progress')`, [sessionId, candidate]);
    if (!row) throw new NotFoundException();
    await this.db.getRepository(AuditLog).insert({ actorId: actor, action: 'interview.video.transcript_viewed', targetType: 'interview_session', targetId: sessionId });
  }
}
