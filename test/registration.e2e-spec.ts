import { randomUUID } from 'crypto';
import { hash } from 'bcryptjs';
import { INestApplication, ValidationPipe, VersioningType } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import source from '../src/database/data-source';
import { ensureRbac } from '../src/bootstrap/ensure-rbac';
const password = 'Registration-123!', base = '/api/v1/auth/register';
let db: DataSource, app: INestApplication;
beforeAll(async () => {
  const database = process.env.E2E_DB_NAME ?? '';
  if (!/^VIntern_E2E_[A-Za-z0-9_]+$/.test(database) || source.options.type !== 'mssql') throw Error('Disposable SQL database required.');
  db = new DataSource({ ...source.options, database }); await db.initialize(); await db.runMigrations({ transaction: 'all' }); await ensureRbac(db);
  const module = await Test.createTestingModule({ imports: [AppModule] }).compile(); app = module.createNestApplication({ logger: false });
  app.setGlobalPrefix('api'); app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' }); app.useGlobalPipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true })); await app.init();
}, 120000);
afterAll(async () => { await app?.close(); if (db?.isInitialized) await db.destroy(); });
const payload = () => ({ fullName: 'Sinh viên đăng ký', email: `signup.${randomUUID()}@vintern.test`, password, acceptedTerms: true });
describe('removed public account registration', () => {
  it('returns 404 without creating an account or issuing a session', async () => {
    const data = payload();
    const response = await request(app.getHttpServer()).post(base).send(data).expect(404);
    expect(response.headers['set-cookie']).toBeUndefined();
    const [count] = await db.query('SELECT COUNT(*) n FROM users WHERE email=@0', [data.email]);
    expect(count.n).toBe(0);
  });
});

describe('orientation before project placement', () => {
  it.each([5, 10])('hides the answer key and enables placement at 80%% for %d questions', async (total) => {
    const id = randomUUID();
    const email = `orientation.${id}@vintern.test`;
    await db.query("INSERT INTO users(id,email,username,displayName,passwordHash,status) VALUES(@0,@1,@2,N'Sinh viên nội quy',@3,'active')", [id, email, `orientation_${id}`, await hash(password, 10)]);
    await db.query("INSERT INTO user_roles(userId,roleId) SELECT @0,id FROM roles WHERE code='intern'", [id]);
    await db.query("INSERT INTO recruitment_profiles(userId,status,selectedRole,recruitedAt,orientationPending) VALUES(@0,'passed','frontend',SYSUTCDATETIME(),1)", [id]);
    if (total === 5) await db.query('UPDATE recruitment_profiles SET orientationVersion=(SELECT MIN(version) FROM orientation_versions) WHERE userId=@0', [id]);
    const response = await request(app.getHttpServer()).post('/api/v1/auth/login').send({ email, password }).expect(200);
    const auth = `Bearer ${response.body.accessToken}`;
    const orientation = '/api/v1/orientation/me';
    const view = await request(app.getHttpServer()).get(orientation).set('Authorization', auth).expect(200);
    expect(view.body.questions).toHaveLength(total);
    const threshold = total * 0.8;
    expect(view.body.requiredCorrect).toBe(threshold);
    expect(view.body.questions.every((item: Record<string, unknown>) => !('answer' in item))).toBe(true);
    const [published] = await db.query('SELECT questions FROM orientation_versions WHERE version=@0', [view.body.version]);
    const answerKey = (JSON.parse(published.questions) as Array<{ answer: number }>).map(x => x.answer);
    const attempt = (answers: number[], acknowledged = true) => request(app.getHttpServer()).post(orientation).set('Authorization', auth).send({ version: view.body.version, acknowledged, answers });
    await attempt(answerKey, false).expect(400);
    await attempt(answerKey.slice(1)).expect(400);
    const bad = await attempt(answerKey.map((x, i) => i <= total - threshold ? (x + 1) % 3 : x)).expect(201);
    expect(bad.body).toEqual({ correct: threshold - 1, total, passed: false });
    const [pending] = await db.query('SELECT orientationPending FROM recruitment_profiles WHERE userId=@0', [id]);
    expect(pending.orientationPending).toBe(true);
    const pass = await attempt(answerKey.map((x, i) => i < total - threshold ? (x + 1) % 3 : x)).expect(201);
    expect(pass.body).toEqual({ correct: threshold, total, passed: true });
    const [ready] = await db.query('SELECT orientationPending FROM recruitment_profiles WHERE userId=@0', [id]);
    expect(ready.orientationPending).toBe(false);
  });
});
