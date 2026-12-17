import { randomUUID } from 'node:crypto';
import { hash } from 'bcryptjs';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import source from '../src/database/data-source';
import { AppModule } from '../src/app.module';
import { ensureRbac } from '../src/bootstrap/ensure-rbac';
import { DomainWorkers } from '../src/operations/domain-workers.service';
import { ApplicationWorkflow } from '../src/applications/application-workflow.service';
import { ApplicationsService } from '../src/applications/applications.service';
import { IntakeAgents } from '../src/applications/intake-agents.service';
import { InterviewBookingsService } from '../src/applications/interview-bookings.service';
import { CvScreeningService } from '../src/applications/cv-screening.service';
import { CreateDomainWorkerOperations1796369400000 } from '../src/database/migrations/1796369400000-CreateDomainWorkerOperations';
import { RegisterPlanningWorker1796380800100 } from '../src/database/migrations/1796380800100-RegisterPlanningWorker';
import { TrackInterviewSpeechJobs1796777700000 } from '../src/database/migrations/1796777700000-TrackInterviewSpeechJobs';
import { RegisterInterviewEvaluationRecovery1797313000000 } from '../src/database/migrations/1797313000000-RegisterInterviewEvaluationRecovery';

describe('Domain worker operations: real SQL, domain-owned CV claims and audited controls', () => {
  let db: DataSource, app: INestApplication, admin: string, intern: string, actor: string;
  let workers: DomainWorkers, workerId: string;
  const config = new ConfigService({ NODE_ENV: 'test' });
  const endpoint = '/api/v1/admin/domain-operations';
  beforeAll(async () => {
    const database = process.env.E2E_DB_NAME ?? '';
    if (!/^VIntern_E2E_CI_\d+_\d+$/.test(database) || source.options.type !== 'mssql') throw Error('Owned isolated SQL database required');
    Object.assign(process.env, { NODE_ENV: 'test', AI_PROVIDER: 'mock', AI_MOCK_ENABLED: 'true', AI_MOCK_RESPONSES_JSON: '{}', AI_EXECUTION_MODE: 'off', APPLICATION_WORKER_ENABLED: 'false', OLLAMA_GLOBAL_CONCURRENCY: '1', OLLAMA_MODEL_CONCURRENCY: '1', OLLAMA_FEATURE_CONCURRENCY: '1', OLLAMA_QUEUE_LIMIT: '25', OLLAMA_ADMISSION_TIMEOUT_MS: '5000' });
    db = new DataSource({ ...source.options, database, logging: false }); await db.initialize(); await ensureRbac(db);
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = module.createNestApplication({ logger: false }); app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true })); await app.init();
    const tokens: string[] = [], password = 'Synthetic-Worker-Operator-123!';
    for (const role of ['admin', 'intern']) {
      const id = randomUUID(), email = id + '@fixture.invalid'; if (role === 'admin') actor = id;
      await db.query("INSERT INTO users(id,email,username,displayName,passwordHash,status) VALUES(@0,@1,@0,N'Worker fixture',@2,'active')", [id, email, await hash(password, 10)]);
      await db.query('INSERT INTO user_roles(userId,roleId) SELECT @0,id FROM roles WHERE code=@1', [id, role]);
      const response = await request(app.getHttpServer()).post('/api/v1/auth/login').send({ email, password }).expect(200); tokens.push(response.body.accessToken);
    }
    [admin, intern] = tokens; workers = app.get(DomainWorkers); workerId = workers.register('cv', false, 1);
  }, 120000);
  afterAll(async () => { await app?.close(); if (db?.isInitialized) await db.destroy(); });
  const get = (path = '') => request(app.getHttpServer()).get(endpoint + path).set('Authorization', 'Bearer ' + admin);
  const command = (body: object) => request(app.getHttpServer()).post(endpoint + '/control').set('Authorization', 'Bearer ' + admin).send(body);
  it('round-trips unused additive operational metadata in an isolated transaction and preserves domain tables', async () => {
    const runner = db.createQueryRunner(); await runner.connect(); await runner.startTransaction();
    try {
      // Reverse the new dependent FK first; preserve the original base-catalog assertions below.
      await new RegisterInterviewEvaluationRecovery1797313000000().down(runner);
      await new TrackInterviewSpeechJobs1796777700000().down(runner);
      const migration = new CreateDomainWorkerOperations1796369400000(); await migration.down(runner); await migration.up(runner);
      const [control] = await runner.query('SELECT COUNT(*) n FROM domain_queue_controls'); expect(control.n).toBe(9);
      const [users] = await runner.query('SELECT COUNT(*) n FROM users WHERE id=@0', [actor]); expect(users.n).toBe(1);
      await new RegisterPlanningWorker1796380800100().up(runner);
      // The base catalog round-trip intentionally recreates only its original nine rows.
      // Restore the later code-review catalog without re-adding its attempt columns.
      await runner.query("INSERT INTO domain_queue_controls(queueKey) VALUES('code_review')");
      expect((await runner.query('SELECT COUNT(*) n FROM domain_queue_controls'))[0].n).toBe(11);
      await new TrackInterviewSpeechJobs1796777700000().up(runner);
      expect((await runner.query('SELECT COUNT(*) n FROM domain_queue_controls'))[0].n).toBe(12);
      await new RegisterInterviewEvaluationRecovery1797313000000().up(runner);
      expect((await runner.query('SELECT COUNT(*) n FROM domain_queue_controls'))[0].n).toBe(13);
      await runner.commitTransaction();
    } catch (error) { await runner.rollbackTransaction(); throw error; } finally { await runner.release(); }
    await workers.heartbeat();
  });
  it('requires current permission and Admin role for reads, history and operational mutations', async () => {
    await request(app.getHttpServer()).get(endpoint).expect(401);
    for (const path of ['', '/history']) await request(app.getHttpServer()).get(endpoint + path).set('Authorization', 'Bearer ' + intern).expect(403);
    await request(app.getHttpServer()).post(endpoint + '/control').set('Authorization', 'Bearer ' + intern).send({ action: 'pause', queue: 'cv', version: 0, requestId: randomUUID() }).expect(403);
  });
  it('enforces HTTP authentication and Admin permission on code review job detail and commands',async()=>{
    const id=randomUUID(),url='/api/v1/admin/code-review-jobs/'+id;
    await request(app.getHttpServer()).get(url).expect(401);
    await request(app.getHttpServer()).get(url).set('Authorization','Bearer '+intern).expect(403);
    await request(app.getHttpServer()).post(url+'/control').set('Authorization','Bearer '+intern).send({}).expect(403);
    await request(app.getHttpServer()).get(url).set('Authorization','Bearer '+admin).expect(404);
    await request(app.getHttpServer()).post(url+'/control').set('Authorization','Bearer '+admin).send({}).expect(400);
  });
  it('rejects unsupported concurrency and arbitrary payloads; persists one audit for concurrent exact replay', async () => {
    await command({ action: 'concurrency', queue: 'knowledge_recovery', limit: 2, version: 0, requestId: randomUUID() }).expect(409);
    await command({ action: 'pause', queue: 'cv', version: 0, requestId: randomUUID(), payload: { send: true } }).expect(400);
    const intent = { action: 'pause', queue: 'cv', version: 0, requestId: randomUUID() };
    const replies = await Promise.all([command(intent), command(intent)]); expect(replies.map(r => r.status)).toEqual([201, 201]); expect(replies[0].body).toEqual(replies[1].body);
    await command({ ...intent, action: 'resume' }).expect(409);
    await command({ ...intent, requestId: randomUUID(), action: 'resume' }).expect(409);
    const [audit] = await db.query("SELECT COUNT(*) n FROM audit_logs WHERE action='domain.worker.control' AND JSON_VALUE(detail,'$.requestId')=@0", [intent.requestId]); expect(audit.n).toBe(1);
    expect(await workers.canPoll('cv')).toBe(false);
  });
  it('keeps queue pause through a new process identity, and a paused CV tick never claims a job', async () => {
    const restarted = new DomainWorkers(db, config), id = restarted.register('cv', true, 2); await restarted.heartbeat();
    expect(id.toLowerCase()).not.toBe(workerId.toLowerCase()); expect(await restarted.canPoll('cv')).toBe(false);
    const round = randomUUID(), cv = randomUUID();
    await db.query("INSERT INTO recruitment_rounds(id,ownerId,name,status,opensAt,closesAt) VALUES(@0,@1,N'Worker controls fixture','open',DATEADD(day,-1,SYSUTCDATETIME()),DATEADD(day,1,SYSUTCDATETIME()))", [round, actor]);
    await db.query("INSERT INTO cv_applications(id,roundId,email,fullName,consentVersion,consentedAt,status,verifiedAt) VALUES(@0,@1,'worker-cv@fixture.invalid',N'Worker fixture CV','fixture',SYSUTCDATETIME(),'queued',SYSUTCDATETIME())", [cv, round]);
    expect(await app.get(ApplicationWorkflow).tick()).toBe(0);
    const [row] = await db.query('SELECT status,workerAttempts,leaseToken FROM cv_applications WHERE id=@0', [cv]); expect(row).toEqual({ status: 'queued', workerAttempts: 0, leaseToken: null });
    await command({ action: 'resume', queue: 'cv', version: 1, requestId: randomUUID() }).expect(201);
    expect(await restarted.canPoll('cv')).toBe(true);
    await restarted.onModuleDestroy(); expect(await restarted.canPoll('cv')).toBe(false);
  });
  it('suspends only the selected worker; heartbeat cannot erase Admin intent or its version', async () => {
    const intent = { action: 'suspend_worker', queue: 'cv', workerId, version: 0, requestId: randomUUID() };
    await command(intent).expect(201); await workers.heartbeat(); expect(await workers.canPoll('cv')).toBe(false);
    const [row] = await db.query('SELECT suspended,version FROM domain_workers WHERE id=@0', [workerId]); expect(row).toEqual({ suspended: true, version: 1 });
    await command({ ...intent, action: 'resume_worker', version: 0, requestId: randomUUID() }).expect(409);
    await command({ ...intent, action: 'resume_worker', version: 1, requestId: randomUUID() }).expect(201); expect(await workers.canPoll('cv')).toBe(true);
  });
  it('enforces a global CV limit from live domain leases, without changing or replaying running jobs', async () => {
    const [cv] = await db.query("SELECT TOP(1) id FROM cv_applications WHERE email='worker-cv@fixture.invalid'");
    await db.query("UPDATE cv_applications SET status='analyzing',leaseToken=NEWID(),leaseUntil=DATEADD(minute,2,SYSUTCDATETIME()) WHERE id=@0", [cv.id]);
    await command({ action: 'concurrency', queue: 'cv', version: 2, limit: 1, requestId: randomUUID() }).expect(201);
    expect(await db.transaction(em => workers.beforeClaim(em, 'cv'))).toBe(false);
    await db.query('UPDATE cv_applications SET leaseUntil=DATEADD(second,-1,SYSUTCDATETIME()) WHERE id=@0', [cv.id]);
    expect(await db.transaction(em => workers.beforeClaim(em, 'cv'))).toBe(true);
    await command({ action: 'concurrency', queue: 'cv', version: 3, limit: null, requestId: randomUUID() }).expect(201);
    const [unchanged] = await db.query('SELECT status,workerAttempts FROM cv_applications WHERE id=@0', [cv.id]); expect(unchanged).toEqual({ status: 'analyzing', workerAttempts: 0 });
  });
  it('uses SQL-wide search/filter/pagination and exposes heartbeat meaning and audited history', async () => {
    for (let i = 0; i < 55; i++) await db.query(`INSERT INTO domain_workers(id,queueKey,instanceId,protocolVersion,enabled,localLimit,activeClaims,heartbeatAt)
      VALUES(@0,'cv',@1,1,1,1,0,DATEADD(minute,-5,SYSUTCDATETIME()))`, [randomUUID(), randomUUID()]);
    const all = await get('?page=1&pageSize=25&queue=cv').expect(200); expect(all.body.total).toBe(57); expect(all.body.items).toHaveLength(25);
    const page = await get('?page=3&pageSize=25&queue=cv').expect(200); expect(page.body.items).toHaveLength(7);
    const offline = await get('?availability=offline&pageSize=100').expect(200); expect(offline.body.total).toBe(55);
    const searched = await get('?search=' + workerId).expect(200); expect(searched.body.total).toBe(1); expect(searched.body.items[0].availability).toBe('disabled');
    expect(searched.body.heartbeatDefinition).toContain('45'); expect(searched.body.queues).toHaveLength(13);
    // Additive contract: retain every original queue and require the newly implemented speech boundary.
    expect(searched.body.queues.map((q: { key: string }) => q.key)).toEqual(['admission_no_show', 'code_review', 'cv', 'interview_evaluation', 'interview_speech', 'knowledge_recovery', 'learning_alerts', 'mail', 'participation', 'planning', 'repository_access', 'repository_sync', 'telemetry_export']);
    expect(searched.body.queues.every((q: { managed: boolean }) => q.managed)).toBe(true);
    expect(searched.body.queues.filter((q: { concurrencyManaged: boolean }) => q.concurrencyManaged).map((q: { key: string }) => q.key)).toEqual(['code_review', 'cv', 'interview_speech']);
    expect(searched.body.queues.find((q: { key: string }) => q.key === 'interview_speech')).toMatchObject({ managed: true, concurrencyManaged: true, concurrencyLimit: 1, appliesTo: 'new_claims_only' });
    expect(searched.body.queues.find((q: { key: string }) => q.key === 'interview_evaluation')).toMatchObject({ managed: true, concurrencyManaged: false, concurrencyLimit: null });
    await command({ action: 'concurrency', queue: 'code_review', version: 0, limit: 1, requestId: randomUUID() }).expect(201);
    expect((await db.query("SELECT concurrencyLimit,version FROM domain_queue_controls WHERE queueKey='code_review'"))[0]).toEqual({ concurrencyLimit: 1, version: 1 });
    const history = await get('/history?queue=cv&pageSize=10').expect(200); expect(history.body.total).toBe(6); expect(history.body.items).toHaveLength(6);
    await get('?pageSize=1000').expect(400); await get('?queue=unknown').expect(400);
    const runner = db.createQueryRunner(); await runner.connect(); await runner.startTransaction(); try { await expect(new CreateDomainWorkerOperations1796369400000().down(runner)).rejects.toThrow('Preserve operational'); } finally { await runner.rollbackTransaction(); await runner.release(); }
  });
  it('serializes two process claims at the existing CV authority and drains a job already claimed before pause', async () => {
    await db.query("UPDATE cv_applications SET status='failed',leaseToken=NULL,leaseUntil=NULL WHERE email='worker-cv@fixture.invalid'");
    const [round] = await db.query('SELECT TOP(1) id FROM recruitment_rounds WHERE ownerId=@0', [actor]);
    const ids = [randomUUID(), randomUUID()];
    for (const id of ids) await db.query("INSERT INTO cv_applications(id,roundId,email,fullName,consentVersion,consentedAt,status,verifiedAt) VALUES(@0,@1,@2,N'Concurrent claim fixture','fixture',SYSUTCDATETIME(),'queued',SYSUTCDATETIME())", [id, round.id, id + '@fixture.invalid']);
    await command({ action: 'concurrency', queue: 'cv', version: 4, limit: 1, requestId: randomUUID() }).expect(201);
    const peer = new DomainWorkers(db, config);
    const peerWorkflow = new ApplicationWorkflow(db, new ConfigService({ AI_PROVIDER: 'mock', NODE_ENV: 'test', APPLICATION_WORKER_ENABLED: 'true' }), app.get(ApplicationsService), app.get(IntakeAgents), app.get(InterviewBookingsService), app.get(CvScreeningService), peer);
    let release!: () => void, entered!: () => void;
    const enteredPromise = new Promise<void>(resolve => { entered = resolve; });
    const hold = new Promise<void>(resolve => { release = resolve; });
    const screening = jest.spyOn(app.get(CvScreeningService), 'latest').mockImplementationOnce(async () => { entered(); await hold; return null; });
    let first: Promise<number> | undefined, timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      first = app.get(ApplicationWorkflow).tick();
      await Promise.race([enteredPromise, new Promise<never>((_, reject) => { timeout = setTimeout(() => reject(Error('CV claim did not reach its screening boundary')), 5000); })]);
      expect(await peerWorkflow.tick()).toBe(0);
      const [counts] = await db.query("SELECT SUM(CASE WHEN status='analyzing' THEN 1 ELSE 0 END) running,SUM(CASE WHEN status='queued' THEN 1 ELSE 0 END) queued FROM cv_applications WHERE id IN(@0,@1)", ids);
      expect(counts).toEqual({ running: 1, queued: 1 });
      await command({ action: 'pause', queue: 'cv', version: 5, requestId: randomUUID() }).expect(201);
      release(); expect(await first).toBe(1);
      const [completed] = await db.query("SELECT COUNT(*) n FROM cv_applications WHERE id IN(@0,@1) AND status='waitlisted' AND leaseToken IS NULL", ids); expect(completed.n).toBe(1);
      expect(await peerWorkflow.tick()).toBe(0);
    } finally {
      release(); if (timeout) clearTimeout(timeout); await first; screening.mockRestore(); await peerWorkflow.onModuleDestroy(); await peer.onModuleDestroy();
    }
  });
});
