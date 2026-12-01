import { FindOperator } from 'typeorm';
import { AiMentorService } from './ai-mentor.service';
import { AiMentorConversation, AiMentorOrderedConversation } from './entities/ai-mentor-conversation.entity';

// Serialized transactions model the conversation row lock, not SQL Server itself.
// Providers are controlled promises: no credentials, database or network is used.
type Row = Record<string, unknown>;
function harness(enabled = true) {
  const conversations: Row[] = ['a', 'b'].map((id) => ({
    id, userId: 'owner', status: 'active', title: null, createdAt: new Date(0),
    updatedAt: new Date(0), lastMessageAt: null, nextMessageSeq: 1,
    generation: 0, activeGenerationMessageId: null, generationLeaseOwner: null,
    generationLeaseUntil: null,
  }));
  const messages: Row[] = [];
  let clock = new Date('2026-11-30T00:00:00Z');
  let tail = Promise.resolve();
  let id = 0;
  const match = (actual: unknown, expected: unknown): boolean => {
    if (expected instanceof FindOperator) {
      if (expected.type === 'in') return (expected.value as unknown[]).includes(actual);
      if (expected.type === 'isNull') return actual == null;
      if (expected.type === 'lessThanOrEqual') return Number(actual) <= Number(expected.value);
      if (expected.type === 'lessThan') return Number(actual) < Number(expected.value);
      if (expected.type === 'not') return !match(actual, expected.value);
    }
    return actual === expected;
  };
  const repo = (rows: Row[]) => {
    const find = async (options: { where?: Row | Row[]; order?: Record<string, string>; take?: number } = {}) => {
      const alternatives = Array.isArray(options.where) ? options.where : [options.where ?? {}];
      const found = rows.filter((row) => alternatives.some((where) => Object.entries(where).every(([key, value]) => match(row[key], value))));
      found.sort((a, b) => {
        for (const [key, direction] of Object.entries(options.order ?? {})) {
          const av = a[key] as number; const bv = b[key] as number;
          if (av < bv) return direction === 'ASC' ? -1 : 1;
          if (av > bv) return direction === 'ASC' ? 1 : -1;
        }
        return 0;
      });
      return found.slice(0, options.take ?? found.length).map((row) => ({ ...row }));
    };
    return {
      find, findOne: async (options: Parameters<typeof find>[0]) => (await find(options))[0] ?? null,
      create: (data: Row) => ({ ...data }),
      createQueryBuilder: () => {
        let target = ''; let limit = 20;
        const qb = {
          setLock: () => qb,
          where: (_sql: string, params: Row) => { target = String(params.id); return qb; },
          orderBy: () => qb, addOrderBy: () => qb,
          take: (n: number) => { limit = n; return qb; },
          getOne: async () => rows.find((row) => row.id === target) ? { ...rows.find((row) => row.id === target)! } : null,
          getMany: async () => rows.filter((row) => row.conversationId === target).slice(-limit).reverse(),
        };
        return qb;
      },
    };
  };
  const conversationRepo = repo(conversations); const messageRepo = repo(messages);
  const em = {
    query: async () => [{ now: new Date(clock) }],
    getRepository: (entity: unknown) => entity === AiMentorConversation || entity === AiMentorOrderedConversation ? conversationRepo : messageRepo,
    create: (_entity: unknown, data: Row) => ({ ...data }),
    save: async (row: Row) => {
      const rows = 'role' in row ? messages : conversations;
      const saved = { ...row, id: row.id ?? `m-${++id}`, createdAt: row.createdAt ?? new Date(clock) };
      const index = rows.findIndex((item) => item.id === saved.id);
      if (index < 0) rows.push(saved); else rows[index] = saved;
      return { ...saved };
    },
  };
  const ds = { transaction: (callback: (manager: typeof em) => Promise<unknown>) => {
    const next = tail.then(() => callback(em)); tail = next.then(() => undefined, () => undefined); return next;
  } };
  const pending: Array<{ input: Row; resolve: (answer?: string) => void; reject: (error: Error) => void }> = [];
  const ai = { generateStructuredWithRun: jest.fn((params: { request: { input: Row } }) => new Promise((resolve, reject) => {
    pending.push({ input: params.request.input, reject, resolve: (answer = 'Valid answer') => resolve({
      data: { answer, summary: 'Summary', followUps: [] }, run: { id: `run-${pending.length}` },
    }) });
  })) };
  const config = { get: (key: string, fallback: unknown) => ({
    AI_MENTOR_ORDERING_ENABLED: enabled ? 'true' : 'false',
    AI_MENTOR_ORDERING_POLL_MS: 5, AI_MENTOR_ORDERING_LEASE_MS: 1000,
    AI_MENTOR_ORDERING_WAIT_MS: 1000, AI_MENTOR_ORDERING_DEADLINE_MS: 5000,
    AI_MENTOR_ORDERING_QUEUE_LIMIT: 2,
  } as Record<string, unknown>)[key] ?? fallback };
  const makeService = () => new AiMentorService(conversationRepo as never, messageRepo as never,
    ds as never, { buildContext: async () => ({ ownFacts: true }) } as never, ai as never,
    { record: async () => undefined } as never, config as never);
  const service = makeService();
  const send = (conversation: string, content: string, options?: { requestId?: string; retryMessageId?: string }, user = 'owner') =>
    service.sendMessage(user, conversation, content, {}, undefined, options);
  return { service, send, messages, conversations, pending, ai, makeService,
    advance: (ms: number) => { clock = new Date(clock.getTime() + ms); } };
}

async function until(predicate: () => boolean) {
  for (let i = 0; i < 100; i++) { if (predicate()) return; await new Promise((resolve) => setTimeout(resolve, 2)); }
  throw new Error('Synthetic operation did not reach the expected state');
}

describe('mentor ordering candidate', () => {
  it('serializes overlapping sends and excludes a future turn from the earlier prompt', async () => {
    const h = harness(); const first = h.send('a', 'First');
    await until(() => h.pending.length === 1);
    const second = h.send('a', 'Future');
    await until(() => h.messages.filter((m) => m.role === 'user').length === 2);
    expect(h.pending).toHaveLength(1); // No possible reverse provider completion.
    expect(JSON.stringify(h.pending[0].input)).not.toContain('Future');
    h.pending[0].resolve('First reply'); await first;
    await until(() => h.pending.length === 2);
    expect(JSON.stringify(h.pending[1].input)).toContain('First reply');
    h.pending[1].resolve('Second reply'); await second;
    expect(h.messages.filter((m) => m.role === 'assistant').map((m) => m.replyToMessageId))
      .toEqual(h.messages.filter((m) => m.role === 'user').map((m) => m.id));
    expect(h.messages.map((m) => m.messageSeq).sort()).toEqual([1, 2, 3, 4]);
  });

  it('does not serialize different conversations', async () => {
    const h = harness(); const a = h.send('a', 'A'); const b = h.send('b', 'B');
    await until(() => h.pending.length === 2);
    h.pending[1].resolve(); h.pending[0].resolve(); await Promise.all([a, b]);
  });

  it('replays the same request identity without duplicate user, assistant or provider calls', async () => {
    const h = harness(); const first = h.send('a', 'Question', { requestId: 'request-1' });
    await until(() => h.pending.length === 1); h.pending[0].resolve();
    const result = await first; const replay = await h.send('a', 'Question', { requestId: 'request-1' });
    expect(replay).toEqual(result); expect(h.messages).toHaveLength(2); expect(h.ai.generateStructuredWithRun).toHaveBeenCalledTimes(1);
    await expect(h.send('a', 'Changed', { requestId: 'request-1' })).rejects.toMatchObject({ status: 409 });
  });

  it('returns accepted replies in reserved turn order even when the next user was accepted first', async () => {
    const h = harness(); const first = h.send('a', 'First');
    await until(() => h.pending.length === 1);
    const second = h.send('a', 'Second');
    await until(() => h.messages.filter((m) => m.role === 'user').length === 2);
    h.pending[0].resolve('Reply one'); await first;
    await until(() => h.pending.length === 2); h.pending[1].resolve('Reply two'); await second;
    expect((await h.service.getConversation('owner', 'a')).messages.map((m) => m.content))
      .toEqual(['First', 'Reply one', 'Second', 'Reply two']);
  });

  it('treats UUID owners case insensitively without treating request identities case insensitively', async () => {
    const h = harness(); const actor = '9F5E0DD8-5194-41AC-AB37-A70258BFF4E3';
    h.conversations[0].userId = actor;
    const first = h.send('a', 'First', { requestId: 'Intent-A' }, actor.toLowerCase());
    await until(() => h.pending.length === 1); h.pending[0].resolve(); await first;
    const second = h.send('a', 'Second', { requestId: 'intent-a' }, actor.toLowerCase());
    await until(() => h.pending.length === 2); h.pending[1].resolve(); await second;
    expect(h.messages.filter((m) => m.role === 'user')).toHaveLength(2);
  });

  it('fences an archived generation and leaves no assistant row', async () => {
    const h = harness(); const sending = h.send('a', 'Question').catch((error: unknown) => error);
    await until(() => h.pending.length === 1);
    await h.service.archiveConversation('owner', 'a', {}); h.pending[0].resolve();
    expect(await sending).toMatchObject({ status: 409 });
    expect(h.messages.filter((m) => m.role === 'assistant')).toHaveLength(0);
  });

  it('keeps foreign conversations 404-safe before accepting an identity', async () => {
    const h = harness();
    await expect(h.send('a', 'Foreign', { requestId: 'private' }, 'intruder')).rejects.toMatchObject({ status: 404 });
    expect(h.messages).toHaveLength(0); expect(h.pending).toHaveLength(0);
  });

  it('persists cancellation and fences output from an already dispatched provider', async () => {
    const h = harness(); const sending = h.send('a', 'Question').catch((error: unknown) => error);
    await until(() => h.pending.length === 1);
    await h.service.cancelGeneration('owner', 'a', String(h.messages[0].id)); h.pending[0].resolve();
    expect(await sending).toMatchObject({ status: 409 });
    expect(h.messages[0].generationState).toBe('cancelled');
    expect(h.messages.filter((m) => m.role === 'assistant')).toHaveLength(0);
  });

  it('does not relabel an already committed turn as cancelled', async () => {
    const h = harness(); const sending = h.send('a', 'Question', { requestId: 'committed' });
    await until(() => h.pending.length === 1); h.pending[0].resolve(); await sending;
    expect(await h.service.cancelGeneration('owner', 'a', String(h.messages[0].id)))
      .toEqual({ status: 'succeeded' });
    expect(h.messages[0].generationState).toBe('succeeded');
    expect(h.messages.filter((m) => m.role === 'assistant')).toHaveLength(1);
  });

  it('returns a stable failure with the saved turn identity and never automatically calls the provider again', async () => {
    const h = harness(); const sending = h.send('a', 'Question', { requestId: 'failed' }).catch((error: unknown) => error);
    await until(() => h.pending.length === 1); h.pending[0].reject(new Error('synthetic provider failure'));
    expect(await sending).toMatchObject({ status: 503 });
    expect(h.messages[0].generationState).toBe('failed');
    expect(h.messages.filter((m) => m.role === 'assistant')).toHaveLength(0);
    await expect(h.send('a', 'Question', { requestId: 'failed' })).rejects.toMatchObject({ status: 409 });
    expect(h.pending).toHaveLength(1);
  });

  it('marks an expired worker unknown after restart and rejects its late result', async () => {
    const h = harness(); const old = h.send('a', 'Old').catch((error: unknown) => error);
    await until(() => h.pending.length === 1); h.advance(1500);
    const restarted = h.makeService();
    const next = restarted.sendMessage('owner', 'a', 'New', {}, undefined, { requestId: 'after-restart' });
    await until(() => h.pending.length === 2); h.pending[0].resolve();
    expect(await old).toMatchObject({ status: 409 });
    expect(h.messages[0].generationState).toBe('unknown');
    h.pending[1].resolve(); await next;
    expect(h.messages.filter((m) => m.role === 'assistant')).toHaveLength(1);
  });

  it('retains legacy behavior while the candidate flag is disabled', async () => {
    const h = harness(false); const a = h.send('a', 'A'); const b = h.send('a', 'B');
    await until(() => h.pending.length === 2); h.pending[1].resolve(); h.pending[0].resolve();
    await Promise.all([a, b]); expect(h.messages.every((m) => m.messageSeq == null)).toBe(true);
  });
});
