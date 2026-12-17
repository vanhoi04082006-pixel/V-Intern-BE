import { DataSource } from 'typeorm';
import source from '../src/database/data-source';
import { randomUUID } from 'node:crypto';
import { InterviewSession } from '../src/recruitment/entities/interview-session.entity';
import { RecruitmentProfile } from '../src/recruitment/entities/recruitment-profile.entity';
import { beginEvaluationAttempt, finishEvaluationAttempt, linkEvaluationRun, assertEvaluationAttempt, EvaluationAttempt } from '../src/recruitment/interview-evaluation-journal';
import { TrackInterviewEvaluationAttempts1796724600000 } from '../src/database/migrations/1796724600000-TrackInterviewEvaluationAttempts';
import { nextEvaluationStartedAt } from '../src/recruitment/interview-evaluation-lease';

describe('Interview evaluation durable attempt journal — isolated SQL', () => {
  let db: DataSource;
  beforeAll(async () => {
    const name = process.env.E2E_DB_NAME ?? '';
    if (!/^VIntern_E2E_CI_\d+_\d+$/.test(name) || source.options.type !== 'mssql') throw Error('Fresh owned SQL Server fixture required');
    db = new DataSource({ ...source.options, database: name, logging: false });
    await db.initialize();
  }, 120000);
  afterAll(async () => { if (db?.isInitialized) await db.destroy(); });
  it('creates persistent attempts and AI-run correlation separately from inference receipts', async () => {
    const [row] = await db.query("SELECT COUNT(*) total FROM sys.tables WHERE name IN('interview_evaluation_attempts','interview_evaluation_ai_links')");
    expect(row.total).toBe(2);
  });

  it('reverses and reapplies an empty migration transactionally', async () => {
    const runner = db.createQueryRunner();
    await runner.startTransaction();
    try {
      const migration = new TrackInterviewEvaluationAttempts1796724600000();
      await migration.down(runner);
      await migration.up(runner);
      await runner.commitTransaction();
    } catch (error) { await runner.rollbackTransaction(); throw error; }
    finally { await runner.release(); }
    const [row] = await db.query("SELECT COUNT(*) total FROM sys.tables WHERE name IN('interview_evaluation_attempts','interview_evaluation_ai_links')");
    expect(row.total).toBe(2);
  });

  async function fixture() {
    const id = randomUUID();
    await db.query("INSERT INTO users(id,email,username,displayName,passwordHash,status) VALUES(@0,@1,@0,N'Synthetic evaluation journal','unused-no-login','active')", [id, id + '@fixture.invalid']);
    const profiles = db.getRepository(RecruitmentProfile), sessions = db.getRepository(InterviewSession);
    const profile = await profiles.save(profiles.create({ userId: id, selectedRole: 'frontend', status: 'evaluation_pending', attemptCount: 2 }));
    // Deliberately not representable by SQL datetime's3.33ms precision. The
    // journal must preserve the domain datetime2 claim exactly through raw SQL.
    const generation = new Date(Math.floor(Date.now() / 1000) * 1000 + 138);
    const saved = await sessions.save(sessions.create({ userId: id, profileId: profile.id, roleCode: 'frontend', status: 'evaluating', attemptNumber: 2, questionCount: 8, evaluationStartedAt: generation }));
    return sessions.findOneByOrFail({ id: saved.id });
  }
  const begin = (session: InterviewSession) => db.transaction(async em => {
    const locked = await em.getRepository(InterviewSession).createQueryBuilder('s').setLock('pessimistic_write').where('s.id=:id', { id: session.id }).getOneOrFail();
    return beginEvaluationAttempt(em, locked);
  });
  let preserved: EvaluationAttempt;

  it('deduplicates concurrent claims of one generation and keeps technical attempts distinct from interview attempts', async () => {
    const session = await fixture(), [first, second] = await Promise.all([begin(session), begin(session)]);
    expect(first.id).toBe(second.id);
    preserved = first;
    await db.transaction(em => finishEvaluationAttempt(em, session, 'failed', 'AI_PROVIDER_UNAVAILABLE', true));
    const next = { ...session, evaluationStartedAt: nextEvaluationStartedAt(session.evaluationStartedAt) };
    await db.getRepository(InterviewSession).save(next);
    const attempt = await begin(next);
    expect(attempt.id).not.toBe(first.id);
    const rows = await db.query('SELECT attemptNumber,status,errorCode,completedAt FROM interview_evaluation_attempts WHERE sessionId=@0 ORDER BY attemptNumber', [session.id]);
    expect(rows.map((row: { attemptNumber: number; status: string }) => [row.attemptNumber, row.status])).toEqual([[1, 'failed'], [2, 'running']]);
    expect(rows[0].completedAt).toBeInstanceOf(Date);
    expect(rows[0].errorCode).toBe('AI_PROVIDER_UNAVAILABLE');
    expect((await db.getRepository(RecruitmentProfile).findOneByOrFail({ id: session.profileId })).attemptCount).toBe(2);
  });

  it('links multiple decision/final runs idempotently and preserves a reused run link across attempts', async () => {
    const session = await fixture(), attempt = await begin(session), run = randomUUID(), decision = randomUUID();
    await Promise.all([linkEvaluationRun(db, attempt, run), linkEvaluationRun(db, attempt, run)]);
    await linkEvaluationRun(db, attempt, decision);
    const [count] = await db.query('SELECT COUNT(*) total FROM interview_evaluation_ai_links WHERE attemptId=@0', [attempt.id]);
    expect(count.total).toBe(2);
    await db.transaction(em => finishEvaluationAttempt(em, session, 'interrupted', 'INTERVIEW_EVALUATION_INTERRUPTED', true));
    session.evaluationStartedAt = nextEvaluationStartedAt(session.evaluationStartedAt);
    await db.getRepository(InterviewSession).save(session);
    const replacement = await begin(session);
    await linkEvaluationRun(db, replacement, run);
    const [reused] = await db.query('SELECT COUNT(*) total FROM interview_evaluation_ai_links WHERE aiRunId=@0', [run]);
    expect(reused.total).toBe(2);
  });

  it('rejects old/expired owners before dispatch or linkage and cannot complete the replacement attempt', async () => {
    const session = await fixture(), old = await begin(session);
    await db.transaction(em => finishEvaluationAttempt(em, session, 'interrupted', null, true));
    session.evaluationStartedAt = nextEvaluationStartedAt(session.evaluationStartedAt);
    await db.getRepository(InterviewSession).save(session);
    const replacement = await begin(session);
    await expect(linkEvaluationRun(db, old, randomUUID())).rejects.toMatchObject({ status: 409 });
    await db.query('UPDATE interview_evaluation_attempts SET deadlineAt=DATEADD(second,-1,SYSUTCDATETIME()) WHERE id=@0', [replacement.id]);
    await expect(db.transaction(em => assertEvaluationAttempt(em, replacement))).rejects.toMatchObject({ status: 409 });
    await db.transaction(em => finishEvaluationAttempt(em, { ...session, evaluationStartedAt: old.generation }, 'failed', 'STALE'));
    const [row] = await db.query('SELECT status FROM interview_evaluation_attempts WHERE id=@0', [replacement.id]);
    expect(row.status).toBe('running');
  });

  it('rolls back the journal together with the domain transaction and records no invented legacy attempt', async () => {
    const session = await fixture();
    await expect(db.transaction(async em => { await beginEvaluationAttempt(em, session); throw Error('SYNTHETIC_ROLLBACK'); })).rejects.toThrow('SYNTHETIC_ROLLBACK');
    await db.transaction(em => finishEvaluationAttempt(em, session, 'interrupted'));
    const [row] = await db.query('SELECT COUNT(*) total FROM interview_evaluation_attempts WHERE sessionId=@0', [session.id]);
    expect(row.total).toBe(0);
  });

  it('refuses destructive rollback after history exists', async () => {
    expect(preserved.id).toBeTruthy();
    const runner = db.createQueryRunner();
    await runner.startTransaction();
    try {
      await expect(new TrackInterviewEvaluationAttempts1796724600000().down(runner)).rejects.toThrow(/Preserve interview/);
    } finally { await runner.rollbackTransaction(); await runner.release(); }
    const [row] = await db.query('SELECT COUNT(*) total FROM interview_evaluation_attempts');
    expect(row.total).toBeGreaterThan(0);
  });
});
