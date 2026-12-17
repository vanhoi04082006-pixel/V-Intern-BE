import { randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import source from '../src/database/data-source';
import { AppModule } from '../src/app.module';
import { ensureRbac } from '../src/bootstrap/ensure-rbac';
import { InterviewSession } from '../src/recruitment/entities/interview-session.entity';
import { RecruitmentProfile } from '../src/recruitment/entities/recruitment-profile.entity';

describe('Interview evaluation Admin history — real SQL and HTTP', () => {
  let app: INestApplication, db: DataSource, admin: string, intern: string, actor: string, session: InterviewSession;
  const api = () => request(app.getHttpServer());
  const route = () => '/api/v1/admin/interview-evaluation-jobs/' + session.id;
  beforeAll(async () => {
    if (!/^VIntern_E2E_CI_\d+_\d+$/.test(process.env.E2E_DB_NAME ?? '') || source.options.type !== 'mssql') throw Error('Fresh owned SQL Server fixture required');
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = module.createNestApplication({ logger: false }); app.setGlobalPrefix('api/v1'); await app.init();
    db = app.get(DataSource); await ensureRbac(db);
    const ids: string[] = [], tokens: string[] = [];
    for (const role of ['admin', 'intern']) {
      const id = randomUUID(); ids.push(id);
      await db.query("INSERT INTO users(id,email,username,displayName,passwordHash,status) VALUES(@0,@1,@0,N'PRIVATE_CANDIDATE_CANARY','unused-no-login','active')", [id, id + '@fixture.invalid']);
      await db.query('INSERT INTO user_roles(userId,roleId) SELECT @0,id FROM roles WHERE code=@1', [id, role]);
      tokens.push(app.get(JwtService).sign({ sub: id, av: 0 }));
    }
    [actor] = ids; [admin, intern] = tokens;
    const profiles = db.getRepository(RecruitmentProfile), sessions = db.getRepository(InterviewSession);
    const profile = await profiles.save(profiles.create({ userId: ids[1], selectedRole: 'frontend', status: 'evaluation_pending', attemptCount: 2 }));
    session = await sessions.save(sessions.create({ userId: ids[1], profileId: profile.id, roleCode: 'frontend', status: 'evaluating', attemptNumber: 2, questionCount: 8, evaluationStartedAt: new Date() }));
    for (let index = 1; index <= 55; index++) {
      const generation = new Date(Date.now() - (56 - index) * 1000).toISOString();
      await db.query(`INSERT INTO interview_evaluation_attempts(id,sessionId,attemptNumber,generation,status,startedAt,deadlineAt,completedAt,errorCode)
        VALUES(NEWID(),@0,@1,CONVERT(datetime2,@2,127),'failed',CONVERT(datetime2,@2,127),DATEADD(minute,11,CONVERT(datetime2,@2,127)),SYSUTCDATETIME(),'AI_PROVIDER_TIMEOUT')`, [session.id, index, generation]);
    }
  }, 120000);
  afterAll(async () => { await app?.close(); });

  it('requires authenticated current Admin permission and rejects invalid history requests', async () => {
    await api().get(route()).expect(401);
    await api().get(route()).set('Authorization', 'Bearer ' + intern).expect(403);
    for (const query of [{ page: 0 }, { pageSize: 1000000 }, { stream: 'prompts' }, { stream: 'attempts;DROP TABLE users' }, { unknown: 'x' }]) {
      await api().get(route()).query(query).set('Authorization', 'Bearer ' + admin).expect(400);
    }
  });
  it('returns the complete SQL attempt count and third page beyond50 without private inputs', async () => {
    const response = await api().get(route()).query({ stream: 'attempts', page: 3, pageSize: 25 }).set('Authorization', 'Bearer ' + admin).expect(200);
    expect(response.body.job.id.toLowerCase()).toBe(session.id.toLowerCase());
    expect(response.body.job.interviewAttemptNumber).toBe(2);
    expect(response.body.history).toMatchObject({ stream: 'attempts', page: 3, pageSize: 25, total: 55, totals: { attempts: 55, agents: 0, aiRuns: 0, inferenceReceipts: 0 } });
    expect(response.body.history.items.map((row: { attemptNumber: number }) => row.attemptNumber)).toEqual([5, 4, 3, 2, 1]);
    expect(JSON.stringify(response.body)).not.toMatch(/PRIVATE_CANDIDATE_CANARY|passwordHash|rubricSnapshot|answerText|inputJson|sealedPayload|progressPercent/);
  });
  it('includes the business job in the real searchable paged registry', async () => {
    const response = await api().get('/api/v1/admin/ai-operations/jobs').query({ source: 'interview_evaluation', id: session.id, page: 1, pageSize: 25 }).set('Authorization', 'Bearer ' + admin).expect(200);
    expect(response.body.total).toBe(1);
    expect(response.body.items[0]).toMatchObject({ source: 'interview_evaluation', status: 'evaluating' });
  });
  it('shows saved history after Backend reconstruction and does not invent old attempts', async () => {
    await app.close();
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = module.createNestApplication({ logger: false }); app.setGlobalPrefix('api/v1'); await app.init(); db = app.get(DataSource);
    const response = await api().get(route()).set('Authorization', 'Bearer ' + admin).expect(200);
    expect(response.body.history.total).toBe(55);
    const repo = db.getRepository(InterviewSession), legacy = await repo.save(repo.create({ userId: session.userId, profileId: session.profileId, roleCode: 'frontend', status: 'evaluation_failed', attemptNumber: 3, questionCount: 8, evaluationStartedAt: new Date() }));
    const view = await api().get('/api/v1/admin/interview-evaluation-jobs/' + legacy.id).set('Authorization', 'Bearer ' + admin).expect(200);
    expect(view.body.job.legacyHistory).toBe(true);
    expect(view.body.history.total).toBe(0);
  });
  it('rechecks role revocation even with a previously valid token', async () => {
    await db.query('DELETE ur FROM user_roles ur JOIN roles r ON r.id=ur.roleId WHERE ur.userId=@0 AND r.code=\'admin\'', [actor]);
    try { await api().get(route()).set('Authorization', 'Bearer ' + admin).expect(403); }
    finally { await db.query("INSERT INTO user_roles(userId,roleId) SELECT @0,id FROM roles WHERE code='admin'", [actor]); }
  });
});
