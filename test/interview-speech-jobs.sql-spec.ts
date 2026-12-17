import { DataSource } from 'typeorm';
import source from '../src/database/data-source';
import { TrackInterviewSpeechJobs1796777700000 } from '../src/database/migrations/1796777700000-TrackInterviewSpeechJobs';
import { randomUUID } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import { DomainWorkers } from '../src/operations/domain-workers.service';
import { RecruitmentProfile } from '../src/recruitment/entities/recruitment-profile.entity';
import { InterviewSession } from '../src/recruitment/entities/interview-session.entity';

describe('Interview speech processing ledger — isolated SQL schema', () => {
  let db: DataSource;
  beforeAll(async () => {
    if (!/^VIntern_E2E_CI_\d+_\d+$/.test(process.env.E2E_DB_NAME ?? '') || source.options.type !== 'mssql') throw Error('Fresh owned SQL Server fixture required');
    db = new DataSource({ ...source.options, database: process.env.E2E_DB_NAME, logging: false }); await db.initialize();
  }, 120000);
  afterAll(async () => { if (db?.isInitialized) await db.destroy(); });
  it('registers a paused/concurrency-capable speech queue alongside the existing controls', async () => {
    const [queue] = await db.query("SELECT paused,concurrencyLimit,version FROM domain_queue_controls WHERE queueKey='interview_speech'");
    expect(queue).toEqual({ paused: false, concurrencyLimit: 1, version: 0 });
    const [table] = await db.query("SELECT COUNT(*) total FROM sys.tables WHERE name='interview_speech_jobs'"); expect(table.total).toBe(1);
  });
  it('reverses and reapplies an empty ledger transactionally without removing shared controls', async () => {
    const [prior] = await db.query('SELECT COUNT(*) total FROM domain_queue_controls');
    const runner = db.createQueryRunner(); await runner.startTransaction();
    try { const migration = new TrackInterviewSpeechJobs1796777700000(); await migration.down(runner); await migration.up(runner); await runner.commitTransaction(); }
    catch (error) { await runner.rollbackTransaction(); throw error; } finally { await runner.release(); }
    const [after] = await db.query('SELECT COUNT(*) total FROM domain_queue_controls'); expect(after.total).toBe(prior.total);
  });
  it('enforces global and per-process leases, pause and suspension at the existing worker claim boundary', async () => {
    const workers = new DomainWorkers(db, new ConfigService({ NODE_ENV: 'test' })), workerId = workers.register('interview_speech', true, 2);
    await workers.heartbeat();
    const claim = () => db.transaction(em => workers.beforeClaim(em, 'interview_speech'));
    expect(await claim()).toBe(true);
    const user = randomUUID(), question = randomUUID(), meeting = randomUUID();
    await db.query("INSERT INTO users(id,email,username,displayName,passwordHash,status) VALUES(@0,@1,@0,N'Synthetic speech lease','unused-no-login','active')", [user, user + '@fixture.invalid']);
    const profiles = db.getRepository(RecruitmentProfile), sessions = db.getRepository(InterviewSession);
    const profile = await profiles.save(profiles.create({ userId: user, selectedRole: 'frontend', status: 'interview_in_progress', attemptCount: 1 }));
    const session = await sessions.save(sessions.create({ userId: user, profileId: profile.id, roleCode: 'frontend', status: 'in_progress', attemptNumber: 1, questionCount: 10, startedAt: new Date(), expiresAt: new Date(Date.now() + 600000) }));
    await db.query(`INSERT INTO interview_session_questions(id,sessionId,position,category,promptSnapshot,difficultySnapshot,rubricSnapshot)
      VALUES(@0,@1,1,'technical',N'Synthetic question','medium',N'{}')`, [question, session.id]);
    await db.query(`INSERT INTO interview_meetings(id,sessionId,status,version,policyVersion,consentVersion,consentedAt)
      VALUES(@0,@1,'active',1,'fixture','fixture',SYSUTCDATETIME())`, [meeting, session.id]);
    const addJob = async () => {
      const id = randomUUID(); await db.query(`INSERT INTO interview_speech_jobs(id,requestId,sessionId,meetingId,questionId,questionKind,operation,status,requestHash,inputHash,promptHash,roomVersion,generation,workerId,leaseId,leaseUntil,provider)
        VALUES(@0,NEWID(),@1,@2,@3,'main','stt','running',@4,@4,@4,1,1,@5,NEWID(),DATEADD(minute,1,SYSUTCDATETIME()),'protocol-fixture')`, [id, session.id, meeting, question, '0'.repeat(64), workerId]); return id;
    };
    const first = await addJob(); expect(await claim()).toBe(false);
    await db.query("UPDATE domain_queue_controls SET concurrencyLimit=3 WHERE queueKey='interview_speech'"); expect(await claim()).toBe(true);
    await addJob(); expect(await claim()).toBe(false);
    await db.query('UPDATE interview_speech_jobs SET leaseUntil=DATEADD(second,-1,SYSUTCDATETIME()) WHERE id=@0', [first]); expect(await claim()).toBe(true);
    await db.query("UPDATE domain_queue_controls SET concurrencyLimit=NULL WHERE queueKey='interview_speech'"); expect(await claim()).toBe(false);
    await db.query("UPDATE domain_queue_controls SET concurrencyLimit=3,paused=1 WHERE queueKey='interview_speech'"); expect(await claim()).toBe(false);
    await db.query("UPDATE domain_queue_controls SET paused=0 WHERE queueKey='interview_speech'");
    await db.query('UPDATE domain_workers SET suspended=1 WHERE id=@0', [workerId]); expect(await claim()).toBe(false);
    const [jobs] = await db.query("SELECT COUNT(*) total FROM interview_speech_jobs WHERE status='running'"); expect(jobs.total).toBe(2);
    const runner = db.createQueryRunner(); await runner.startTransaction();
    try { await expect(new TrackInterviewSpeechJobs1796777700000().down(runner)).rejects.toThrow(/Preserve interview speech/); }
    finally { await runner.rollbackTransaction(); await runner.release(); }
  });
});
