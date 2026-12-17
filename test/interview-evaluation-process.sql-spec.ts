import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import source from '../src/database/data-source';
import { InterviewSession } from '../src/recruitment/entities/interview-session.entity';
import { RecruitmentProfile } from '../src/recruitment/entities/recruitment-profile.entity';
import { InterviewService } from '../src/recruitment/interview.service';
import { RecruitmentService } from '../src/recruitment/recruitment.service';

describe('Interview evaluation actual process crash — owned SQL and child only', () => {
  let db: DataSource;
  beforeAll(async () => {
    const name = process.env.E2E_DB_NAME ?? '';
    if (!/^VIntern_E2E_CI_\d+_\d+$/.test(name) || source.options.type !== 'mssql') throw Error('Fresh owned SQL Server fixture required');
    db = new DataSource({ ...source.options, database: name, logging: false }); await db.initialize();
  }, 120000);
  afterAll(async () => { if (db?.isInitialized) await db.destroy(); });

  it('recovers a journaled request after terminating its own process without replaying inference or rejecting the candidate', async () => {
    const owner = randomUUID(), backend = resolve(__dirname, '..');
    await db.query("INSERT INTO users(id,email,username,displayName,passwordHash,status) VALUES(@0,@1,@0,N'Synthetic crash fixture','unused-no-login','active')", [owner, owner + '@fixture.invalid']);
    const profiles = db.getRepository(RecruitmentProfile), sessions = db.getRepository(InterviewSession);
    const profile = await profiles.save(profiles.create({ userId: owner, selectedRole: 'frontend', status: 'evaluation_pending', attemptCount: 2 }));
    const saved = await sessions.save(sessions.create({ userId: owner, profileId: profile.id, roleCode: 'frontend', status: 'submitted', attemptNumber: 2, questionCount: 8, submittedAt: new Date() }));
    const session = await sessions.findOneByOrFail({ id: saved.id });
    const helper = join(backend, 'test/fixtures/interview-evaluation-process.cjs');
    const runtimeHashes = Object.fromEntries(['dist/recruitment/recruitment-evaluation.service.js', 'dist/recruitment/interview-evaluation-journal.js', 'dist/database/data-source.js', 'test/fixtures/interview-evaluation-process.cjs']
      .map(file => [file, createHash('sha256').update(readFileSync(join(backend, file))).digest('hex')]));
    const child = spawn(process.execPath, ['--max-old-space-size=256', helper, session.id], { cwd: backend, env: { ...process.env, INTERVIEW_FIXTURE_BE_ROOT: backend, DB_NAME: process.env.E2E_DB_NAME }, windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
    const closed = new Promise<void>(resolveExit => child.once('close', () => resolveExit()));
    let frame: { attemptId: string; runId: string };
    try {
      frame = await new Promise((resolveFrame, reject) => {
        const timeout = setTimeout(() => reject(Error('CRASH_FIXTURE_CHECKPOINT_TIMEOUT')), 15000);
        child.once('error', error => { clearTimeout(timeout); reject(error); });
        child.once('exit', () => { clearTimeout(timeout); reject(Error('CRASH_FIXTURE_EXITED_BEFORE_CHECKPOINT')); });
        child.once('message', (message: unknown) => {
          clearTimeout(timeout);
          if (!message || typeof message !== 'object' || !('type' in message) || message.type !== 'durable_provider_checkpoint' || !('attemptId' in message) || !('runId' in message)) return reject(Error('INVALID_CRASH_FIXTURE_CHECKPOINT'));
          resolveFrame(message as { attemptId: string; runId: string });
        });
      });
      const [before] = await db.query('SELECT status FROM interview_evaluation_attempts WHERE id=@0', [frame.attemptId]); expect(before.status).toBe('running');
      expect(child.kill('SIGKILL')).toBe(true); await closed;
      expect(child.exitCode !== null || child.signalCode !== null).toBe(true);
      // Advance stored expiry after the real process death; no11-minute sleep
      // and no claim that wall-clock timeout/physical inference was measured.
      const expired = new Date(Date.now() - 700000).toISOString();
      await db.query(`UPDATE interview_sessions SET evaluationStartedAt=CONVERT(datetime2,@1,127) WHERE id=@0;
        UPDATE interview_evaluation_attempts SET generation=CONVERT(datetime2,@1,127),deadlineAt=DATEADD(millisecond,660000,CONVERT(datetime2,@1,127)) WHERE id=@2`, [session.id, expired, frame.attemptId]);
      const restarted = new InterviewService(new ConfigService({}), {} as RecruitmentService, db);
      const result = await restarted.getOwn(session.userId, session.id);
      expect(result.status).toBe('evaluation_failed'); expect(result.attemptNumber).toBe(2);
      await restarted.getOwn(session.userId, session.id);
      const [attempt] = await db.query('SELECT status,errorCode FROM interview_evaluation_attempts WHERE id=@0', [frame.attemptId]);
      expect(attempt).toMatchObject({ status: 'interrupted', errorCode: 'INTERVIEW_EVALUATION_INTERRUPTED' });
      const [counts] = await db.query(`SELECT
        (SELECT COUNT(*) FROM recruitment_results WHERE sessionId=@0) results,
        (SELECT COUNT(*) FROM notifications WHERE userId=@1) notifications,
        (SELECT COUNT(*) FROM interview_evaluation_ai_links WHERE attemptId=@2 AND aiRunId=@3) links,
        (SELECT COUNT(*) FROM audit_logs WHERE targetId=CONVERT(nvarchar(36),@0) AND action='evaluation.interrupted') audits`, [session.id, session.userId, frame.attemptId, frame.runId]);
      expect(counts).toEqual({ results: 0, notifications: 0, links: 1, audits: 1 });
      const afterProfile = await profiles.findOneByOrFail({ id: profile.id }); expect(afterProfile.status).toBe('evaluation_pending'); expect(afterProfile.attemptCount).toBe(2);
      for (const [file, sha] of Object.entries(runtimeHashes)) expect(createHash('sha256').update(readFileSync(join(backend, file))).digest('hex')).toBe(sha);
      if (process.env.LOCAL_AI_E2E_OUTPUT) writeFileSync(process.env.LOCAL_AI_E2E_OUTPUT + '.process-crash-proof.json', JSON.stringify({ status: 'VERIFIED', ownedChildPid: child.pid, ownedChildClosed: true, storedExpiryAdvancedByFixture: true, realInferenceCalls: 0, duplicateMutations: 0, runtimeHashes }));
    } finally { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); await closed; }
  }, 25000);
});
