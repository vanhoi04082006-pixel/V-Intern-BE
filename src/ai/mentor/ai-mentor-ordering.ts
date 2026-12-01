import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash, randomUUID } from 'node:crypto';
import { DataSource, EntityManager, In, IsNull, LessThanOrEqual } from 'typeorm';
import { AiMentorOrderedConversation } from './entities/ai-mentor-conversation.entity';
import { AiMentorOrderedMessage, MentorGenerationState } from './entities/ai-mentor-message.entity';

export interface MentorSendIdentity {
  /** Opaque, case-sensitive identity for a single user intent. */
  requestId?: string;
  /** Reattach to a saved turn; never silently submits a second provider call. */
  retryMessageId?: string;
}
export interface MentorAnswer { answer: string; summary: string; followUps: string[] }
export interface MentorTurn {
  conversation: AiMentorOrderedConversation;
  userMessage: AiMentorOrderedMessage;
}
export interface MentorLease extends MentorTurn { owner: string; generation: number }
type PollResult = { kind: 'waiting' } | { kind: 'claimed'; lease: MentorLease } |
  { kind: 'complete'; turn: MentorTurn; assistant: AiMentorOrderedMessage } |
  { kind: 'terminal'; code: string; messageId: string };
const activeStates: MentorGenerationState[] = ['queued', 'generating'];
const busy = (code: string, message: string, messageId?: string) => new ConflictException({
  statusCode: 409, code, message, ...(messageId ? { details: { userMessageId: messageId } } : {}),
});
const missing = () => new NotFoundException({ statusCode: 404, code: 'AI_MENTOR_CONVERSATION_NOT_FOUND', message: 'Conversation not found.' });
/** SQL Server's uniqueidentifier driver can return upper-case hex. This
 * normalization applies to UUID identity only; requestId remains BIN2 exact.
 */
export const sameMentorId = (left: string | null, right: string | null): boolean =>
  left !== null && right !== null && left.toLowerCase() === right.toLowerCase();

/** SQL-backed queue. Every mutation takes the conversation row lock first.
 * No transaction survives a wait or provider call. A lease grants permission
 * to commit; it cannot guarantee cancellation of a remote billed request.
 */
export class MentorOrdering {
  constructor(private readonly dataSource: DataSource, private readonly config: ConfigService) {}

  static enabled(config: ConfigService): boolean {
    const value = config.get<unknown>('AI_MENTOR_ORDERING_ENABLED', false);
    return value === true || value === 'true';
  }

  private setting(key: string, fallback: number, max: number): number {
    const value = Number(this.config.get<unknown>(key, fallback));
    if (!Number.isSafeInteger(value) || value < 1 || value > max) throw new Error(`Invalid ${key}.`);
    return value;
  }

  get pollMs(): number { return this.setting('AI_MENTOR_ORDERING_POLL_MS', 100, 1000); }
  get waitMs(): number { return this.setting('AI_MENTOR_ORDERING_WAIT_MS', 30000, 180000); }
  get leaseMs(): number { return this.setting('AI_MENTOR_ORDERING_LEASE_MS', 15000, 60000); }

  private async now(em: EntityManager): Promise<Date> {
    const rows: Array<{ now: Date | string }> = await em.query('SELECT SYSUTCDATETIME() AS [now]');
    const now = new Date(rows[0]?.now);
    if (!Number.isFinite(now.getTime())) throw new Error('Mentor SQL clock unavailable.');
    return now;
  }

  private async lock(em: EntityManager, userId: string, conversationId: string): Promise<AiMentorOrderedConversation> {
    const conversation = await em.getRepository(AiMentorOrderedConversation).findOne({
      where: { id: conversationId }, lock: { mode: 'pessimistic_write' },
    });
    if (!conversation || !sameMentorId(conversation.userId, userId)) throw missing();
    return conversation;
  }

  private release(row: AiMentorOrderedConversation): void {
    row.activeGenerationMessageId = null;
    row.generationLeaseOwner = null;
    row.generationLeaseUntil = null;
  }

  /** Expiry never replays an unknown remote outcome. Queued expired turns have
   * not dispatched; generating expired turns retain explicit unknown status.
   */
  private async expire(em: EntityManager, row: AiMentorOrderedConversation, now: Date): Promise<void> {
    const pending = await em.getRepository(AiMentorOrderedMessage).find({
      where: { conversationId: row.id, generationState: In(activeStates) },
      order: { messageSeq: 'ASC' },
    });
    for (const message of pending) {
      const deadlineExpired = !message.generationDeadline || message.generationDeadline <= now;
      const leaseExpired = message.generationState === 'generating' &&
        (!sameMentorId(row.activeGenerationMessageId, message.id) || !row.generationLeaseUntil || row.generationLeaseUntil <= now);
      if (!deadlineExpired && !leaseExpired) continue;
      const dispatched = message.generationState === 'generating';
      message.generationState = dispatched ? 'unknown' : 'failed';
      message.generationErrorCode = dispatched ? 'AI_MENTOR_OUTCOME_UNKNOWN' : 'AI_MENTOR_DEADLINE_EXCEEDED';
      await em.save(message);
      if (sameMentorId(row.activeGenerationMessageId, message.id)) { row.generation++; this.release(row); }
    }
  }

  async accept(userId: string, conversationId: string, text: string, taskId: string | undefined,
    identity: MentorSendIdentity = {}): Promise<MentorTurn> {
    if (identity.requestId !== undefined && (typeof identity.requestId !== 'string' || !/^[A-Za-z0-9._:-]{1,128}$/.test(identity.requestId))) {
      throw new BadRequestException({ statusCode: 400, code: 'AI_MENTOR_REQUEST_ID_INVALID', message: 'Invalid request identity.' });
    }
    const hash = createHash('sha256').update(JSON.stringify([text, taskId ?? null])).digest('hex');
    return this.dataSource.transaction(async (em) => {
      const conversation = await this.lock(em, userId, conversationId);
      const repo = em.getRepository(AiMentorOrderedMessage);
      const prior = identity.retryMessageId
        ? await repo.findOne({ where: { id: identity.retryMessageId, conversationId, role: 'user' } })
        : identity.requestId ? await repo.findOne({ where: { conversationId, requestId: identity.requestId } }) : null;
      if (identity.retryMessageId && !prior) throw missing();
      if (prior) {
        if (prior.requestHash !== hash || (identity.requestId && prior.requestId !== identity.requestId)) {
          throw busy('AI_MENTOR_REQUEST_ID_CONFLICT', 'Request identity belongs to a different message.', prior.id);
        }
        return { conversation, userMessage: prior };
      }
      if (conversation.status !== 'active') throw busy('AI_MENTOR_CONVERSATION_ARCHIVED', 'This conversation is archived.');
      const now = await this.now(em);
      await this.expire(em, conversation, now);
      const pending = await repo.find({ where: { conversationId, generationState: In(activeStates) } });
      if (pending.length >= this.setting('AI_MENTOR_ORDERING_QUEUE_LIMIT', 8, 32)) {
        throw busy('AI_MENTOR_QUEUE_FULL', 'Conversation queue is full. Retry the same request identity shortly.');
      }
      if (!Number.isSafeInteger(conversation.nextMessageSeq) || conversation.nextMessageSeq < 1 || conversation.nextMessageSeq > 2147483645) {
        throw busy('AI_MENTOR_SEQUENCE_EXHAUSTED', 'Start a new conversation to continue.');
      }
      const userMessage = await em.save(em.create(AiMentorOrderedMessage, {
        conversationId, role: 'user', content: text, aiRunId: null,
        messageSeq: conversation.nextMessageSeq, replyToMessageId: null,
        requestId: identity.requestId ?? null, requestHash: hash,
        generationState: 'queued', generation: null, generationErrorCode: null,
        generationDeadline: new Date(now.getTime() + this.setting('AI_MENTOR_ORDERING_DEADLINE_MS', 180000, 600000)),
        responseMetadataJson: null,
      }));
      // Reserve adjacent reply sequence so a later accepted user cannot sort
      // ahead of this reply. Failure leaves a deliberate unused reply slot.
      conversation.nextMessageSeq += 2;
      conversation.title ||= text.replace(/\s+/g, ' ').slice(0, 120);
      conversation.lastMessageAt = userMessage.createdAt;
      await em.save(conversation);
      return { conversation, userMessage };
    });
  }

  async poll(userId: string, conversationId: string, messageId: string, owner: string): Promise<PollResult> {
    return this.dataSource.transaction(async (em) => {
      const conversation = await this.lock(em, userId, conversationId);
      const now = await this.now(em);
      await this.expire(em, conversation, now);
      await em.save(conversation);
      const repo = em.getRepository(AiMentorOrderedMessage);
      const userMessage = await repo.findOne({ where: { id: messageId, conversationId, role: 'user' } });
      if (!userMessage) throw missing();
      if (conversation.status !== 'active') return { kind: 'terminal', code: 'AI_MENTOR_CONVERSATION_ARCHIVED', messageId };
      if (userMessage.generationState === 'succeeded') {
        const assistant = await repo.findOne({ where: { conversationId, replyToMessageId: messageId, role: 'assistant' } });
        if (!assistant) throw new Error('Mentor completion receipt missing.');
        return { kind: 'complete', turn: { conversation, userMessage }, assistant };
      }
      if (userMessage.generationState !== 'queued' && userMessage.generationState !== 'generating') {
        return { kind: 'terminal', code: userMessage.generationErrorCode ?? 'AI_MENTOR_GENERATION_TERMINAL', messageId };
      }
      if (conversation.activeGenerationMessageId) return { kind: 'waiting' };
      const first = await repo.findOne({ where: { conversationId, generationState: 'queued' }, order: { messageSeq: 'ASC' } });
      if (!first || !sameMentorId(first.id, messageId)) return { kind: 'waiting' };
      conversation.generation++;
      conversation.activeGenerationMessageId = messageId;
      conversation.generationLeaseOwner = owner;
      conversation.generationLeaseUntil = new Date(Math.min(now.getTime() + this.leaseMs, userMessage.generationDeadline!.getTime()));
      userMessage.generationState = 'generating'; userMessage.generation = conversation.generation;
      await em.save(userMessage); await em.save(conversation);
      return { kind: 'claimed', lease: { conversation, userMessage, owner, generation: conversation.generation } };
    });
  }

  private owns(row: AiMentorOrderedConversation, message: AiMentorOrderedMessage, lease: MentorLease, now: Date): boolean {
    return row.status === 'active' && sameMentorId(row.activeGenerationMessageId, message.id) &&
      sameMentorId(row.generationLeaseOwner, lease.owner) && row.generation === lease.generation &&
      message.generation === lease.generation && message.generationState === 'generating' &&
      !!row.generationLeaseUntil && row.generationLeaseUntil > now &&
      !!message.generationDeadline && message.generationDeadline > now;
  }

  async heartbeat(userId: string, lease: MentorLease): Promise<boolean> {
    return this.dataSource.transaction(async (em) => {
      const row = await this.lock(em, userId, lease.conversation.id);
      const now = await this.now(em);
      const message = await em.getRepository(AiMentorOrderedMessage).findOne({ where: { id: lease.userMessage.id, conversationId: row.id } });
      if (!message || !this.owns(row, message, lease, now)) return false;
      row.generationLeaseUntil = new Date(Math.min(now.getTime() + this.leaseMs, message.generationDeadline!.getTime()));
      await em.save(row); return true;
    });
  }

  async history(lease: MentorLease, window: number): Promise<Array<{ role: 'user' | 'assistant'; content: string }>> {
    const rows = await this.dataSource.transaction((em) => em.getRepository(AiMentorOrderedMessage).find({
      where: [
        { conversationId: lease.conversation.id, messageSeq: IsNull() },
        { conversationId: lease.conversation.id, messageSeq: LessThanOrEqual(lease.userMessage.messageSeq!) },
      ], order: { messageSeq: 'DESC', createdAt: 'DESC', id: 'DESC' }, take: window,
    }));
    return rows.reverse().map(({ role, content }) => ({ role, content }));
  }

  async commit(userId: string, lease: MentorLease, answer: MentorAnswer, runId: string,beforeCommit?:(em:EntityManager)=>Promise<void>): Promise<{ conversation: AiMentorOrderedConversation; userMessage: AiMentorOrderedMessage; assistant: AiMentorOrderedMessage }> {
    return this.dataSource.transaction(async (em) => {
      const conversation = await this.lock(em, userId, lease.conversation.id);
      const repo = em.getRepository(AiMentorOrderedMessage);
      const message = await repo.findOne({ where: { id: lease.userMessage.id, conversationId: conversation.id } });
      if (!message || !this.owns(conversation, message, lease, await this.now(em))) {
        throw busy('AI_MENTOR_GENERATION_STALE', 'Generation is no longer current.', lease.userMessage.id);
      }
      await beforeCommit?.(em);
      const assistant = await em.save(em.create(AiMentorOrderedMessage, {
        conversationId: conversation.id, role: 'assistant', content: answer.answer, aiRunId: runId,
        messageSeq: message.messageSeq! + 1, replyToMessageId: message.id,
        generation: lease.generation, generationState: null,
        responseMetadataJson: JSON.stringify({ summary: answer.summary, followUps: answer.followUps }),
      }));
      message.generationState = 'succeeded'; message.generationErrorCode = null;
      this.release(conversation); conversation.lastMessageAt = assistant.createdAt;
      await em.save(message); await em.save(conversation);
      return { conversation, userMessage: message, assistant };
    });
  }

  async fail(userId: string, lease: MentorLease, code: string): Promise<void> {
    await this.dataSource.transaction(async (em) => {
      const row = await this.lock(em, userId, lease.conversation.id);
      const message = await em.getRepository(AiMentorOrderedMessage).findOne({ where: { id: lease.userMessage.id, conversationId: row.id } });
      if (!message || !this.owns(row, message, lease, await this.now(em))) return;
      message.generationState = 'failed'; message.generationErrorCode = code.slice(0, 64);
      this.release(row); await em.save(message); await em.save(row);
    });
  }

  /** Cancel and final commit share the same first lock: whichever transaction
   * wins defines the terminal result. Succeeded turns cannot become cancelled.
   */
  async cancel(userId: string, conversationId: string, messageId?: string, archive = false): Promise<AiMentorOrderedConversation> {
    return (await this.cancelDetailed(userId, conversationId, messageId, archive)).conversation;
  }

  async cancelDetailed(userId: string, conversationId: string, messageId?: string, archive = false): Promise<{
    conversation: AiMentorOrderedConversation; cancelledMessageIds: string[]; messageState: MentorGenerationState | null;
  }> {
    return this.dataSource.transaction(async (em) => {
      const row = await this.lock(em, userId, conversationId);
      const repo = em.getRepository(AiMentorOrderedMessage);
      const messages = messageId ? [await repo.findOne({ where: { id: messageId, conversationId, role: 'user' } })]
        : await repo.find({ where: { conversationId, generationState: In(activeStates) } });
      if (messageId && !messages[0]) throw missing();
      const cancelledMessageIds: string[] = [];
      for (const message of messages) {
        if (!message || !activeStates.includes(message.generationState!)) continue;
        message.generationState = 'cancelled'; message.generationErrorCode = 'AI_MENTOR_GENERATION_CANCELLED';
        cancelledMessageIds.push(message.id);
        await em.save(message);
        if (sameMentorId(row.activeGenerationMessageId, message.id)) { row.generation++; this.release(row); }
      }
      if (archive) { row.status = 'archived'; row.generation++; this.release(row); }
      await em.save(row);
      return { conversation: row, cancelledMessageIds, messageState: messageId ? messages[0]!.generationState : null };
    });
  }

  stale(code: string, messageId: string): ConflictException {
    return busy(code, 'Your message is saved. Reuse its identity to inspect the terminal result.', messageId);
  }

  newOwner(): string { return randomUUID(); }
}
