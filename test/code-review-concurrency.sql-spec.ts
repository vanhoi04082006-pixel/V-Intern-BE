import { randomUUID } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import source from '../src/database/data-source';
import { Task } from '../src/tasks/entities/task.entity';
import { DomainWorkers } from '../src/operations/domain-workers.service';
import { claimReviewJob, enqueueReviewJob, heartbeatReviewJob, ReviewJobLease } from '../src/code-review/code-review-job-state';

describe('Code review shared SQL admission across worker instances', () => {
  let db: DataSource;
  beforeAll(async () => {
    const database = process.env.E2E_DB_NAME ?? '';
    if (source.options.type !== 'mssql' || !/^VIntern_E2E_CI_\d+_\d+$/.test(database)) throw Error('Owned isolated SQL fixture required');
    db = new DataSource({ ...source.options, database, logging: false });
    await db.initialize();
  }, 120000);
  afterAll(async () => { if (db?.isInitialized) await db.destroy(); });

  it('serializes claims at the configured global limit and releases expired leases without accepting stale heartbeats', async () => {
    const actor = randomUUID(), project = randomUUID(), config = new ConfigService({ NODE_ENV: 'test' });
    await db.query("INSERT INTO users(id,email,username,displayName,passwordHash,status) VALUES(@0,@1,@0,N'Concurrency fixture','unused','active')", [actor, actor + '@fixture.invalid']);
    await db.query("INSERT INTO projects(id,code,name,description,mentorId,status,difficulty) VALUES(@0,@0,N'Review limits',N'Synthetic',@1,'active','beginner')", [project, actor]);
    const ids: string[] = [];
    for (let index = 0; index < 2; index++) {
      const task = await db.getRepository(Task).save({ code: randomUUID(), title: 'Synthetic concurrency', projectId: project,
        assigneeId: actor, status: 'review', priority: 'medium', progress: 50 });
      const submission = randomUUID();
      await db.query(`INSERT INTO task_submissions(id,taskId,internId,prUrl,summary,status,headSha,repositoryId)
        VALUES(@0,@1,@2,'https://github.com/fixture/repo/pull/1',N'Synthetic','submitted',@3,12345)`, [submission, task.id, actor, 'a'.repeat(40)]);
      ids.push((await db.transaction(em => enqueueReviewJob(em, submission, actor)))!);
    }
    const workers = [new DomainWorkers(db, config), new DomainWorkers(db, config)];
    for (const worker of workers) { worker.register('code_review', true, 1); await worker.heartbeat(); }
    const claim = (worker: DomainWorkers, id: string) => db.transaction(async em => {
      const allowed = await worker.beforeClaim(em, 'code_review');
      return claimReviewJob(em, id, 'c'.repeat(64), allowed);
    });
    try {
      await db.query("UPDATE domain_queue_controls SET concurrencyLimit=1 WHERE queueKey='code_review'");
      const claims = await Promise.all(workers.map((worker, index) => claim(worker, ids[index])));
      expect(claims.filter(Boolean)).toHaveLength(1);
      const winner = claims.findIndex(Boolean), loser = 1 - winner, lease = claims[winner] as ReviewJobLease;
      expect(await claim(workers[loser], ids[loser])).toBeNull();
      const [queued] = await db.query('SELECT status,jobAttempts FROM submission_code_reviews WHERE id=@0', [ids[loser]]);
      expect(queued).toEqual({ status: 'queued', jobAttempts: 0 });
      await db.query('UPDATE submission_code_reviews SET leaseUntil=DATEADD(second,-1,SYSUTCDATETIME()) WHERE id=@0', [lease.reviewId]);
      expect(await heartbeatReviewJob(db, lease)).toBe(false);
      expect(await claim(workers[loser], ids[loser])).not.toBeNull();
      await db.query("UPDATE domain_queue_controls SET concurrencyLimit=2 WHERE queueKey='code_review'");
      expect(await claim(workers[winner], ids[winner])).not.toBeNull();
      const [active] = await db.query("SELECT COUNT(*) total FROM submission_code_reviews WHERE status='running' AND leaseUntil>SYSUTCDATETIME()");
      expect(active.total).toBe(2);
      const [effects] = await db.query('SELECT (SELECT COUNT(*) FROM ai_runs) aiRuns,(SELECT COUNT(*) FROM code_review_attempts) attempts');
      expect(effects).toEqual({ aiRuns: 0, attempts: 0 });
    } finally { for (const worker of workers) await worker.onModuleDestroy(); }
  });
});
