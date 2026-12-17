import { randomUUID } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import source from '../src/database/data-source';
import { AiService } from '../src/ai/ai.service';
import { CareerRolesService } from '../src/career-roles/career-roles.service';
import { InterviewService } from '../src/recruitment/interview.service';
import { RecruitmentEvaluationService } from '../src/recruitment/recruitment-evaluation.service';
import { RecruitmentService } from '../src/recruitment/recruitment.service';
import { InterviewSession } from '../src/recruitment/entities/interview-session.entity';
import { RecruitmentProfile } from '../src/recruitment/entities/recruitment-profile.entity';
import { nextEvaluationStartedAt } from '../src/recruitment/interview-evaluation-lease';
import { InterviewEvaluationRecoveryWorker } from '../src/recruitment/interview-evaluation-recovery.worker';
import { DomainWorkers } from '../src/operations/domain-workers.service';
import { beginEvaluationAttempt } from '../src/recruitment/interview-evaluation-journal';

describe('Interview evaluation abandonment and generation fencing — isolated SQL', () => {
  let db: DataSource;
  const interviews = () => new InterviewService(new ConfigService({}), {} as RecruitmentService, db);
  const evaluator = () => new RecruitmentEvaluationService({} as AiService, {} as RecruitmentService, db, {} as CareerRolesService);
  beforeAll(async () => {
    const name = process.env.E2E_DB_NAME ?? '';
    if (!/^VIntern_E2E_CI_\d+_\d+$/.test(name) || source.options.type !== 'mssql') throw Error('Fresh owned SQL Server fixture required');
    db = new DataSource({ ...source.options, database: name, logging: false });
    await db.initialize();
  }, 120000);
  afterAll(async () => { if (db?.isInitialized) await db.destroy(); });

  async function fixture(ageMs = 700000) {
    const id = randomUUID();
    await db.query("INSERT INTO users(id,email,username,displayName,passwordHash,status) VALUES(@0,@1,@0,N'Synthetic interview recovery','unused-no-login','active')", [id, id + '@fixture.invalid']);
    const profiles = db.getRepository(RecruitmentProfile);
    const profile = await profiles.save(profiles.create({ userId: id, selectedRole: 'frontend', status: 'evaluation_pending', attemptCount: 2 }));
    const sessions = db.getRepository(InterviewSession), start = new Date(Date.now() - ageMs);
    const saved = await sessions.save(sessions.create({ userId: id, profileId: profile.id, roleCode: 'frontend', status: 'evaluating', attemptNumber: 2, questionCount: 8, evaluationStartedAt: start, submittedAt: start }));
    return sessions.findOneByOrFail({ id: saved.id });
  }
  async function counts(session: InterviewSession) {
    const [row] = await db.query(`SELECT
      (SELECT COUNT(*) FROM recruitment_results WHERE sessionId=@0) results,
      (SELECT COUNT(*) FROM notifications WHERE userId=@1) notifications,
      (SELECT COUNT(*) FROM audit_logs WHERE targetId=CONVERT(nvarchar(36),@0) AND action='evaluation.interrupted') recoveries`, [session.id, session.userId]);
    return row as { results: number; notifications: number; recoveries: number };
  }

  it('restores a persisted abandoned session after service reconstruction; concurrent refresh audits once', async () => {
    const session = await fixture();
    const views = await Promise.all([interviews().getOwn(session.userId, session.id), interviews().getOwn(session.userId, session.id)]);
    expect(views.map(view => view.status)).toEqual(['evaluation_failed', 'evaluation_failed']);
    expect(views.map(view => view.attemptNumber)).toEqual([2, 2]);
    expect(await counts(session)).toEqual({ results: 0, notifications: 0, recoveries: 1 });
    const profile = await db.getRepository(RecruitmentProfile).findOneByOrFail({ id: session.profileId });
    expect(profile.status).toBe('evaluation_pending');
    expect(profile.attemptCount).toBe(2);
    expect((await interviews().getOwn(session.userId, session.id)).status).toBe('evaluation_failed');
  });

  it('preserves an active claim and prevents a foreign principal from recovering an abandoned claim', async () => {
    const live = await fixture(1000), stale = await fixture();
    expect((await interviews().getOwn(live.userId, live.id)).status).toBe('evaluating');
    await expect(interviews().getOwn(randomUUID(), stale.id)).rejects.toMatchObject({ status: 404 });
    expect((await db.getRepository(InterviewSession).findOneByOrFail({ id: stale.id })).status).toBe('evaluating');
    expect(await counts(stale)).toEqual({ results: 0, notifications: 0, recoveries: 0 });
  });

  it('fences late failure and success after a replacement claim without mutating a score or profile', async () => {
    const stale = await fixture();
    await interviews().getOwn(stale.userId, stale.id);
    const generation = nextEvaluationStartedAt(stale.evaluationStartedAt);
    await db.getRepository(InterviewSession).update(stale.id, { status: 'evaluating', evaluationStartedAt: generation });
    await evaluator()['markEvaluationFailed'](stale);
    await expect(evaluator()['persistEvaluation'](stale, {
      technicalScore: 99, softSkillScore: 99, criteria: [], strengths: [], weaknesses: [], feedback: 'Synthetic late output', recommendedRole: null,
    }, null, 'fixture-not-inference', {})).rejects.toMatchObject({ response: expect.objectContaining({ code: 'AI_EVALUATION_FAILED' }) });
    const current = await db.getRepository(InterviewSession).findOneByOrFail({ id: stale.id });
    expect(current.status).toBe('evaluating');
    expect(current.evaluationStartedAt?.getTime()).toBe(generation.getTime());
    expect(await counts(stale)).toEqual({ results: 0, notifications: 0, recoveries: 1 });
  });

  it('direct explicit retry recovers the abandoned claim and uses the same session without incrementing attempts', async () => {
    const session = await fixture(), evaluate = jest.fn(async () => ({ status: 'evaluation_failed' as const, result: null }));
    const result = await interviews().retryEvaluation(session.userId, session.id, { actorId: session.userId }, evaluate);
    expect(evaluate).toHaveBeenCalledTimes(1);
    expect(evaluate.mock.calls[0]).toEqual([session.id, { actorId: session.userId }]);
    expect(result.session.status).toBe('evaluation_failed');
    expect(result.session.attemptNumber).toBe(2);
    expect(await counts(session)).toEqual({ results: 0, notifications: 0, recoveries: 1 });
    expect((await db.getRepository(RecruitmentProfile).findOneByOrFail({ id: session.profileId })).attemptCount).toBe(2);
  });

  it('recovers journalled abandoned evaluations across workers with pause, suspension, restart and graceful drain', async () => {
    const stale = await fixture(), live = await fixture(1000);
    await db.transaction(async em => {
      await em.query('SELECT id FROM interview_sessions WITH(UPDLOCK,HOLDLOCK) WHERE id=@0', [stale.id]);
      await beginEvaluationAttempt(em, stale);
    });
    const config = new ConfigService({ NODE_ENV: 'test' }), registry = new DomainWorkers(db, config);
    const worker = new InterviewEvaluationRecoveryWorker(db, interviews(), config, registry);
    const peerRegistry = new DomainWorkers(db, config);
    const peer = new InterviewEvaluationRecoveryWorker(db, interviews(), config, peerRegistry);
    await registry.heartbeat(); await peerRegistry.heartbeat();
    try {
      await db.query("UPDATE domain_queue_controls SET paused=1 WHERE queueKey='interview_evaluation'");
      expect(await worker.tick()).toBe(0);
      await db.query("UPDATE domain_queue_controls SET paused=0 WHERE queueKey='interview_evaluation'");
      await db.query("UPDATE domain_workers SET suspended=1 WHERE queueKey='interview_evaluation'");
      expect(await worker.tick()).toBe(0);
      expect((await db.getRepository(InterviewSession).findOneByOrFail({ id: stale.id })).status).toBe('evaluating');
      await db.query("UPDATE domain_workers SET suspended=0 WHERE queueKey='interview_evaluation'");
      await Promise.all([worker.tick(), worker.tick(), peer.tick()]);
      expect((await db.getRepository(InterviewSession).findOneByOrFail({ id: stale.id })).status).toBe('evaluation_failed');
      expect((await db.getRepository(InterviewSession).findOneByOrFail({ id: live.id })).status).toBe('evaluating');
      expect(await counts(stale)).toEqual({ results: 0, notifications: 0, recoveries: 1 });
      const [attempt] = await db.query('SELECT status,errorCode FROM interview_evaluation_attempts WHERE sessionId=@0', [stale.id]);
      expect(attempt).toEqual({ status: 'interrupted', errorCode: 'INTERVIEW_EVALUATION_INTERRUPTED' });
      const [audit] = await db.query("SELECT actorId,detail FROM audit_logs WHERE targetId=CONVERT(nvarchar(36),@0) AND action='evaluation.interrupted'", [stale.id]);
      expect(audit.actorId).toBeNull(); expect(JSON.parse(audit.detail).source).toBe('worker');
      await worker.onModuleDestroy(); expect(await worker.tick()).toBe(0);
      expect(await peer.tick()).toBe(0);
      expect((await db.getRepository(RecruitmentProfile).findOneByOrFail({ id: stale.profileId })).attemptCount).toBe(2);
    } finally {
      await worker.onModuleDestroy(); await peer.onModuleDestroy(); await registry.onModuleDestroy(); await peerRegistry.onModuleDestroy();
    }
  });
});
