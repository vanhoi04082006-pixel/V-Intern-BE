import { CodeReviewService } from './code-review.service';
import type { CodeReviewResult } from './code-review-policy';

it('notifies an AI rejection with an explicit outcome type and actionable sections', async () => {
  const f = fixture({ score: 35 }); await f.run();
  expect(f.state.notifications).toEqual(expect.arrayContaining([expect.objectContaining({
    type: 'task.ai_review.needs_changes', title: expect.stringContaining('chưa đạt'),
    body: expect.stringMatching(/Điểm sơ bộ:[\s\S]*Nhận xét:[\s\S]*Bước tiếp theo:/),
  })]));
});

it('does not write old evidence after a review lease is replaced during protected grading',async()=>{
 const f=fixture({beforeEvidence:state=>{state.review!.leaseId='new-worker-lease';}});await f.run();
 expect(f.state.review?.evidenceJson).toBeNull();expect(f.providerReached()).toBe(false);
 expect(f.state.submission.status).toBe('submitted');expect(f.state.notifications).toHaveLength(0);
});
it('rechecks current task context at provider dispatch after the AI admission wait',async()=>{
 const f=fixture({beforeAiDispatch:state=>{state.task.version++;}});await f.run();
 expect(f.providerReached()).toBe(false);expect(f.state.submission.status).toBe('submitted');
 expect(f.state.notifications).toHaveLength(0);
});

function fixture(options: { score?: number; testStatus?: string; failedTests?: number; providerFails?: boolean; persistBeforeProvider?: boolean; rejectCorrelation?: boolean; beforeEvidence?: (state:ReviewState)=>void; beforeAiDispatch?: (state:ReviewState)=>void; beforeFinalize?: (state: ReviewState) => void } = {}) {
  const state: ReviewState = {
    reviewerActive: true,
    mentorId: 'mentor',
    submission: { id: 'submission', internId: 'student', taskId: 'task', status: 'submitted', headSha: 'a'.repeat(40), baseSha: 'b'.repeat(40), repositoryId: 'repository', summary: 'My implementation' },
    task: { id: 'task', assigneeId: 'student', projectId: 'project', sprintId: 'sprint', code: 'TASK-1', title: 'Storage', status: 'review', version: 3 },
    review: null,
    notifications: [],
  };
  const score = options.score ?? 90;
  const result: CodeReviewResult = {
    rubric: { functional: score, quality: score, testing: score, errors: score, security: score, dod: score },
    score, summary: 'Storage accepts invalid input; add validation and tests before submitting again.', findings: [], limitations: [],
  };
  function assignedValue(sql: string, params: unknown[], field: string): unknown {
    const set = sql.split(/\bSET\b/i)[1]?.split(/\bWHERE\b/i)[0] ?? '';
    const assignment = set.match(new RegExp(`\\b${field}\\s*=\\s*(?:@(\\d+)|'([^']*)')`, 'i'));
    return assignment ? (assignment[1] ? params[Number(assignment[1])] : assignment[2]) : undefined;
  }
  const query = jest.fn(async (sql: string, params: unknown[] = []) => {
    if (sql.includes('SELECT @valid=1 FROM tasks')) return [{ changed: options.rejectCorrelation ? 0 : 1 }];
    if (/INSERT INTO submission_code_reviews/i.test(sql)) {
      state.review = { id: String(params[0]), leaseId: String(params[3]), headSha: state.submission.headSha, status: 'running', resultJson: null, evidenceJson: null, createdAt: new Date() };
      return [];
    }
    if (/UPDATE submission_code_reviews/i.test(sql)) {
      const lease = sql.match(/leaseId\s*=\s*@(\d+)/i);
      if (lease && state.review?.leaseId !== params[Number(lease[1])]) return [];
      if (state.review) for (const field of ['status', 'resultJson', 'evidenceJson', 'errorCode']) {
        const value = assignedValue(sql, params, field);
        if (value !== undefined) state.review[field] = value;
      }
      return state.review ? [{ id: state.review.id }] : [];
    }
    if (/UPDATE task_submissions/i.test(sql)) {
      const status = assignedValue(sql, params, 'status');
      if (status !== undefined) state.submission.status = String(status);
      return [{ id: state.submission.id }];
    }
    if (/UPDATE tasks\b/i.test(sql)) {
      const status = assignedValue(sql, params, 'status');
      if (status !== undefined) state.task.status = String(status);
      if (/version\s*=\s*version\s*\+\s*1/i.test(sql)) state.task.version++;
      return [{ id: state.task.id }];
    }
    if (/FROM task_submissions/i.test(sql)) {
      if (/status\s*=\s*'submitted'/i.test(sql) && state.submission.status !== 'submitted') return [];
      if (/headSha\s*=\s*@1/i.test(sql) && state.submission.headSha !== params[1]) return [];
      return [{ ...state.submission }];
    }
    if (/FROM submission_code_reviews/i.test(sql)) {
      const lease = sql.match(/leaseId\s*=\s*@(\d+)/i);
      if (lease && state.review?.leaseId !== params[Number(lease[1])]) return [];
      if (/status\s*=\s*'running'/i.test(sql) && state.review?.status !== 'running') return [];
      return state.review ? [{ ...state.review }] : [];
    }
    if (/FROM task_specs/i.test(sql)) return [{ specJson: '{"requirements":"Validate and persist notes"}', templateCode: 'NOTES' }];
    if (/SELECT r.ownerLogin/i.test(sql)) return [{ ownerLogin: 'owner', repoName: 'coursework' }];
    if (/WITH staff AS/i.test(sql)) return [{ id: 'mentor', basePath: '/instructor' }];
    if (/FROM projects/i.test(sql)) return [{ mentorId: state.mentorId }];
    if (/FROM users/i.test(sql)) return [{ status: state.reviewerActive ? 'active' : 'locked' }];
    if (/SELECT sessionId FROM sprints/i.test(sql)) return [{ sessionId: 'session' }];
    if (/COUNT\(1\)/i.test(sql)) return [{ n: 1 }];
    if (/FROM tasks\b/i.test(sql)) return [{ ...state.task }];
    return [];
  });
  const em = {
    query,
    getRepository: (entity: { name: string }) => ({ find: async () => [], findOne: async () => entity.name === 'Task' ? { ...state.task } : null }),
    insert: async (entity: { name: string }, values: Record<string, unknown> | Array<Record<string, unknown>>) => {
      if (entity.name === 'Notification') state.notifications.push(...(Array.isArray(values) ? values : [values]));
    },
    create: (_entity: unknown, value: object) => value,
    save: async (entity: { name: string }, value: object) => {
      if (entity.name === 'Task') Object.assign(state.task, value);
      return value;
    },
  };
  const db = { query, transaction: async (work: (manager: typeof em) => Promise<unknown>) => {
    const before = structuredClone(state);
    try { return await work(em); } catch (error) { Object.assign(state, before); throw error; }
  } };
  let providerReached = false;
  const ai = { generateStructuredWithRun: async (invocation: { onRunPersisted?: (id: string) => Promise<void>;beforeDispatch?:()=>Promise<void> }) => {
    if (options.persistBeforeProvider) await invocation.onRunPersisted?.('ai-run');
    options.beforeAiDispatch?.(state);await invocation.beforeDispatch?.();
    providerReached = true;
    if (options.providerFails) throw new Error('Provider unavailable');
    return { data: result, run: { id: 'ai-run' } };
  } };
  const deps = [db, { getOneDetailed: async () => ({ ...state.task }) }, {
    accessSnapshot: async (id: string) => {
      const staff = id === 'mentor' || id === state.mentorId;
      return { roles: new Set(staff ? ['instructor'] : ['intern']), permissions: new Set(staff ? ['tasks.manage'] : []) };
    }, hasRole: async () => false,
  }, {
    collect: async () => ({ complete: true, files: [] }), evidenceSummary: () => ({}), assertFresh: async () => options.beforeFinalize?.(state),
  }, { grade: async () => {options.beforeEvidence?.(state);return { status: options.testStatus ?? 'completed', passed: options.failedTests ? 0 : 1, failed: options.failedTests ?? 0 };} }, ai] as unknown as ConstructorParameters<typeof CodeReviewService>;
  return { state, result, query, providerReached: () => providerReached, run: () => new CodeReviewService(...deps).run(state.submission.id, { userId: 'student', email: '' }) };
}

interface ReviewState {
  reviewerActive: boolean;
  mentorId: string;
  submission: { id: string; internId: string; taskId: string; status: string; headSha: string; baseSha: string; repositoryId: string; summary: string };
  task: { id: string; assigneeId: string; projectId: string; sprintId: string; code: string; title: string; status: string; version: number };
  review: null | { id: string; leaseId: string; status: string; createdAt: Date; [key: string]: unknown };
  notifications: Array<Record<string, unknown>>;
}

it.each([{ score: 35 }, { failedTests: 1 }])('automatically returns a genuinely rejected submission for another attempt (%j)', async (options) => {
  const f = fixture(options);
  await f.run();
  expect(f.state.review?.status).toBe('needs_changes');
  expect(f.state.submission.status).toBe('ai_rework');
  expect(f.state.task.status).toBe('doing');
  expect(f.state.notifications).toContainEqual(expect.objectContaining({ userId: 'student', type: 'task.ai_review.needs_changes', body: expect.stringContaining(f.result.summary) }));
});

it('keeps a passing submission pending for the instructor rather than completing it', async () => {
  const f = fixture();
  await f.run();
  expect(f.state.review?.status).toBe('awaiting_instructor');
  expect(f.state.submission.status).toBe('submitted');
  expect(f.state.task.status).toBe('review');
});

it('does not return a submission merely because trusted execution is unavailable', async () => {
  const f = fixture({ testStatus: 'not_configured' });
  await f.run();
  expect(f.state.review?.status).toBe('inconclusive');
  expect(f.state.submission.status).toBe('submitted');
  expect(f.state.task.status).toBe('review');
});

it('keeps the submission pending after a technical provider failure', async () => {
  const f = fixture({ providerFails: true });
  await f.run();
  expect(f.state.review?.status).toBe('failed');
  expect(f.state.submission.status).toBe('submitted');
  expect(f.state.task.status).toBe('review');
  expect(f.state.notifications).toHaveLength(0);
});

it('does not reopen a submission withdrawn while AI was running', async () => {
  const f = fixture({ score: 35, beforeFinalize: state => { state.submission.status = 'withdrawn'; state.task.status = 'doing'; } });
  await f.run();
  expect(f.state.submission.status).toBe('withdrawn');
  expect(f.state.task.status).toBe('doing');
  expect(f.state.notifications).toHaveLength(0);
});

it('does not return a task now assigned to another student', async () => {
  const f = fixture({ score: 35, beforeFinalize: state => { state.task.assigneeId = 'other-student'; state.task.version++; } });
  await f.run();
  expect(f.state.submission.status).toBe('submitted');
  expect(f.state.task.status).toBe('review');
  expect(f.state.task.assigneeId).toBe('other-student');
  expect(f.state.notifications).toHaveLength(0);
});

it('does not overwrite a task edited while AI was running', async () => {
  const f = fixture({ score: 35, beforeFinalize: state => { state.task.version++; } });
  await f.run();
  expect(f.state.submission.status).toBe('submitted');
  expect(f.state.task.status).toBe('review');
  expect(f.state.notifications).toHaveLength(0);
});

it('does not finalize or notify from a superseded review lease', async () => {
  const f = fixture({ score: 35, beforeFinalize: state => { if (state.review) state.review.leaseId = 'replacement-lease'; } });
  await f.run();
  expect(f.state.submission.status).toBe('submitted');
  expect(f.state.task.status).toBe('review');
  expect(f.state.review?.status).toBe('running');
  expect(f.state.notifications).toHaveLength(0);
});
it('rejects a result when the managing reviewer was locked while AI was running', async () => {
  const f = fixture({ score: 35, beforeFinalize: state => { state.reviewerActive = false; } });
  await f.run();
  expect(f.state.review?.status).toBe('failed');
  expect(f.state.review?.errorCode).toBe('AI_REVIEWER_UNAVAILABLE');
  expect(f.state.submission.status).toBe('submitted');
  expect(f.state.task.status).toBe('review');
  expect(f.state.notifications).toHaveLength(0);
});
it('does not apply an old reviewer result after the project managing mentor changes', async () => {
  const f = fixture({ score: 35, beforeFinalize: state => { state.mentorId = 'replacement-mentor'; } });
  await f.run();
  expect(f.state.review?.status).toBe('failed');
  expect(f.state.review?.errorCode).toBe('AI_REVIEWER_UNAVAILABLE');
  expect(f.state.submission.status).toBe('submitted');
  expect(f.state.task.status).toBe('review');
  expect(f.state.notifications).toHaveLength(0);
});
it('awaits the durable AI correlation hook before provider work and keeps the submission pending if linking fails', async () => {
  const f = fixture({ score: 35, persistBeforeProvider: true, rejectCorrelation: true });
  await f.run();
  expect(f.providerReached()).toBe(false);
  expect(f.state.review?.status).toBe('failed');
  expect(f.state.submission.status).toBe('submitted');expect(f.state.task.status).toBe('review');
  expect(f.state.notifications).toHaveLength(0);
  expect(f.query).toHaveBeenCalledWith(expect.stringContaining('JSON_VALUE'), expect.arrayContaining(['ai-run']));
});
