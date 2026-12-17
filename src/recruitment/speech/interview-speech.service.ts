import { ConflictException, HttpException, Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash, randomUUID } from 'node:crypto';
import { DataSource, EntityManager } from 'typeorm';
import { AuditLog } from '../../audit/entities/audit-log.entity';
import { DomainWorkers } from '../../operations/domain-workers.service';
import { InterviewMeetingService } from '../interview-meeting.service';
import { InterviewMeetingTurnsService } from '../interview-meeting-turns.service';
import { inspectWave } from './audio-wave';
import { MeetingMediaRegistry } from './meeting-media.registry';
import { SpeechRuntimeService } from './speech-runtime.service';
import { SpeechTransportError } from './speech-http';

export interface SpeechUploadFile { buffer: Buffer; mimetype: string }
interface Intent { requestId: string; questionId: string; kind: 'main' | 'follow_up'; expectedVersion: number }
interface Claim extends Intent {
  id: string; sessionId: string; user: string; meetingId: string; generation: number; promptHash: string; leaseId: string;
  operation: 'stt' | 'tts'; promptText: string;
}
const fault = (code: string, status: number, message: string) => new HttpException({ code, message }, status);
function parseIntent(raw: unknown): Intent {
  const bad = (): never => { throw fault('SPEECH_REQUEST_INVALID', 400, 'Thông tin lượt ghi âm không hợp lệ.'); };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) bad();
  const row = raw as Record<string, unknown>, uuid = (value: unknown) => typeof value === 'string' && /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(value);
  if (Object.keys(row).some(key => !['requestId', 'questionId', 'kind', 'expectedVersion'].includes(key)) || !uuid(row.requestId) || !uuid(row.questionId) ||
    typeof row.kind !== 'string' || !['main', 'follow_up'].includes(row.kind) || typeof row.expectedVersion !== 'string' || !/^[1-9]\d{0,9}$/.test(row.expectedVersion) || Number(row.expectedVersion) > 2147483646) bad();
  return { requestId: (row.requestId as string).toLowerCase(), questionId: (row.questionId as string).toLowerCase(), kind: row.kind as Intent['kind'], expectedVersion: Number(row.expectedVersion) };
}

/** Short-lived HTTP speech work. SQL owns identity/fences; audio stays in memory and is never replayed after a crash. */
@Injectable()
export class InterviewSpeechService implements OnModuleDestroy {
  private readonly workerId: string;
  private readonly active = new Map<string, { sessionId: string; work: Promise<unknown> }>();
  private stopping = false;
  private readonly logger = new Logger(InterviewSpeechService.name);
  constructor(private readonly db: DataSource, config: ConfigService, private readonly runtime: SpeechRuntimeService,
    private readonly workers: DomainWorkers, private readonly meetings: InterviewMeetingService, private readonly turns: InterviewMeetingTurnsService,
    private readonly media: MeetingMediaRegistry) {
    const limit = Number(config.get('SPEECH_LOCAL_CONCURRENCY', '1'));
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 8) throw new SpeechTransportError('SPEECH_CONFIG_INVALID');
    this.workerId = workers.register('interview_speech', meetings.enabled() && (runtime.sttDescription.configured || runtime.ttsConfigured), limit);
  }
  async capabilities(user: string, sessionId: string) {
    const snapshot = await this.meetings.snapshot(user, sessionId);
    if (!snapshot.enabled) return { enabled: false, stt: { configured: false, available: false }, tts: { configured: false, available: false } };
    const state = await this.runtime.status();
    return { enabled: true, stt: { configured: state.stt.configured, available: state.stt.available, errorCode: state.stt.errorCode },
      tts: { configured: state.tts.configured, available: state.tts.available, errorCode: state.tts.errorCode } };
  }
  private observe() { this.workers.observe('interview_speech', this.active.size, this.stopping, true); }
  private async admit(user: string, sessionId: string, intent: Intent, inputHash: string, durationMs: number | null, operation: 'stt' | 'tts' = 'stt') {
    await this.workers.canPoll('interview_speech'); // Persists the boot-scoped worker before its FK is used.
    const hash = createHash('sha256').update(JSON.stringify([user.toLowerCase(), sessionId.toLowerCase(), intent, inputHash])).digest('hex');
    return this.db.transaction('SERIALIZABLE', async em => {
      const canClaim = await this.workers.beforeClaim(em, 'interview_speech');
      const session = await this.meetings.lockOwn(em, user, sessionId, 'recruitment.answer.own');
      const [prior] = await em.query('SELECT requestHash,operation,status,resultJson FROM interview_speech_jobs WITH(UPDLOCK,HOLDLOCK) WHERE sessionId=@0 AND requestId=@1', [sessionId, intent.requestId]);
      if (prior) {
        if (prior.requestHash !== hash || prior.operation !== operation) throw fault('SPEECH_INTENT_CONFLICT', 409, 'Mã yêu cầu đã được dùng cho một bản ghi khác.');
        if (prior.status === 'completed' && operation === 'tts') throw fault('SPEECH_AUDIO_NOT_RETAINED', 410, 'Âm thanh không được lưu. Chọn nghe lại để tạo yêu cầu mới.');
        if (prior.status === 'completed') return { replay: true as const, result: JSON.parse(prior.resultJson) as Record<string, unknown> };
        throw fault(prior.status === 'running' ? 'SPEECH_PENDING' : 'SPEECH_PREVIOUS_ATTEMPT_ENDED', 409, 'Hãy cập nhật trạng thái. Một bản ghi mới cần mã yêu cầu mới.');
      }
      const room = await this.meetings.room(em, sessionId); this.turns.active(session, room, intent.expectedVersion);
      const promptText = await this.turns.currentText(em, session, intent.questionId, intent.kind), promptHash = createHash('sha256').update(promptText).digest('hex');
      const descriptor = operation === 'stt' ? this.runtime.sttDescription : this.runtime.ttsDescription;
      if (!descriptor.configured) throw fault('SPEECH_DISABLED', 503, 'Giọng nói chưa được cấu hình; bạn có thể tiếp tục bằng văn bản.');
      if (!canClaim || this.stopping) throw fault('SPEECH_BUSY', 503, 'Xử lý âm thanh đang bận hoặc tạm dừng. Hãy thử lại sau hoặc trả lời bằng văn bản.');
      if (operation === 'stt' && room.turnGeneration >= 128) throw fault('MEETING_TURN_LIMIT', 429, 'Đã đạt giới hạn bản nháp; hãy tiếp tục bằng văn bản.');
      const [count] = await em.query('SELECT COUNT(*) total FROM interview_speech_jobs WHERE meetingId=@0', [room.id]);
      if (count.total >= 256) throw fault('SPEECH_JOB_LIMIT', 429, 'Đã đạt giới hạn yêu cầu giọng nói; hãy tiếp tục bằng văn bản.');
      const id = randomUUID(), leaseId = randomUUID(), generation = room.turnGeneration + (operation === 'stt' ? 1 : 0);
      const leaseUntil = new Date(Math.min(session.expiresAt!.getTime(), Date.now() + this.runtime.requestTimeoutMs + 5000)).toISOString();
      if (operation === 'stt') await em.query(`UPDATE interview_meeting_turns SET status='cancelled',errorCode='MEETING_TURN_SUPERSEDED',updatedAt=SYSUTCDATETIME() WHERE meetingId=@0 AND status='ready';
        UPDATE interview_meetings SET turnGeneration=@1 WHERE id=@0`, [room.id, generation]);
      await em.query(`INSERT INTO interview_speech_jobs(id,requestId,sessionId,meetingId,questionId,questionKind,operation,status,requestHash,inputHash,promptHash,roomVersion,generation,workerId,leaseId,leaseUntil,provider,configuredModel,audioDurationMs)
        VALUES(@0,@1,@2,@3,@4,@5,@17,'running',@6,@7,@8,@9,@10,@11,@12,CONVERT(datetime2,@13,127),@14,@15,@16)`,
      [id, intent.requestId, sessionId, room.id, intent.questionId, intent.kind, hash, operation === 'stt' ? inputHash : promptHash, promptHash, room.version, generation,
        this.workerId, leaseId, leaseUntil, descriptor.provider, descriptor.configuredModel, durationMs, operation]);
      await em.save(em.create(AuditLog, { actorId: user, action: 'interview.speech.started', targetType: 'interview_speech_job', targetId: id,
        detail: JSON.stringify({ sessionId, questionId: intent.questionId, operation, roomVersion: room.version, generation }) }));
      return { replay: false as const, claim: { ...intent, id, leaseId, user, sessionId, meetingId: room.id, generation, promptHash, promptText, operation } };
    });
  }
  private async assertClaim(em: EntityManager, claim: Claim, signal: AbortSignal) {
    if (signal.aborted || this.stopping) throw new SpeechTransportError('SPEECH_CANCELLED');
    const session = await this.meetings.lockOwn(em, claim.user, claim.sessionId, 'recruitment.answer.own');
    const room = await this.meetings.room(em, claim.sessionId); this.turns.active(session, room, claim.expectedVersion);
    const [job] = await em.query("SELECT id FROM interview_speech_jobs WITH(UPDLOCK,HOLDLOCK) WHERE id=@0 AND leaseId=@1 AND status='running' AND leaseUntil>SYSUTCDATETIME()", [claim.id, claim.leaseId]);
    if (!job || room.id !== claim.meetingId || room.turnGeneration !== claim.generation || await this.turns.currentPrompt(em, session, claim.questionId, claim.kind) !== claim.promptHash)
      throw new ConflictException({ code: 'SPEECH_CONTEXT_CHANGED', message: 'Lượt ghi âm đã thay đổi; hãy cập nhật trạng thái phiên.' });
  }
  private errorCode(error: unknown) {
    if (this.stopping) return 'SPEECH_INTERRUPTED';
    if (error instanceof SpeechTransportError) return error.code;
    if (error instanceof HttpException && error.getStatus() === 403) return 'SPEECH_ACCESS_REVOKED';
    if (error instanceof HttpException && error.getStatus() === 409) return 'SPEECH_CONTEXT_CHANGED';
    return 'SPEECH_STORAGE_UNAVAILABLE';
  }
  private async fail(claim: Claim, error: unknown) {
    const code = this.errorCode(error), status = this.stopping ? 'interrupted' : code === 'SPEECH_CANCELLED' ? 'cancelled' : 'failed';
    try {
      await this.db.transaction(async em => {
        const rows = await em.query(`UPDATE interview_speech_jobs SET status=@2,errorCode=@3,completedAt=SYSUTCDATETIME()
          OUTPUT inserted.id WHERE id=@0 AND leaseId=@1 AND status='running'`, [claim.id, claim.leaseId, status, code]);
        if (rows.length) await em.save(em.create(AuditLog, { actorId: claim.user, action: 'interview.speech.' + status, targetType: 'interview_speech_job', targetId: claim.id,
          detail: JSON.stringify({ sessionId: claim.sessionId, errorCode: code, replayed: false }) }));
      });
    } catch { this.logger.error('SPEECH_TERMINAL_METADATA_UNAVAILABLE'); }
  }
  private publicError(error: unknown) {
    if (error instanceof HttpException) return error;
    const code = this.errorCode(error), status = code === 'SPEECH_CANCELLED' ? 409 : code === 'SPEECH_TIMEOUT' ? 504 : code === 'SPEECH_TRANSCRIPT_EMPTY' ? 422 : 503;
    return fault(code, status, 'Chưa xử lý được bản ghi. Hãy cập nhật phiên, thử ghi lại hoặc trả lời bằng văn bản.');
  }
  async transcribe(user: string, sessionId: string, raw: unknown, file: SpeechUploadFile | undefined, parent?: AbortSignal) {
    if (parent?.aborted) throw fault('SPEECH_CANCELLED', 409, 'Yêu cầu ghi âm đã được hủy.');
    const intent = parseIntent(raw);
    if (!file || !['audio/wav', 'audio/x-wav'].includes(file.mimetype)) throw fault('SPEECH_AUDIO_INVALID', 400, 'Hãy gửi bản ghi WAV hợp lệ.');
    let audioInfo: ReturnType<typeof inspectWave>;
    try { audioInfo = inspectWave(file.buffer, 'input'); } catch { throw fault('SPEECH_AUDIO_INVALID', 400, 'Bản ghi không hợp lệ hoặc vượt giới hạn180 giây.'); }
    if (!audioInfo.hasSignal) throw fault('SPEECH_AUDIO_SILENT', 400, 'Bản ghi chưa có tín hiệu âm thanh; hãy kiểm tra microphone và thử lại.');
    const admission = await this.admit(user, sessionId, intent, createHash('sha256').update(file.buffer).digest('hex'), audioInfo.durationMs);
    if (admission.replay) return admission.result;
    return (await this.execute(admission.claim, file.buffer, parent)).result;
  }
  async synthesize(user: string, sessionId: string, raw: unknown, parent?: AbortSignal) {
    if (parent?.aborted) throw fault('SPEECH_CANCELLED', 409, 'Yêu cầu giọng nói đã được hủy.');
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !Number.isSafeInteger((raw as Record<string, unknown>).expectedVersion))
      throw fault('SPEECH_REQUEST_INVALID', 400, 'Thông tin câu hỏi không hợp lệ.');
    const body = raw as Record<string, unknown>, intent = parseIntent({ ...body, expectedVersion: String(body.expectedVersion) });
    const admission = await this.admit(user, sessionId, intent, 'public_question_audio', null, 'tts');
    if (admission.replay) throw fault('SPEECH_AUDIO_NOT_RETAINED', 410, 'Âm thanh không được lưu; hãy chọn nghe lại.');
    const output = await this.execute(admission.claim, undefined, parent);
    if (!output.audio) throw fault('SPEECH_RESPONSE_INVALID', 503, 'Chưa nhận được âm thanh hợp lệ.');
    return { audio: output.audio, jobId: admission.claim.id, promptHash: admission.claim.promptHash,
      generation: admission.claim.generation, roomVersion: admission.claim.expectedVersion };
  }
  private async execute(claim: Claim, audio: Buffer | undefined, parent?: AbortSignal): Promise<{ result: Record<string, unknown>; audio?: Buffer }> {
    const { sessionId, user } = claim;
    const processing = this.media.run(sessionId, async signal => {
      let tick: Promise<void> | undefined, fenceError: unknown;
      const timer = setInterval(() => {
        if (tick) return;
        tick = this.db.transaction(async em => { await this.assertClaim(em, claim, signal); await em.query('UPDATE interview_speech_jobs SET heartbeatAt=SYSUTCDATETIME() WHERE id=@0 AND leaseId=@1', [claim.id, claim.leaseId]); this.observe(); })
          .catch((error: unknown) => { fenceError = error; this.media.cancelSession(sessionId); }).finally(() => { tick = undefined; });
      }, 1000); timer.unref();
      try {
        await this.db.transaction(em => this.assertClaim(em, claim, signal));
        let generated: { operation: 'stt'; data: Awaited<ReturnType<SpeechRuntimeService['transcribe']>> } |
          { operation: 'tts'; data: Awaited<ReturnType<SpeechRuntimeService['synthesize']>> };
        if (claim.operation === 'stt') {
          if (!audio) throw new SpeechTransportError('SPEECH_REQUEST_INVALID');
          generated = { operation: 'stt', data: await this.runtime.transcribe(audio, 'auto', signal) };
        } else generated = { operation: 'tts', data: await this.runtime.synthesize(claim.promptText, signal) };
        return await this.db.transaction('SERIALIZABLE', async em => {
          await this.assertClaim(em, claim, signal);
          let result: Record<string, unknown>, binary: Buffer | undefined, turnId: string | null = null;
          if (generated.operation === 'stt') {
            const turn = await this.turns.draftInTransaction(em, user, sessionId,
              { requestId: claim.id, questionId: claim.questionId, kind: claim.kind, expectedVersion: claim.expectedVersion, text: generated.data.text },
              { generation: claim.generation, promptHash: claim.promptHash });
            result = { jobId: claim.id, turn, provider: generated.data.provider, model: generated.data.model }; turnId = turn.id;
          } else {
            result = { jobId: claim.id, promptHash: claim.promptHash, generation: claim.generation, roomVersion: claim.expectedVersion,
              provider: generated.data.provider, model: generated.data.model, audioDurationMs: generated.data.audioDurationMs }; binary = generated.data.audio;
          }
          await em.query(`UPDATE interview_speech_jobs SET status='completed',completedAt=SYSUTCDATETIME(),turnId=@2,resultJson=@3,
            executionMs=@4,observedModel=@5,audioDurationMs=@6 WHERE id=@0 AND leaseId=@1 AND status='running'`,
          [claim.id, claim.leaseId, turnId, JSON.stringify(result), generated.data.executionMs, generated.data.model, generated.data.audioDurationMs]);
          await em.save(em.create(AuditLog, { actorId: user, action: 'interview.speech.completed', targetType: 'interview_speech_job', targetId: claim.id,
            detail: JSON.stringify({ sessionId, turnId, operation: claim.operation, generation: claim.generation }) }));
          return { result, ...(binary ? { audio: binary } : {}) };
        });
      } catch (original) {
        const error = fenceError ?? original; await this.fail(claim, error);
        throw this.publicError(error);
      } finally { clearInterval(timer); await tick; }
    }, parent);
    const work = processing.catch(async (error: unknown) => {
      // Registry cancellation can happen after admission but before its callback starts.
      if (error instanceof HttpException) throw error;
      await this.fail(claim, error); throw this.publicError(error);
    });
    this.active.set(claim.id, { sessionId, work }); this.observe();
    try { return await work; } finally { this.active.delete(claim.id); this.observe(); }
  }
  async onModuleDestroy() {
    this.stopping = true; this.observe();
    for (const item of this.active.values()) this.media.cancelSession(item.sessionId);
    await Promise.allSettled([...this.active.values()].map(item => item.work));
  }
}
