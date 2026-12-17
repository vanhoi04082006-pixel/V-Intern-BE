import { ConflictException, Injectable, NotFoundException, ServiceUnavailableException, HttpException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DataSource, EntityManager } from 'typeorm';
import { AuditLog } from '../audit/entities/audit-log.entity';
import { InterviewSession } from './entities/interview-session.entity';
import { InterviewService } from './interview.service';
import { InterviewFollowUpService } from './interview-follow-up.service';
import { InterviewMeetingService, MeetingRow } from './interview-meeting.service';
import { MEETING_POLICY_VERSION } from './interview-meeting-policy';
import { meetingDraft, meetingConfirmation, textHash } from './interview-meeting-turn-policy';

interface Turn {
  id: string; questionId: string; kind: 'main' | 'follow_up'; meetingId: string;
  intentHash: string; generation: number; roomVersion: number; promptHash: string;
  transcript: string; transcriptHash: string; status: string; createdAt: Date;
  confirmationJson: string | null;
}
const changed = (code = 'MEETING_TURN_CHANGED') => new ConflictException({ code, message: 'Lượt trả lời đã thay đổi. Hãy tải lại phiên trước khi xác nhận.' });

@Injectable()
export class InterviewMeetingTurnsService {
  constructor(private readonly db: DataSource, private readonly meetings: InterviewMeetingService,
    private readonly interviews: InterviewService, private readonly followUps: InterviewFollowUpService) {}

  active(session: InterviewSession, room: MeetingRow | null, expectedVersion: number): asserts room is MeetingRow {
    if (!this.meetings.enabled()) throw new ServiceUnavailableException({ code: 'MEETING_DISABLED', message: 'Meeting chưa khả dụng; hãy tiếp tục bằng văn bản.' });
    if (session.status !== 'in_progress' || session.questionCount !== 10 || !session.expiresAt || session.expiresAt <= new Date()) throw changed('INTERVIEW_NOT_ACTIVE');
    if (!room || room.status !== 'active' || room.version !== expectedVersion || room.policyVersion !== MEETING_POLICY_VERSION) throw changed();
  }

  /** Uses the already delivered public prompt; never includes the private rubric. */
  async currentText(em: EntityManager, session: InterviewSession, questionId: string, kind: 'main' | 'follow_up') {
    const [question] = await em.query(`SELECT q.id,t.prompt,t.status,t.followUpStatus,t.followUpPrompt
      FROM interview_session_questions q LEFT JOIN interview_conversation_turns t ON t.questionId=q.id AND t.sessionId=q.sessionId
      WHERE q.id=@0 AND q.sessionId=@1`, [questionId, session.id]);
    if (!question) throw new NotFoundException({ code: 'QUESTION_NOT_IN_SESSION', message: 'Question not found.' });
    if (question.status !== 'ready') throw changed('INTERVIEW_QUESTION_NOT_DELIVERED');
    if (kind === 'main') {
      const [next] = await em.query(`SELECT TOP(1) q.id FROM interview_session_questions q
        LEFT JOIN interview_answers a ON a.sessionQuestionId=q.id WHERE q.sessionId=@0 AND a.id IS NULL ORDER BY q.position`, [session.id]);
      const pending = await em.query("SELECT questionId FROM interview_conversation_turns WHERE sessionId=@0 AND followUpStatus IN('generating','ready','failed')", [session.id]);
      if (next?.id.toLowerCase() !== questionId.toLowerCase() || pending.length) throw changed();
    } else {
      const [latest] = await em.query(`SELECT TOP(1) q.id FROM interview_session_questions q JOIN interview_answers a ON a.sessionQuestionId=q.id
        WHERE q.sessionId=@0 ORDER BY q.position DESC`, [session.id]);
      if (latest?.id.toLowerCase() !== questionId.toLowerCase() || question.followUpStatus !== 'ready') throw changed();
    }
    const prompt: unknown = kind === 'main' ? question.prompt : question.followUpPrompt;
    if (typeof prompt !== 'string' || !prompt.trim()) throw changed('INTERVIEW_QUESTION_NOT_DELIVERED');
    return prompt;
  }
  async currentPrompt(em: EntityManager, session: InterviewSession, questionId: string, kind: 'main' | 'follow_up') {
    return textHash(await this.currentText(em, session, questionId, kind));
  }

  private created(turn: Turn) {
    return { id: turn.id.toLowerCase(), questionId: turn.questionId.toLowerCase(), kind: turn.kind, generation: turn.generation,
      roomVersion: turn.roomVersion, promptHash: turn.promptHash, transcriptHash: turn.transcriptHash, createdAt: turn.createdAt.toISOString() };
  }

  async draft(user: string, sessionId: string, raw: unknown) {
    return this.db.transaction('SERIALIZABLE', em => this.draftInTransaction(em, user, sessionId, raw));
  }

  /** Internal SQL composition: speech completion and its reserved generation commit with the draft. */
  async draftInTransaction(em: EntityManager, user: string, sessionId: string, raw: unknown, reserved?: { generation: number; promptHash: string }) {
    if (!em.queryRunner?.isTransactionActive) throw Error('Meeting draft composition requires a transaction');
    const intent = meetingDraft(raw), intentHash = textHash(JSON.stringify(intent));
      const session = await this.meetings.lockOwn(em, user, sessionId, 'recruitment.answer.own');
      const [prior]: Turn[] = await em.query('SELECT * FROM interview_meeting_turns WITH(UPDLOCK,HOLDLOCK) WHERE sessionId=@0 AND requestId=@1', [sessionId, intent.requestId]);
      if (prior) { if (prior.intentHash !== intentHash) throw changed('MEETING_INTENT_CONFLICT'); return this.created(prior); }
      const room = await this.meetings.room(em, sessionId); this.active(session, room, intent.expectedVersion);
      const promptHash = await this.currentPrompt(em, session, intent.questionId, intent.kind);
      if (reserved && (room.turnGeneration !== reserved.generation || reserved.generation < 1 || reserved.generation > 128 || promptHash !== reserved.promptHash)) throw changed();
      if (!reserved && room.turnGeneration >= 128) throw new HttpException({ code: 'MEETING_TURN_LIMIT', message: 'Đã đạt giới hạn bản nháp meeting; hãy tiếp tục bằng văn bản.' }, 429);
      const id = randomUUID(), generation = reserved?.generation ?? room.turnGeneration + 1, transcriptHash = textHash(intent.text);
      await em.query(`UPDATE interview_meeting_turns SET status='cancelled',errorCode='MEETING_TURN_SUPERSEDED',updatedAt=SYSUTCDATETIME()
        WHERE meetingId=@0 AND status='ready'; UPDATE interview_meetings SET turnGeneration=@1 WHERE id=@0`, [room.id, generation]);
      await em.query(`INSERT INTO interview_meeting_turns(id,sessionId,meetingId,questionId,kind,requestId,intentHash,roomVersion,generation,promptHash,status,transcript,transcriptHash)
        VALUES(@0,@1,@2,@3,@4,@5,@6,@7,@8,@9,'ready',@10,@11)`,
      [id, sessionId, room.id, intent.questionId, intent.kind, intent.requestId, intentHash, room.version, generation, promptHash, intent.text, transcriptHash]);
      await em.save(em.create(AuditLog, { actorId: user, action: 'interview.meeting.draft_saved', targetType: 'interview_meeting_turn', targetId: id,
        detail: JSON.stringify({ sessionId, questionId: intent.questionId, kind: intent.kind, generation, roomVersion: room.version }) }));
      const [turn]: Turn[] = await em.query('SELECT * FROM interview_meeting_turns WHERE id=@0', [id]);
      return this.created(turn);
  }

  async confirm(user: string, sessionId: string, id: string, raw: unknown) {
    const intent = meetingConfirmation(raw);
    return this.db.transaction('SERIALIZABLE', async em => {
      const session = await this.meetings.lockOwn(em, user, sessionId, 'recruitment.answer.own');
      const [turn]: Turn[] = await em.query('SELECT * FROM interview_meeting_turns WITH(UPDLOCK,HOLDLOCK) WHERE id=@0 AND sessionId=@1', [id, sessionId]);
      if (!turn) throw new NotFoundException({ code: 'MEETING_TURN_NOT_FOUND', message: 'Turn not found.' });
      if (turn.transcriptHash !== intent.transcriptHash || turn.roomVersion !== intent.expectedVersion) throw changed('MEETING_CONFIRMATION_CHANGED');
      if (turn.status === 'confirmed' && turn.confirmationJson) return JSON.parse(turn.confirmationJson) as Record<string, unknown>;
      const room = await this.meetings.room(em, sessionId); this.active(session, room, intent.expectedVersion);
      if (turn.status !== 'ready' || turn.meetingId.toLowerCase() !== room.id.toLowerCase() || turn.generation !== room.turnGeneration) throw changed();
      if (await this.currentPrompt(em, session, turn.questionId, turn.kind) !== turn.promptHash) throw changed('MEETING_CONTEXT_CHANGED');
      const answer = turn.kind === 'main'
        ? await this.interviews.saveAnswerInTransaction(em, user, sessionId, turn.questionId, turn.transcript)
        : await this.followUps.answerInTransaction(em, user, sessionId, turn.questionId, turn.transcript);
      const result = { saved: true, turnId: turn.id.toLowerCase(), questionId: turn.questionId.toLowerCase(), kind: turn.kind, transcriptHash: turn.transcriptHash, answer };
      await em.query(`UPDATE interview_meeting_turns SET status='confirmed',confirmedAt=SYSUTCDATETIME(),updatedAt=SYSUTCDATETIME(),confirmationJson=@1 WHERE id=@0`, [turn.id, JSON.stringify(result)]);
      await em.save(em.create(AuditLog, { actorId: user, action: 'interview.meeting.answer_confirmed', targetType: 'interview_meeting_turn', targetId: turn.id,
        detail: JSON.stringify({ sessionId, questionId: turn.questionId, kind: turn.kind, generation: turn.generation, roomVersion: turn.roomVersion }) }));
      // Serialize once: first response and every durable replay have identical timestamp types.
      return JSON.parse(JSON.stringify(result)) as Record<string, unknown>;
    });
  }
}
