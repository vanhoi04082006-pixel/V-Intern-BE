import { CodeReviewService } from './code-review.service';

it('does not acknowledge a new execution when a durable terminal review needs an explicit retry command',async()=>{
 const submission={id:'submission',internId:'student',taskId:'task',status:'submitted',headSha:'a'.repeat(40),repositoryId:'repository'};
 const query=jest.fn(async(sql:string)=>sql.includes('FROM task_submissions')?[submission]:sql.includes('FROM submission_code_reviews')?[{id:'review',jobPhase:'failed',status:'failed'}]:[]);
 const deps=[{query},{getOneDetailed:async()=>({id:'task'})},{},{},{},{}] as unknown as ConstructorParameters<typeof CodeReviewService>;
 const service=new CodeReviewService(...deps),dispatch=jest.fn();service.registerDurableDispatcher(dispatch);
 await expect(service.run('submission',{userId:'student',email:''})).rejects.toMatchObject({status:409});expect(dispatch).not.toHaveBeenCalled();
});

it('does not replay a legacy running review merely because its creation timestamp is old',async()=>{
 const submission={id:'submission',internId:'student',taskId:'task',status:'submitted',headSha:'a'.repeat(40),repositoryId:'repository'};
 const review={id:'legacy',status:'running',headSha:submission.headSha,createdAt:new Date('2020-01-01'),jobPhase:null};
 const query=jest.fn(async(sql:string)=>sql.includes('FROM task_submissions')?[submission]:/SELECT.*FROM submission_code_reviews/is.test(sql)?[review]:[]);
 const em={query};const generateStructuredWithRun=jest.fn(),collect=jest.fn();
 const deps=[{query,transaction:async(work:(manager:typeof em)=>Promise<unknown>)=>work(em)},{getOneDetailed:async()=>({id:'task'})},{},{collect},{},{generateStructuredWithRun}] as unknown as ConstructorParameters<typeof CodeReviewService>;
 await new CodeReviewService(...deps).run('submission',{userId:'student',email:''});
 expect(query.mock.calls.some(([sql])=>/INSERT INTO submission_code_reviews|UPDATE submission_code_reviews/.test(sql))).toBe(false);
 expect(collect).not.toHaveBeenCalled();expect(generateStructuredWithRun).not.toHaveBeenCalled();
});

it('checks current task visibility before exposing code-review history counts or rows', async () => {
  const query = jest.fn().mockResolvedValue([{ id: 'submission', taskId: 'task', internId: 'student' }]);
  const deps = [{ query }, { getOneDetailed: async () => { throw Error('FORBIDDEN_SCOPE'); } }, {}, {}, {}, {}] as unknown as ConstructorParameters<typeof CodeReviewService>;
  await expect(new CodeReviewService(...deps).history('submission', { userId: 'outsider', email: '' }, {})).rejects.toThrow('FORBIDDEN_SCOPE');
  expect(query).toHaveBeenCalledTimes(1);
  expect(query.mock.calls[0][0]).not.toContain('submission_code_reviews');
});

it('returns public review fields without exposing private worker leases or future internal columns', async () => {
  const stored = { id: 'review', submissionId: 'submission', headSha: 'a'.repeat(40), status: 'running',
    resultJson: null, evidenceJson: null, inputHash: null, aiRunId: null, errorCode: null,
    createdAt: new Date(), completedAt: null, rubricVersion: 'task-review-v1', promptVersion: 'code-review-v5',
    model: null, provider: null, leaseId: 'PRIVATE_LEASE_CANARY', internalFuturePayload: 'PRIVATE_FUTURE_CANARY' };
  const query = jest.fn(async (sql: string) => sql.includes('FROM task_submissions')
    ? [{ id: 'submission', taskId: 'task', internId: 'student' }] : [stored]);
  const deps = [{ query }, { getOneDetailed: async () => ({ id: 'task' }) }, {}, {}, {}, {}] as unknown as ConstructorParameters<typeof CodeReviewService>;
  const rows = await new CodeReviewService(...deps).list('submission', { userId: 'student', email: '' });
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ id: 'review', status: 'running', result: null, evidence: null });
  expect(JSON.stringify(rows)).not.toContain('PRIVATE_');
  expect(rows[0]).not.toHaveProperty('leaseId');
});

it('runs the automatically requested Agent as the managing mentor, preserving the student as submission subject', async () => {
  const submission = { id: 'submission', internId: 'student', taskId: 'task', status: 'submitted', headSha: 'a'.repeat(40), baseSha: 'b'.repeat(40), repositoryId: 'repository', summary: 'Student coursework' };
  const task = { id: 'task', projectId: 'project', sprintId: 'sprint', code: 'TASK-1', title: 'Task', status: 'review', assigneeId: 'student', version: 1 };
  let review: { id: string; leaseId: string; status: string } | null = null;
  const query = jest.fn(async (sql: string, values: unknown[] = []) => {
    if (sql.includes('INSERT INTO submission_code_reviews')) {
      review = { id: String(values[0]), leaseId: String(values[3]), status: 'running' };
      return [];
    }
    if (sql.includes('TOP(10)')) return [];
    if (/SELECT.*FROM submission_code_reviews/is.test(sql)) return review ? [review] : [];
    if (sql.includes('SELECT * FROM task_submissions')) return [submission];
    if (sql.includes('FROM projects')) return [{ mentorId: 'mentor' }];
    if (sql.includes('FROM users')) return [{ status: 'active' }];
    if (sql.includes('SELECT sessionId FROM sprints')) return [{ sessionId: 'session' }];
    if (sql.includes('COUNT(1)')) return [{ n: 1 }];
    if (sql.includes('SELECT r.ownerLogin')) return [{ ownerLogin: 'owner', repoName: 'coursework' }];
    if (sql.startsWith('UPDATE submission_code_reviews SET inputHash=')) return review&&review.leaseId===values[3]?[{id:review.id}]:[];
    if (sql.includes("status='submitted' AND headSha")) return [{ id: submission.id }];
    return [];
  });
  const em = { query, getRepository: () => ({ findOne: async () => ({ ...task }), find: async () => [] }), insert: async () => undefined };
  const db = { query, transaction: async (work: (manager: typeof em) => Promise<unknown>) => work(em) };
  const ai = { generateStructuredWithRun: jest.fn().mockResolvedValue({ data: { rubric: {}, summary: 'Verified review feedback.', findings: [], limitations: [], score: 90 }, run: { id: 'ai-run' } }) };
  const deps = [db, { getOneDetailed: async () => task }, { accessSnapshot: async (id: string) => ({ roles: new Set([id === 'mentor' ? 'instructor' : 'intern']), permissions: new Set(id === 'mentor' ? ['tasks.manage'] : []) }), hasRole: async () => false }, { collect: async () => ({ complete: true, files: [] }), evidenceSummary: () => ({}), assertFresh: async () => undefined }, { grade: async () => ({ status: 'completed', passed: 1, failed: 0 }) }, ai] as unknown as ConstructorParameters<typeof CodeReviewService>;
  await new CodeReviewService(...deps).run(submission.id, { userId: 'student', email: '' });
  expect(ai.generateStructuredWithRun).toHaveBeenCalledWith(expect.objectContaining({ actorId: 'mentor', userId: 'student', resourceId: submission.id }));
  expect(ai.generateStructuredWithRun).toHaveBeenCalledWith(expect.objectContaining({ businessJobId: expect.any(String), onRunPersisted: expect.any(Function) }));
  expect(ai.generateStructuredWithRun).toHaveBeenCalledWith(expect.objectContaining({ request: expect.objectContaining({ input: expect.objectContaining({ snapshot: expect.objectContaining({ headSha: submission.headSha }) }) }) }));
  expect(query).toHaveBeenCalledWith(expect.stringContaining('INSERT INTO submission_code_reviews(id,submissionId,headSha,status,leaseId,promptVersion)'), expect.arrayContaining(['code-review-v5']));
  expect(ai.generateStructuredWithRun).toHaveBeenCalledWith(expect.objectContaining({ request: expect.objectContaining({
    systemPrompt: expect.stringContaining('Expected starter TODOs are not defects'),
    input: expect.objectContaining({ evidenceProvenance: expect.objectContaining({
      unavailableFiles: expect.stringContaining('not proof that a file is absent'),
      studentLogs: expect.stringContaining('not signed execution evidence'),
    }) }),
  }) }));
  expect(ai.generateStructuredWithRun).toHaveBeenCalledWith(expect.objectContaining({ request: expect.objectContaining({ outputSchema: expect.objectContaining({ type: 'object', additionalProperties: false, required: ['rubric', 'summary', 'findings', 'limitations'] }) }) }));
});
