import { randomUUID } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import source from '../src/database/data-source';
import { MentorOrdering } from '../src/ai/mentor/ai-mentor-ordering';
import { AiMentorOrderedConversation } from '../src/ai/mentor/entities/ai-mentor-conversation.entity';

/** SQL row locks, BIN2 idempotency keys and fencing on synthetic records only.
 * No Nest app, provider, paid call or primary database connection is used.
 */
describe('SQL2019 mentor ordering on a disposable database', () => {
  let db: DataSource;
  let ordering: MentorOrdering;
  const actor = randomUUID();
  const config = new ConfigService({ AI_MENTOR_ORDERING_ENABLED: 'true', AI_MENTOR_ORDERING_LEASE_MS: 1000 });
  const answer = { answer: 'Synthetic answer.', summary: 'Fixture summary.', followUps: [] };
  async function conversation() {
    const repo = db.getRepository(AiMentorOrderedConversation);
    return repo.save(repo.create({ userId: actor, title: null, status: 'active' }));
  }

  beforeAll(async () => {
    const name = process.env.E2E_DB_NAME ?? '';
    if (!/^VIntern_E2E_CI_\d+_\d+$/.test(name) || process.env.DB_HOST !== '127.0.0.1' || source.options.type !== 'mssql') {
      throw new Error('Isolated SQL fixture required.');
    }
    db = new DataSource({ ...source.options, database: name, synchronize: false, logging: false });
    await db.initialize(); await db.runMigrations({ transaction: 'all' });
    await db.query(`INSERT INTO users(id,email,username,displayName,passwordHash,status)
      VALUES(@0,@1,@2,N'Synthetic mentor user',N'not-an-authentication-fixture','active')`,
    [actor, `mentor-${actor}@example.invalid`, `mentor-${actor}`]);
    ordering = new MentorOrdering(db, config);
  }, 120000);
  afterAll(async () => { if (db?.isInitialized) await db.destroy(); });

  it('serializes simultaneous acceptance, reserves reply slots and enforces FIFO across workers', async () => {
    const c = await conversation();
    const turns = await Promise.all([
      ordering.accept(actor.toUpperCase(), c.id, 'First synthetic question.', undefined, { requestId: 'first' }),
      ordering.accept(actor, c.id, 'Second synthetic question.', undefined, { requestId: 'second' }),
    ]);
    turns.sort((a, b) => a.userMessage.messageSeq! - b.userMessage.messageSeq!);
    expect(turns.map((turn) => turn.userMessage.messageSeq)).toEqual([1, 3]);
    const first = await ordering.poll(actor, c.id, turns[0].userMessage.id, randomUUID());
    expect(first.kind).toBe('claimed');
    if (first.kind !== 'claimed') throw new Error('Expected first lease.');
    expect(await ordering.poll(actor, c.id, turns[1].userMessage.id, randomUUID())).toEqual({ kind: 'waiting' });
    expect(await ordering.heartbeat(actor, first.lease)).toBe(true);
    const history = await ordering.history(first.lease, 20);
    expect(history.map((m) => m.content)).toEqual([turns[0].userMessage.content]);
    await ordering.commit(actor, first.lease, answer, randomUUID());
    const next = await ordering.poll(actor, c.id, turns[1].userMessage.id, randomUUID());
    expect(next.kind).toBe('claimed');
    if (next.kind !== 'claimed') throw new Error('Expected second lease.');
    expect((await ordering.history(next.lease, 20)).map((m) => m.content))
      .toEqual([turns[0].userMessage.content, answer.answer, turns[1].userMessage.content]);
    await ordering.commit(actor, next.lease, answer, randomUUID());
    expect((await db.query('SELECT messageSeq FROM ai_mentor_messages WHERE conversationId=@0 ORDER BY messageSeq', [c.id]))
      .map((row: { messageSeq: number }) => row.messageSeq)).toEqual([1, 2, 3, 4]);
  });

  it('deduplicates the same request key while keeping differently cased keys distinct', async () => {
    const c = await conversation();
    const [a, b] = await Promise.all([
      ordering.accept(actor, c.id, 'Same intent.', undefined, { requestId: 'Case-A' }),
      ordering.accept(actor, c.id, 'Same intent.', undefined, { requestId: 'Case-A' }),
    ]);
    expect(a.userMessage.id.toLowerCase()).toBe(b.userMessage.id.toLowerCase());
    await expect(ordering.accept(actor, c.id, 'Changed intent.', undefined, { requestId: 'Case-A' }))
      .rejects.toMatchObject({ status: 409 });
    const distinct = await ordering.accept(actor, c.id, 'Other intent.', undefined, { requestId: 'case-a' });
    expect(distinct.userMessage.id.toLowerCase()).not.toBe(a.userMessage.id.toLowerCase());
    expect((await db.query('SELECT COUNT(*) n FROM ai_mentor_messages WHERE conversationId=@0', [c.id]))[0].n).toBe(2);
  });

  it('persists cancel first, fences late output and never replays the cancelled intent', async () => {
    const c = await conversation();
    const turn = await ordering.accept(actor, c.id, 'Cancel this.', undefined, { requestId: 'cancel' });
    const polled = await ordering.poll(actor, c.id, turn.userMessage.id, randomUUID());
    if (polled.kind !== 'claimed') throw new Error('Expected lease.');
    await ordering.cancel(actor, c.id, turn.userMessage.id);
    expect(await ordering.heartbeat(actor, polled.lease)).toBe(false);
    await expect(ordering.commit(actor, polled.lease, answer, randomUUID())).rejects.toMatchObject({ status: 409 });
    expect(await ordering.poll(actor, c.id, turn.userMessage.id, randomUUID()))
      .toMatchObject({ kind: 'terminal', code: 'AI_MENTOR_GENERATION_CANCELLED' });
    expect((await db.query("SELECT COUNT(*) n FROM ai_mentor_messages WHERE conversationId=@0 AND role='assistant'", [c.id]))[0].n).toBe(0);
  });

  it('marks an expired worker outcome unknown and fences commit after a fresh process claims the next turn', async () => {
    const c = await conversation();
    const old = await ordering.accept(actor, c.id, 'Old turn.', undefined);
    const claim = await ordering.poll(actor, c.id, old.userMessage.id, randomUUID());
    if (claim.kind !== 'claimed') throw new Error('Expected lease.');
    await db.query('UPDATE ai_mentor_conversations SET generationLeaseUntil=DATEADD(second,-1,SYSUTCDATETIME()) WHERE id=@0', [c.id]);
    const restarted = new MentorOrdering(db, config);
    const next = await restarted.accept(actor, c.id, 'Fresh turn.', undefined);
    expect(await restarted.poll(actor, c.id, old.userMessage.id, randomUUID()))
      .toMatchObject({ kind: 'terminal', code: 'AI_MENTOR_OUTCOME_UNKNOWN' });
    expect((await restarted.poll(actor, c.id, next.userMessage.id, randomUUID())).kind).toBe('claimed');
    await expect(ordering.commit(actor, claim.lease, answer, randomUUID())).rejects.toMatchObject({ status: 409 });
  });

  it('rejects foreign ownership and archives without admitting later turns', async () => {
    const c = await conversation();
    await expect(ordering.accept(randomUUID(), c.id, 'Foreign.', undefined)).rejects.toMatchObject({ status: 404 });
    await ordering.cancel(actor, c.id, undefined, true);
    await expect(ordering.accept(actor, c.id, 'Archived.', undefined)).rejects.toMatchObject({ status: 409 });
    expect((await db.query('SELECT COUNT(*) n FROM ai_mentor_messages WHERE conversationId=@0', [c.id]))[0].n).toBe(0);
  });
});
