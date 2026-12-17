import { createDatabaseSql } from '../src/database/create-database-sql';
import { scriptedBusinessDecision } from './fixtures/business-agent-provider';
import { createConnection } from 'node:net';
import { randomUUID } from 'node:crypto';
import { hash } from 'bcryptjs';
import { INestApplication, ValidationPipe, VersioningType } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { AI_PROVIDER_TOKEN, type AiProvider } from '../src/ai/ai-provider.interface';
import { ensureRbac } from '../src/bootstrap/ensure-rbac';
import { ENTITIES } from '../src/database/entities';
import migrationSource from '../src/database/data-source';
import { Role } from '../src/rbac/entities/role.entity';
import { User } from '../src/users/entities/user.entity';
import { UserRole } from '../src/rbac/entities/user-role.entity';
import { ensureRecruitedProfile, userIdByEmail } from './recruitment-fixtures';

/**
 * AI sprint/task generation e2e (redesign §17-19/§41-42).
 *
 * - Draft comes from a SCRIPTED provider (no network), is validated, and
 *   persists nothing.
 * - Confirm re-validates, creates sprints+tasks transactionally, and is
 *   idempotent per requestId (retry never duplicates).
 * - Cross-instructor draft/confirm is 403; tampered drafts are 400.
 *
 * SAFETY: disposable DB only (E2E_DB_NAME), real migrations, scripted AI.
 */

const DB_HOST = process.env.DB_HOST ?? 'localhost';
const DB_PORT = Number(process.env.DB_PORT ?? 1433);
const DB_NAME = process.env.E2E_DB_NAME ?? '';
const DB_USER = process.env.DB_USERNAME ?? 'vintern_app';
const DB_PASS = process.env.DB_PASSWORD ?? '';

function tcpReachable(host: string, port: number, timeoutMs = 2000): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = createConnection({ host, port });
    const done = (ok: boolean) => {
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => done(true));
    socket.once('timeout', () => done(false));
    socket.once('error', () => done(false));
  });
}

interface ScriptedStep {
  respond?: unknown;
  fail?: string;
}

class ScriptableTestAiProvider implements AiProvider {
  readonly name = 'test-ai';
  readonly model = 'test-model-sprint-plan';
  private steps: ScriptedStep[] = [];
  script(steps: ScriptedStep[]): void {
    this.steps = [...steps];
  }
  async generateStructured<T>(req: {
    task: string;
    validate: (raw: unknown) => T;
  }): Promise<{ data: T; provider: string; model: string; latencyMs: number; inputTokens: number | null; outputTokens: number | null }> {
    const control = scriptedBusinessDecision(req, this.name, this.model); if (control) return control;
    const step = this.steps.shift();
    if (!step) throw new Error('No scripted AI step left');
    if (step.fail) {
      const err = new Error(step.fail);
      (err as { retryable?: boolean }).retryable = false;
      throw err;
    }
    return { data: req.validate(step.respond), provider: this.name, model: this.model, latencyMs: 1, inputTokens: 11, outputTokens: 22 };
  }
}

let app: INestApplication;
let dataSource: DataSource;
let testProvider: ScriptableTestAiProvider;
const RUN = Date.now().toString(36);

/** Minimal valid template that pins documentation + rubric for published task specs. */
function templateDefinition(code: string) {
  return {
    code,
    name: `E2E Generation ${code}`,
    description: 'Template used to prove reviewed AI plans publish against a pinned revision.',
    difficulty: 'intermediate',
    category: 'web',
    slug: 'e2e-generation', estimatedDurationDays: 14, recommendedTeamSize: 2,
    businessRules: ['Server validates every published plan before writing tasks.'],
    architecture: { overview: 'React client, NestJS API and SQL Server storage.', entities: ['Task'], apiSuggestions: ['POST /tasks'], frontendPages: ['/tasks'] },
    milestones: [{ title: 'Foundation demo', day: 14, taskKeys: ['api'], acceptance: 'Published tasks are visible to assigned interns.' }],
    expectedOutcome: 'A published sprint plan with documented task specs.',
    techStack: ['React', 'NestJS', 'SQL Server'],
    roles: ['frontend', 'backend'],
    roleDetails: [
      { code: 'frontend', title: 'Frontend Developer', countMin: 1, countMax: 1, requiredSkills: ['React', 'REST'] },
      { code: 'backend', title: 'Backend Developer', countMin: 1, countMax: 1, requiredSkills: ['NestJS', 'SQL'] },
    ],
    modules: ['Auth', 'Tasks'],
    objectives: { business: 'Deliver a working task board', learning: ['Full-stack delivery'], product: ['Working board'] },
    scopeIn: ['Web board'], scopeOut: ['Mobile app'],
    functionalRequirements: ['Authentication', 'Task board'],
    nonFunctionalRequirements: ['p95 list under 300ms'],
    sprints: [
      {
        name: 'Foundation', goal: 'Setup and auth', durationDays: 14,
        tasks: [{ key: 'api', dependsOn: [] as string[], estimatedHours: 12, complexity: 'medium', priority: 'high', recommendedOrder: 1, skillTags: ['REST', 'auth'], title: 'Auth API', requirements: 'JWT login with refresh cookies', dod: ['Login works'], role: 'backend', storyPoints: 5 }],
      },
    ],
    dod: ['Main flows work', 'Demo succeeds'],
    rubricVersion: 'task-review-v1',
    scenarios: ['E2E happy path'],
    documentation: 'Template documentation shown on every published task spec.',
    expectedOutputs: { deliverables: ['Task board frontend', 'Task API'], artifacts: ['Demo video'] },
    acceptance: { definitionOfDone: ['DoD item one'], qualityGates: ['No blocker defects'] },
  };
}

beforeAll(async () => {
  if (!DB_NAME) {
    throw new Error('[E2E BLOCKED] E2E_DB_NAME is not set. Point it at a DISPOSABLE database.');
  }
  if (!(await tcpReachable(DB_HOST, DB_PORT))) {
    throw new Error(`[E2E BLOCKED] SQL Server ${DB_HOST}:${DB_PORT} unreachable.`);
  }
  const adminDs = new DataSource({
    type: 'mssql', host: DB_HOST, port: DB_PORT, database: 'master', username: DB_USER, password: DB_PASS,
    options: { useUTC: true, encrypt: (process.env.DB_ENCRYPT ?? 'false') !== 'false', trustServerCertificate: true }, logging: false,
  });
  await adminDs.initialize();
  await adminDs.query(createDatabaseSql(DB_NAME, process.env.DB_FILES_ROOT));
  await adminDs.destroy();

  const migDs = new DataSource({
    type: 'mssql', host: DB_HOST, port: DB_PORT, database: DB_NAME, username: DB_USER, password: DB_PASS,
    options: { useUTC: true, encrypt: (process.env.DB_ENCRYPT ?? 'false') !== 'false', trustServerCertificate: true },
    synchronize: false, logging: false, entities: ENTITIES,
    migrations: migrationSource.options.migrations,
    migrationsRun: false,
  });
  await migDs.initialize();
  await migDs.runMigrations();
  await migDs.destroy();

  dataSource = new DataSource({
    type: 'mssql', host: DB_HOST, port: DB_PORT, database: DB_NAME, username: DB_USER, password: DB_PASS,
    options: { useUTC: true, encrypt: (process.env.DB_ENCRYPT ?? 'false') !== 'false', trustServerCertificate: true },
    synchronize: false, logging: false, entities: ENTITIES, migrationsRun: false,
  });
  await dataSource.initialize();

  testProvider = new ScriptableTestAiProvider();
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(AI_PROVIDER_TOKEN)
    .useValue(testProvider)
    .compile();
  app = moduleRef.createNestApplication();
  app.setGlobalPrefix('api');
  app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
  await app.listen(0);

  await ensureRbac(dataSource);
  const roles = dataSource.getRepository(Role);
  const users = dataSource.getRepository(User);
  const userRoles = dataSource.getRepository(UserRole);
  const instructorRole = await roles.findOneOrFail({ where: { code: 'instructor' } });
  const internRole = await roles.findOneOrFail({ where: { code: 'intern' } });
  const specs = [
    { email: `e2e-gen-a-${RUN}@vintern.test`, username: `e2e-gen-a-${RUN}`, roleId: instructorRole.id },
    { email: `e2e-gen-b-${RUN}@vintern.test`, username: `e2e-gen-b-${RUN}`, roleId: instructorRole.id },
    { email: `e2e-gen-fe-${RUN}@vintern.test`, username: `e2e-gen-fe-${RUN}`, roleId: internRole.id },
    { email: `e2e-gen-be-${RUN}@vintern.test`, username: `e2e-gen-be-${RUN}`, roleId: internRole.id },
    { email: `e2e-gen-tfe-${RUN}@vintern.test`, username: `e2e-gen-tfe-${RUN}`, roleId: internRole.id },
    { email: `e2e-gen-tbe-${RUN}@vintern.test`, username: `e2e-gen-tbe-${RUN}`, roleId: internRole.id },
  ];
  for (const spec of specs) {
    const existing = await users.findOne({ where: { email: spec.email } });
    if (!existing) {
      const created = await users.save(
        users.create({
          email: spec.email, username: spec.username, displayName: spec.username,
          passwordHash: await hash('E2e-Password-1', 10), status: 'active',
        }),
      );
      await userRoles.insert({ userId: created.id, roleId: spec.roleId });
    }
  }
  await ensureRecruitedProfile(dataSource, await userIdByEmail(dataSource, `e2e-gen-fe-${RUN}@vintern.test`));
  await ensureRecruitedProfile(dataSource, await userIdByEmail(dataSource, `e2e-gen-be-${RUN}@vintern.test`), 'backend');
  await ensureRecruitedProfile(dataSource, await userIdByEmail(dataSource, `e2e-gen-tfe-${RUN}@vintern.test`));
  await ensureRecruitedProfile(dataSource, await userIdByEmail(dataSource, `e2e-gen-tbe-${RUN}@vintern.test`), 'backend');
}, 180_000);

afterAll(async () => {
  await app?.close();
  await dataSource?.destroy();
});

function apiBase(): string {
  const addr = app.getHttpServer().address() as { port: number };
  return `http://127.0.0.1:${addr.port}`;
}

async function login(email: string): Promise<string> {
  const res = await request(apiBase())
    .post('/api/v1/auth/login')
    .send({ email, password: 'E2e-Password-1' });
  if (res.status !== 200) throw new Error(`login failed for ${email}: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body.accessToken as string;
}

describe('AI sprint/task generation', () => {
  let instructorA: string;
  let instructorB: string;
  let sessionA: string;
  let projectA: string;
  let feId: string;
  let beId: string;
  let tfeId: string;
  let tbeId: string;

  beforeAll(async () => {
    instructorA = await login(`e2e-gen-a-${RUN}@vintern.test`);
    instructorB = await login(`e2e-gen-b-${RUN}@vintern.test`);
    feId = await userIdByEmail(dataSource, `e2e-gen-fe-${RUN}@vintern.test`);
    beId = await userIdByEmail(dataSource, `e2e-gen-be-${RUN}@vintern.test`);
    tfeId = await userIdByEmail(dataSource, `e2e-gen-tfe-${RUN}@vintern.test`);
    tbeId = await userIdByEmail(dataSource, `e2e-gen-tbe-${RUN}@vintern.test`);
    const session = await request(apiBase()).post('/api/v1/sessions').set('Authorization', `Bearer ${instructorA}`).send({
      code: `E2E-GEN-SS-${RUN}`, name: 'Generation session', description: 'ai generation fixture',
      startDate: '2026-11-01T00:00:00.000Z', endDate: '2026-12-31T00:00:00.000Z',
    });
    expect(session.status).toBe(201);
    sessionA = session.body.id;
    const project = await request(apiBase()).post('/api/v1/projects').set('Authorization', `Bearer ${instructorA}`).send({
      code: `E2E-GEN-PJ-${RUN}`, name: 'Generation project', description: 'ai generation fixture with a real description',
    });
    expect(project.status).toBe(201);
    projectA = project.body.id;
    expect((await request(apiBase()).patch(`/api/v1/projects/${projectA}`).set('Authorization', `Bearer ${instructorA}`).send({ status: 'active' })).status).toBe(200);
    await request(apiBase()).put(`/api/v1/projects/${projectA}/slots`).set('Authorization', `Bearer ${instructorA}`).send({
      slots: [{ roleCode: 'frontend', requiredCount: 1 }, { roleCode: 'backend', requiredCount: 1 }],
    });
    for (const [internId, role] of [[feId, 'frontend'], [beId, 'backend']] as const) {
      const assigned = await request(apiBase()).post('/api/v1/assignments').set('Authorization', `Bearer ${instructorA}`).send({
        internId, projectId: projectA, sessionId: sessionA, role,
      });
      expect(assigned.status).toBe(201);
    }
  });

  it('drafts a plan from real context without persisting anything', async () => {
    testProvider.script([{
      respond: {
        sprints: [{
          name: 'Sprint 1', goal: 'Scaffold',
          startDate: '2026-11-01T00:00:00.000Z', endDate: '2026-11-14T00:00:00.000Z',
          tasks: [
            { title: 'Login UI', priority: 'high', storyPoints: 3, dueDate: '2026-11-05T00:00:00.000Z', suggestedRole: 'frontend', assigneeId: feId },
            { title: 'Auth API', priority: 'high', storyPoints: 5, dueDate: '2026-11-06T00:00:00.000Z', suggestedRole: 'backend', assigneeId: beId },
          ],
        }],
      },
    }]);
    const res = await request(apiBase()).post('/api/v1/ai-generations/sprint-plan/draft').set('Authorization', `Bearer ${instructorA}`).send({
      projectId: projectA, sessionId: sessionA, sprintCount: 1,
    });
    expect(res.status).toBe(201);
    expect(res.body.draft.sprints).toHaveLength(1);
    expect(res.body.draft.sprints[0].tasks).toHaveLength(2);
    expect(res.body.run.provider).toBe('test-ai');
    const count = await request(apiBase()).get('/api/v1/sprints').set('Authorization', `Bearer ${instructorA}`);
    expect(count.body.meta.total).toBe(0);
  });

  it('flags role mismatches and strips unknown assignees instead of failing', async () => {
    testProvider.script([{
      respond: {
        sprints: [{
          name: 'Sprint X', startDate: '2026-11-01T00:00:00.000Z', endDate: '2026-11-14T00:00:00.000Z',
          tasks: [
            { title: 'Migrate DB', suggestedRole: 'backend', assigneeId: feId },
            { title: 'Ghost task', assigneeId: '00000000-0000-4000-8000-000000000000' },
          ],
        }],
      },
    }]);
    const res = await request(apiBase()).post('/api/v1/ai-generations/sprint-plan/draft').set('Authorization', `Bearer ${instructorA}`).send({
      projectId: projectA, sessionId: sessionA,
    });
    expect(res.status).toBe(201);
    expect(res.body.warnings.length).toBeGreaterThanOrEqual(2);
  });

  it('confirms a reviewed draft, retries idempotently, rejects tampered drafts and strangers', async () => {
    const requestId = randomUUID();
    const draft = {
      milestones: [{ key: 'demo', title: 'Integration demo', dueDate: '2026-11-10', taskKeys: ['api', 'ui'] }],
      sprints: [{
        name: 'Confirmed Sprint', goal: 'Ship it',
        startDate: '2026-11-01T00:00:00.000Z', endDate: '2026-11-14T00:00:00.000Z',
        tasks: [
          { key: 'api', title: 'Confirmed task', priority: 'medium', storyPoints: 2, suggestedRole: 'frontend', assigneeId: feId, dueDate: '2026-11-04', expectedOutput: 'Validated endpoint', estimatedHours: 4, skillTags: ['REST'], acceptanceCriteria: ['Reject invalid input'] },
          { key: 'ui', title: 'Dependent task', priority: 'medium', storyPoints: 3, suggestedRole: 'frontend', assigneeId: feId, dueDate: '2026-11-08', dependsOn: ['api'], expectedOutput: 'Working form', estimatedHours: 6, skillTags: ['React'], acceptanceCriteria: ['Submit valid form'] },
        ],
      }],
    };
    const first = await request(apiBase()).post('/api/v1/ai-generations/sprint-plan/confirm').set('Authorization', `Bearer ${instructorA}`).send({
      projectId: projectA, sessionId: sessionA, draft, requestId,
    });
    expect(first.status).toBe(201);
    expect(first.body.sprintCount).toBe(1);
    expect(first.body.taskCount).toBe(2);
    expect(first.body.deduped).toBe(false);
    const milestoneRows = await dataSource.query('SELECT title,status FROM session_milestones WHERE sessionId=@0', [sessionA]);
    expect(milestoneRows).toEqual([{ title: 'Integration demo', status: 'pending' }]);
    const storedSpecs = await dataSource.query('SELECT specJson FROM task_specs WHERE taskId=@0', [first.body.taskIds[1]]);
    expect(JSON.parse(storedSpecs[0].specJson)).toMatchObject({ expectedOutput: 'Working form', estimatedHours: 6, skillTags: ['React'], dependencies: [{ key: 'api', taskId: first.body.taskIds[0] }], milestones: [{ key: 'demo' }] });
    const sourcePath = `/api/v1/tasks/${first.body.taskIds[1]}/spec/source`;
    const sourceSpec = await request(apiBase()).get(sourcePath).set('Authorization', `Bearer ${instructorA}`).expect(200);
    expect(JSON.stringify(sourceSpec.body)).toBe(JSON.stringify(JSON.parse(storedSpecs[0].specJson)));
    await request(apiBase()).get(sourcePath).set('Authorization', `Bearer ${instructorB}`).expect(403);
    const blocked = await request(apiBase()).patch(`/api/v1/tasks/${first.body.taskIds[1]}`).set('Authorization', `Bearer ${instructorA}`).send({ status: 'doing' });
    expect(blocked.status).toBe(409);
    expect(blocked.body.code).toBe('TASK_DEPENDENCIES_PENDING');
    for (const status of ['doing', 'review', 'done']) await request(apiBase()).patch(`/api/v1/tasks/${first.body.taskIds[0]}`).set('Authorization', `Bearer ${instructorA}`).send({ status }).expect(200);
    const unchangedSource = await request(apiBase()).get(sourcePath).set('Authorization', `Bearer ${instructorA}`).expect(200);
    expect(JSON.stringify(unchangedSource.body)).toBe(JSON.stringify(sourceSpec.body));
    await request(apiBase()).patch(`/api/v1/tasks/${first.body.taskIds[1]}`).set('Authorization', `Bearer ${instructorA}`).send({ status: 'doing' }).expect(200);
    const replay = await request(apiBase()).post('/api/v1/ai-generations/sprint-plan/confirm').set('Authorization', `Bearer ${instructorA}`).send({
      projectId: projectA, sessionId: sessionA, draft, requestId,
    });
    expect(replay.status).toBe(201);
    expect(replay.body.deduped).toBe(true);
    expect(replay.body.sprintCount).toBe(1);
    const notices = await dataSource.query("SELECT type,linkUrl FROM notifications WHERE userId=@0 AND type='session.plan_published'", [feId]);
    expect(notices).toHaveLength(1);
    expect(notices[0].linkUrl).toBe('/intern/work');
    const tampered = await request(apiBase()).post('/api/v1/ai-generations/sprint-plan/confirm').set('Authorization', `Bearer ${instructorA}`).send({
      projectId: projectA, sessionId: sessionA, draft: { sprints: [] }, requestId: randomUUID(),
    });
    expect(tampered.status).toBe(400);
    expect(tampered.body.code).toBe('AI_INVALID_RESPONSE');
    const stranger = await request(apiBase()).post('/api/v1/ai-generations/sprint-plan/confirm').set('Authorization', `Bearer ${instructorB}`).send({
      projectId: projectA, sessionId: sessionA, draft, requestId: randomUUID(),
    });
    expect(stranger.status).toBe(403);
    const board = await request(apiBase()).get('/api/v1/sprints').set('Authorization', `Bearer ${instructorA}`);
    expect(board.body.meta.total).toBe(1);
  });

  it('publishes a reviewed draft for a template session against its pinned revision', async () => {
    const template = await request(apiBase()).post('/api/v1/project-templates').set('Authorization', `Bearer ${instructorA}`)
      .send(templateDefinition(`E2E-GEN-TPL-${RUN}`));
    expect(template.status).toBe(201);
    expect(template.body.version).toBe(1);

    const started = await request(apiBase()).post(`/api/v1/project-templates/${template.body.id}/start`).set('Authorization', `Bearer ${instructorA}`).send({
      name: `Template generation session ${RUN}`, startDate: '2026-11-01T00:00:00.000Z', endDate: '2026-12-31T00:00:00.000Z', requestId: randomUUID(),
    });
    expect(started.status).toBe(201);
    expect(started.body.templateVersion).toBe(1);
    const projectId: string = started.body.projectId;
    const sessionId: string = started.body.sessionId;

    for (const [internId, role] of [[tfeId, 'frontend'], [tbeId, 'backend']] as const) {
      const assigned = await request(apiBase()).post('/api/v1/assignments').set('Authorization', `Bearer ${instructorA}`).send({
        internId, projectId, sessionId, role,
      });
      expect(assigned.status).toBe(201);
    }
    // Template runs start as `upcoming`; publishing a plan requires a started session.
    // Start auto-triggers one persisted AI plan in the background, so script that
    // call plus the reviewed draft and wait for the auto plan before drafting.
    const planResponse = () => ({
      sprints: [{
        name: 'Published Sprint', goal: 'Ship the task board',
        startDate: '2026-11-01T00:00:00.000Z', endDate: '2026-11-14T00:00:00.000Z',
        tasks: [
          { key: 'ui', title: 'Task board UI', description: 'Render the task board', documentation: '1. Đọc hợp đồng GET /tasks.\n2. Hiển thị từng cột và trạng thái rỗng.\n3. Chạy npm test, đính kèm PR và ảnh kiểm thử.', priority: 'high', storyPoints: 3, dueDate: '2026-11-05T00:00:00.000Z', suggestedRole: 'frontend', assigneeId: tfeId, acceptanceCriteria: ['Board renders every column'] },
          { key: 'api', title: 'Task API', description: 'Serve tasks to the board', priority: 'high', storyPoints: 5, dueDate: '2026-11-06T00:00:00.000Z', suggestedRole: 'backend', assigneeId: tbeId, acceptanceCriteria: ['API returns the assigned tasks'] },
        ],
      }],
    });
    testProvider.script([{ respond: planResponse() }, { respond: planResponse() }]);
    const activated = await request(apiBase()).patch(`/api/v1/sessions/${sessionId}`).set('Authorization', `Bearer ${instructorA}`).send({ status: 'active' });
    expect(activated.status).toBe(200);
    expect(activated.body.status).toBe('active');
    let autoPlans: Array<{ id:string;status: string; errorJson: string | null;generationPhase:string;generationAttempts:number;generationAiRunId:string|null }> = [];
    for (let attempt = 0; attempt < 100; attempt++) {
      autoPlans = await dataSource.query('SELECT id,status,errorJson,generationPhase,generationAttempts,generationAiRunId FROM ai_generation_batches WHERE sessionId=@0 ORDER BY createdAt DESC', [sessionId]);
      if (autoPlans.length > 0 && autoPlans[0].status !== 'generating') break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    expect(autoPlans[0]?.status).toBe('ready');
    expect(autoPlans[0]).toMatchObject({generationPhase:'ready',generationAttempts:1,generationAiRunId:expect.any(String)});
    const [attempt]=await dataSource.query('SELECT status,aiRunId FROM planning_job_attempts WHERE planId=@0',[autoPlans[0].id]);
    expect(attempt).toEqual({status:'ready',aiRunId:autoPlans[0].generationAiRunId});
    const [agents]=await dataSource.query("SELECT COUNT(*) n FROM agent_runs WHERE TRY_CONVERT(uniqueidentifier,JSON_VALUE(inputJson,'$.businessJobId'))=@0",[autoPlans[0].id]);expect(agents.n).toBe(1);
    const links=await dataSource.query('SELECT aiRunId FROM planning_job_ai_runs WHERE planId=@0',[autoPlans[0].id]);expect(links.length).toBeGreaterThanOrEqual(2);
    expect(links.map((row:{aiRunId:string})=>row.aiRunId)).toContain(autoPlans[0].generationAiRunId);

    const drafted = await request(apiBase()).post('/api/v1/ai-generations/sprint-plan/draft').set('Authorization', `Bearer ${instructorA}`).send({
      projectId, sessionId, sprintCount: 1,
    });
    expect(drafted.status).toBe(201);
    expect(drafted.body.templateVersion).toBe(1);
    const draft = drafted.body.draft as Record<string, unknown>;

    const missingVersion = await request(apiBase()).post('/api/v1/ai-generations/sprint-plan/confirm').set('Authorization', `Bearer ${instructorA}`).send({
      projectId, sessionId, draft, requestId: randomUUID(),
    });
    expect(missingVersion.status).toBe(409);
    expect(missingVersion.body.code).toBe('PLAN_REQUIRED');

    const staleVersion = await request(apiBase()).post('/api/v1/ai-generations/sprint-plan/confirm').set('Authorization', `Bearer ${instructorA}`).send({
      projectId, sessionId, draft, requestId: randomUUID(), templateVersion: 2,
    });
    expect(staleVersion.status).toBe(409);
    expect(staleVersion.body.code).toBe('PLAN_STALE');

    const published = await request(apiBase()).post('/api/v1/ai-generations/sprint-plan/confirm').set('Authorization', `Bearer ${instructorA}`).send({
      projectId, sessionId, draft, requestId: randomUUID(), templateVersion: 1,
    });
    expect(published.status).toBe(201);
    expect(published.body.sprintCount).toBe(1);
    expect(published.body.taskCount).toBe(2);

    const specs = await dataSource.query('SELECT taskId, specJson FROM task_specs WHERE taskId IN (@0, @1)', published.body.taskIds);
    const uiSpec = specs.map((row: { taskId: string; specJson: string }) => ({ taskId: row.taskId.toLowerCase(), spec: JSON.parse(row.specJson) as Record<string, unknown> }))
      .find((row: { spec: Record<string, unknown> }) => row.spec.planKey === 'ui');
    expect(uiSpec?.spec).toMatchObject({ documentation: planResponse().sprints[0].tasks[0].documentation, rubricVersion: 'task-review-v1', planKey: 'ui' });
    const apiSpec = specs.map((row: { specJson: string }) => JSON.parse(row.specJson) as Record<string, unknown>)
      .find((spec: Record<string, unknown>) => spec.planKey === 'api');
    // Existing plans without a task-specific guide keep the pinned template's
    // documentation; publishing another task must not replace that fallback.
    expect(apiSpec).toMatchObject({ documentation: 'Template documentation shown on every published task spec.' });

    const internToken = await login(`e2e-gen-tfe-${RUN}@vintern.test`);
    const internBoard = await request(apiBase()).get(`/api/v1/intern/me/sprints/${published.body.sprintIds[0]}/board?page=1&pageSize=50`).set('Authorization', `Bearer ${internToken}`);
    expect(internBoard.status).toBe(200);
    const internTasks = (internBoard.body.columns as Array<{ tasks: Array<{ title: string; assigneeId: string | null }> }>)
      .flatMap((column) => column.tasks);
    expect(internTasks).toHaveLength(1);
    expect(internTasks[0]).toMatchObject({ title: 'Task board UI' });
  }, 60_000);
});
