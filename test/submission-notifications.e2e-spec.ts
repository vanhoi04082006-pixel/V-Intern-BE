import { randomInt, randomUUID } from 'crypto';
import { DataSource } from 'typeorm';
import source from '../src/database/data-source';
import { ensureRbac } from '../src/bootstrap/ensure-rbac';
import { User } from '../src/users/entities/user.entity';
import { Role } from '../src/rbac/entities/role.entity';
import { UserRole } from '../src/rbac/entities/user-role.entity';
import { GroupMember } from '../src/groups/entities/group-member.entity';
import { GroupRole } from '../src/groups/entities/group-role.entity';
import { RolePermission } from '../src/rbac/entities/role-permission.entity';
import { Permission } from '../src/rbac/entities/permission.entity';
import { Project } from '../src/projects/entities/project.entity';
import { InternshipSession } from '../src/sessions/entities/internship-session.entity';
import { Sprint } from '../src/sprints/entities/sprint.entity';
import { Task } from '../src/tasks/entities/task.entity';
import { Assignment } from '../src/assignments/entities/assignment.entity';
import { TasksService } from '../src/tasks/tasks.service';
import { PermissionsService } from '../src/rbac/permissions.service';
import { GithubEvidenceService } from '../src/github/github-evidence.service';
import { GradingRunnerService } from '../src/code-review/grading-runner.service';
import { AiService } from '../src/ai/ai.service';
import { AiRun } from '../src/ai/entities/ai-run.entity';
import { AiProviderUnavailableError } from '../src/ai/ai-errors';
import { AgentStateStore } from '../src/agents/runtime/agent-state.store';
import { linkCodeReviewAiRun } from '../src/code-review/code-review-correlation';
import { CodeReviewService } from '../src/code-review/code-review.service';
import {CodeReviewWorker} from '../src/code-review/code-review.worker';
import {CodeReviewOperations} from '../src/code-review/code-review-operations.service';
import {DomainWorkers} from '../src/operations/domain-workers.service';
import {ConfigService} from '@nestjs/config';
import {claimReviewJob} from '../src/code-review/code-review-job-state';
import { SubmissionsService } from '../src/submissions/submissions.service';
import { ParticipationLedger } from '../src/participation/participation-ledger.service';
import { notifySubmissionReviewer } from '../src/submissions/submission-notifications';
import { ReturnAiRejectedSubmissions1793232400000 } from '../src/database/migrations/1793232400000-ReturnAiRejectedSubmissions';

// Actual SQL/services/transactions; only external GitHub, runner and AI calls are fixtures.
let db: DataSource, owner: User, student: User, foreign: User, project: Project, sprint: Sprint, task: Task;
let review: CodeReviewService, submissions: SubmissionsService,operations:CodeReviewOperations;
let worker:CodeReviewWorker,administrator:User;
let permissions:PermissionsService;
const sha = 'a'.repeat(40), principal = () => ({ userId: student.id, email: student.email });
const fixtureRepositoryId = randomInt(1000000000, 9000000000);
const runner = { grade: jest.fn() }, ai = { isConfigured:true,generateStructuredWithRun: jest.fn() };
const github = { isWorkflowTask: async () => true, snapshot: async () => ({ headSha: sha, baseSha: 'b'.repeat(40), repositoryId: fixtureRepositoryId, sourceKind: 'pull', sourceRef: '1', pullNumber: 1 }),
  collect: async () => ({ files: [{ path: 'index.js', content: 'valid fixture', lineCount: 1 }], complete: true }), evidenceSummary: () => ({ complete: true }), assertFresh: async () => undefined };
const rubric = { functional: 90, quality: 90, testing: 90, errors: 90, security: 90, dod: 90 };
beforeAll(async () => {
  const database = process.env.E2E_DB_NAME ?? '';
  if (!/^VIntern_E2E_[A-Za-z0-9_]+$/.test(database) || source.options.type !== 'mssql') throw Error('Disposable SQL database required.');
  db = new DataSource({ ...source.options, database }); await db.initialize(); await db.runMigrations({ transaction: 'all' }); await ensureRbac(db);
  async function user(roleCode: string) {
    const suffix = randomUUID(), role = await db.getRepository(Role).findOneByOrFail({ code: roleCode });
    const u = await db.getRepository(User).save({ email: `notify.${suffix}@vintern.test`, username: `notify.${suffix}`, displayName: 'Notification fixture', passwordHash: 'not-a-login-fixture', status: 'active' });
    await db.getRepository(UserRole).insert({ userId: u.id, roleId: role.id }); return u;
  }
  owner = await user('instructor'); student = await user('intern'); foreign = await user('instructor');
  const session = await db.getRepository(InternshipSession).save({ code: `NT-${randomUUID()}`, name: 'Notification scope', leadInstructorId: owner.id, status: 'active', startDate: new Date(), endDate: new Date(Date.now() + 86400000) });
  project = await db.getRepository(Project).save({ code: `NT-${randomUUID()}`, name: 'Notification project', mentorId: owner.id, status: 'active', description: 'Notification SQL fixture' });
  sprint = await db.getRepository(Sprint).save({ code: `NT-${randomUUID()}`, name: 'Notification sprint', projectId: project.id, sessionId: session.id, status: 'active', startDate: new Date(), endDate: new Date(Date.now() + 86400000) });
  await db.getRepository(Assignment).save({ internId: student.id, projectId: project.id, sessionId: session.id, status: 'active', assignedById: owner.id, assignedAt: new Date() });
  const template = randomUUID();
  await db.query("INSERT INTO project_templates(id,code,name,definitionJson,createdById) VALUES(@0,@1,'Notification fixture','{}',@2)", [template, `NT-${randomUUID()}`, owner.id]);
  await db.query("INSERT INTO template_runs(templateId,projectId,sessionId,templateVersion,snapshotJson) VALUES(@0,@1,@2,1,'{}')", [template, project.id, session.id]);
  await db.query("INSERT INTO session_repositories(sessionId,ownerUserId,githubOwnerId,ownerLogin,repoName,repoId,status,leaseId) VALUES(@0,@1,12345,'fixture','fixture',@2,'ready',@3)", [session.id, owner.id, fixtureRepositoryId, randomUUID()]);
  const tasks = { getOneDetailed: async (id: string) => db.getRepository(Task).findOneByOrFail({ id }) } as unknown as TasksService;
  permissions = new PermissionsService(db.getRepository(UserRole), db.getRepository(GroupMember), db.getRepository(GroupRole), db.getRepository(Role), db.getRepository(RolePermission), db.getRepository(Permission));
  submissions = new SubmissionsService(db, tasks, permissions, github as unknown as GithubEvidenceService, new ParticipationLedger(db));
  review = new CodeReviewService(db, tasks, permissions, github as unknown as GithubEvidenceService, runner as unknown as GradingRunnerService, ai as unknown as AiService);
  const config=new ConfigService({NODE_ENV:'test',AI_PROVIDER:'mock'});
  worker=new CodeReviewWorker(db,review,config,new DomainWorkers(db,config));
  operations=new CodeReviewOperations(db,permissions,review);administrator=await user('admin');
}, 120000);
beforeEach(async () => {
  await db.getRepository(Project).update(project.id, { mentorId: owner.id }); await db.getRepository(User).update(owner.id, { status: 'active' });
  await db.query('DELETE FROM notification_preferences WHERE userId IN (@0,@1)', [owner.id, student.id]);
  task = await db.getRepository(Task).save({ code: `NT-${randomUUID()}`, title: 'Notification task', projectId: project.id, sprintId: sprint.id, assigneeId: student.id, status: 'doing', priority: 'medium', progress: 50 });
  await db.query("INSERT INTO task_specs(taskId,specJson) VALUES(@0,'{}')", [task.id]);
  runner.grade.mockReset().mockResolvedValue({ status: 'completed', passed: 2, failed: 0 });
  ai.generateStructuredWithRun.mockReset().mockImplementation(async(invocation:import('../src/ai/ai-invocation').AiInvocation<unknown>)=>{
   const run=await db.getRepository(AiRun).save({feature:'code_review',provider:'mock',model:'strict-fixture',status:'running',userId:student.id,
    resourceType:'task_submission',resourceId:invocation.resourceId,promptVersion:'code-review-v5',startedAt:new Date()});
   await invocation.onRunPersisted?.(run.id);await invocation.beforeDispatch?.();
   await db.getRepository(AiRun).update(run.id,{status:'succeeded',completedAt:new Date()});
   return {data:{rubric,score:90,summary:'Kết quả kiểm tra có bằng chứng cụ thể.',findings:[],limitations:[]},run:{id:run.id}};
  });
});
afterAll(async () => { await worker?.onModuleDestroy();if (db?.isInitialized) await db.destroy(); });
async function submit() { return submissions.submit(task.id, { prUrl: 'https://github.com/fixture/fixture/pull/1', summary: 'Implemented the assigned task with tests.', version: task.version }, { actorId: student.id }); }
async function notices(type: string) { return db.query("SELECT userId,linkUrl FROM notifications WHERE (type=@0 OR type LIKE @0+'.%') AND linkUrl LIKE @1", [type, `%/${task.id}`]) as Promise<Array<{ userId: string; linkUrl: string }>>; }
describe('submission and review notification delivery', () => {
  it('blocks direct manual confirmation after a cancelled AI job without writing an official grade or audit', async () => {
    const submission = await submit();
    const [job] = await db.query('SELECT id,controlVersion FROM submission_code_reviews WHERE submissionId=@0', [submission.id]);
    await operations.command(administrator.id, job.id, { requestId: randomUUID(), action: 'cancel', version: job.controlVersion, reason: 'Isolated fixture: cancel before testing the manual gate.' });
    const current = await db.getRepository(Task).findOneByOrFail({ id: task.id });
    const input = { rubric, feedback: 'Thử bỏ qua điều kiện AI bằng lý do thủ công.', taskVersion: current.version, overrideReason: 'Không có quyền bỏ qua điều kiện AI dù có lý do dài.' };
    await expect(submissions.review(submission.id, input, { actorId: owner.id })).rejects.toMatchObject({ status: 409, response: { code: 'AI_REVIEW_REQUIRED' } });
    expect((await db.query('SELECT status,score,reviewerId FROM task_submissions WHERE id=@0', [submission.id]))[0]).toEqual({ status: 'submitted', score: null, reviewerId: null });
    expect((await db.query("SELECT COUNT(*) n FROM audit_logs WHERE action='submission.review' AND targetId=@0", [submission.id]))[0].n).toBe(0);
    expect(await notices('task.reviewed')).toHaveLength(0);
  });
  it('persists a rejection event with readable feedback and no official rejection grade', async () => {
    runner.grade.mockResolvedValue({ status: 'completed', passed: 1, failed: 1 });
    const submission = await submit(); await review.run(submission.id, principal());
    const [notice] = await db.query("SELECT type,title,body FROM notifications WHERE userId=@0 AND linkUrl=@1", [student.id, `/intern/work/${task.id}`]);
    expect(notice).toMatchObject({ type: 'task.ai_review.needs_changes', title: expect.stringContaining('chưa đạt'), body: expect.stringMatching(/Điểm AI:[\s\S]*Nhận xét:[\s\S]*Bước tiếp theo:/) });
    expect((await db.query('SELECT status,score,reviewerId FROM task_submissions WHERE id=@0', [submission.id]))[0]).toEqual({ status: 'ai_rework', score: null, reviewerId: null });
  });
  it('rejects an Admin locked after the initial permission check before a command transaction mutates another requester job',async()=>{
    const submission=await submit(),[row]=await db.query('SELECT id,controlVersion FROM submission_code_reviews WHERE submissionId=@0',[submission.id]);
    const original=permissions.accessSnapshot.bind(permissions);
    const changed=jest.spyOn(permissions,'accessSnapshot').mockImplementationOnce(async id=>{
      const result=await original(id);await db.getRepository(User).update(administrator.id,{status:'locked'});return result;
    });
    try{
      await expect(operations.command(administrator.id,row.id,{requestId:randomUUID(),action:'cancel',version:row.controlVersion,reason:'Must not execute after the Admin is locked.'})).rejects.toMatchObject({status:403});
      expect((await db.query('SELECT status,controlVersion FROM submission_code_reviews WHERE id=@0',[row.id]))[0]).toEqual({status:'queued',controlVersion:row.controlVersion});
      expect((await db.query('SELECT COUNT(*) n FROM code_review_commands WHERE reviewId=@0',[row.id]))[0].n).toBe(0);
      expect((await db.query("SELECT COUNT(*) n FROM audit_logs WHERE targetId=@0 AND action='code_review.command'",[row.id]))[0].n).toBe(0);
    }finally{changed.mockRestore();await db.getRepository(User).update(administrator.id,{status:'active'});}
  });
  it('cancels a queued durable review once, audits the command atomically and blocks stale or conflicting command IDs',async()=>{
    const submission=await submit(),[row]=await db.query('SELECT id,controlVersion FROM submission_code_reviews WHERE submissionId=@0',[submission.id]);
    const command={requestId:randomUUID(),action:'cancel',version:row.controlVersion,reason:'Cancel the isolated pending review.'};
    await expect(operations.command(student.id,row.id,command)).rejects.toMatchObject({status:403});
    const results=await Promise.all([operations.command(administrator.id,row.id,command),operations.command(administrator.id,row.id,command)]);
    expect(results[0]).toEqual(results[1]);expect(results[0]).toMatchObject({status:'cancelled',officialGradeChanged:false});
    await expect(operations.command(administrator.id,row.id,{...command,reason:'Different intent using the same command UUID.'})).rejects.toMatchObject({status:409});
    await expect(operations.command(administrator.id,row.id,{...command,requestId:randomUUID()})).rejects.toMatchObject({status:409});
    await expect(review.run(submission.id,principal())).rejects.toMatchObject({status:409});expect(runner.grade).not.toHaveBeenCalled();expect(ai.generateStructuredWithRun).not.toHaveBeenCalled();
    expect((await db.query("SELECT COUNT(*) n FROM audit_logs WHERE action='code_review.command' AND targetId=@0",[row.id]))[0].n).toBe(1);
    expect((await db.query('SELECT status,score,reviewerId FROM task_submissions WHERE id=@0',[submission.id]))[0]).toEqual({status:'submitted',score:null,reviewerId:null});
  });
  it('preserves failed attempt evidence and AI correlation across an acknowledged idempotent retry',async()=>{
    const submission=await submit();ai.generateStructuredWithRun.mockRejectedValueOnce(new AiProviderUnavailableError());await review.run(submission.id,principal());
    const [row]=await db.query('SELECT id,controlVersion,status,jobAttempts,evidenceJson FROM submission_code_reviews WHERE submissionId=@0',[submission.id]);
    expect(row).toMatchObject({status:'failed',jobAttempts:1});expect(row.evidenceJson).not.toBeNull();
    const [attempt]=await db.query('SELECT evidenceJson,status FROM code_review_attempts WHERE reviewId=@0',[row.id]);expect(attempt).toEqual({evidenceJson:row.evidenceJson,status:'failed'});
    const command={requestId:randomUUID(),action:'retry',version:row.controlVersion,reason:'Reviewed technical failure; allow new execution.',acknowledgeNewExecution:true};
    await expect(operations.command(administrator.id,row.id,{...command,acknowledgeNewExecution:false})).rejects.toMatchObject({status:400});
    expect(await operations.command(administrator.id,row.id,command)).toMatchObject({status:'queued',officialGradeChanged:false});
    await operations.command(administrator.id,row.id,command);await review.run(submission.id,principal());
    expect((await db.query('SELECT status,jobAttempts FROM submission_code_reviews WHERE id=@0',[row.id]))[0]).toEqual({status:'awaiting_instructor',jobAttempts:2});
    expect((await db.query('SELECT status,evidenceJson FROM code_review_attempts WHERE reviewId=@0 ORDER BY attemptNumber',[row.id]))[0]).toEqual(attempt);
    expect((await db.query('SELECT COUNT(*) n FROM code_review_ai_runs WHERE reviewId=@0',[row.id]))[0].n).toBe(1);
    expect((await db.query("SELECT COUNT(*) n FROM audit_logs WHERE action='code_review.command' AND targetId=@0",[row.id]))[0].n).toBe(1);
  });
  it('pages all durable events and attempts without private lease or code payloads',async()=>{
    const submission=await submit(),[row]=await db.query('SELECT id FROM submission_code_reviews WHERE submissionId=@0',[submission.id]);
    for(let n=0;n<61;n++)await db.query("INSERT INTO code_review_events(reviewId,eventType) VALUES(@0,'fixture_observation')",[row.id]);
    await expect(operations.detail(student.id,row.id,{})).rejects.toMatchObject({status:403});
    const detail=await operations.detail(administrator.id,row.id,{page:'3'});expect(detail.history.total).toBe(62);expect(detail.history.items).toHaveLength(12);
    expect(detail.job).toMatchObject({phase:'queued',attempts:0,canCancel:true,canRetry:false});
    expect(JSON.stringify(detail)).not.toMatch(/leaseId|leaseToken|evidenceJson|resultJson|contextHash|inputHash/);
  });
  it('withdraws and fences an in-flight protected review before any AI dispatch or late evidence write',async()=>{
    const submission=await submit();let release!:()=>void,reached!:()=>void;
    const blocked=new Promise<void>(resolve=>{release=resolve;}),started=new Promise<void>(resolve=>{reached=resolve;});
    runner.grade.mockImplementationOnce(async()=>{reached();await blocked;return {status:'completed',passed:2,failed:0};});
    const running=review.run(submission.id,principal());await started;
    try{await submissions.withdraw(submission.id,{actorId:student.id});}finally{release();}
    await running;expect(ai.generateStructuredWithRun).not.toHaveBeenCalled();
    expect((await db.query('SELECT status,evidenceJson,errorCode FROM submission_code_reviews WHERE submissionId=@0',[submission.id]))[0]).toEqual({status:'cancelled',evidenceJson:null,errorCode:'REVIEW_SUBMISSION_WITHDRAWN'});
    expect((await db.query('SELECT status FROM code_review_attempts WHERE reviewId IN(SELECT id FROM submission_code_reviews WHERE submissionId=@0)',[submission.id]))[0].status).toBe('cancelled');
    expect(await notices('task.ai_review')).toHaveLength(0);
  });
  it('notifies only the current reviewer once for a persisted submission', async () => {
    await submit(); await expect(submit()).rejects.toBeDefined();
    expect(await notices('task.submitted')).toEqual([{ userId: owner.id, linkUrl: `/instructor/tasks/${task.id}` }]);
  });
  it('notifies student and reviewer on AI PASS, without approving the task or duplicate notices', async () => {
    const submission = await submit(); await review.run(submission.id, principal()); await review.run(submission.id, principal());
    expect((await notices('task.ai_review')).map(n => n.userId).sort()).toEqual([student.id, owner.id].sort());
    expect((await db.getRepository(Task).findOneByOrFail({ id: task.id })).status).toBe('review');
    expect((await db.query('SELECT status FROM task_submissions WHERE id=@0', [submission.id]))[0].status).toBe('submitted');
    expect((await db.query('SELECT status FROM submission_code_reviews WHERE submissionId=@0', [submission.id]))[0].status).toBe('awaiting_instructor');
    expect(ai.generateStructuredWithRun).toHaveBeenCalledWith(expect.objectContaining({ actorId: owner.id, userId: student.id }));
    expect((await review.list(submission.id, principal()))[0]).not.toHaveProperty('leaseId');
    const [row] = await db.query('SELECT evidenceJson FROM submission_code_reviews WHERE submissionId=@0', [submission.id]);
    expect(JSON.parse(row.evidenceJson)).toMatchObject({ requestedByUserId: student.id, reviewerActorId: owner.id });
  });
  it('notifies student and reviewer when trusted tests FAIL', async () => {
    runner.grade.mockResolvedValue({ status: 'completed', passed: 1, failed: 1 });
    const submission = await submit(); await review.run(submission.id, principal());
    expect(await notices('task.ai_review')).toHaveLength(2);
    expect((await db.query('SELECT status FROM submission_code_reviews WHERE submissionId=@0', [submission.id]))[0].status).toBe('needs_changes');
    expect((await db.query('SELECT status,score,reviewerId FROM task_submissions WHERE id=@0', [submission.id]))[0]).toMatchObject({ status: 'ai_rework', score: null, reviewerId: null });
    await expect(db.query("UPDATE task_submissions SET status='approved' WHERE id=@0", [submission.id])).rejects.toThrow(/CK_task_submissions_review/);
    const rollback = db.createQueryRunner();
    try { await expect(new ReturnAiRejectedSubmissions1793232400000().down(rollback)).rejects.toThrow(/Cannot remove AI return state/); }
    finally { await rollback.release(); }
    const returned = await db.getRepository(Task).findOneByOrFail({ id: task.id });
    expect(returned.status).toBe('doing');
    expect(await db.query("SELECT id FROM task_status_histories WHERE taskId=@0 AND fromStatus='review' AND toStatus='doing' AND changedById IS NULL", [task.id])).toHaveLength(1);
    expect(await db.query("SELECT id FROM audit_logs WHERE targetId=@0 AND action='submission.ai_returned' AND actorId IS NULL", [submission.id])).toHaveLength(1);
    const retry = await submissions.submit(task.id, { prUrl: 'https://github.com/fixture/fixture/pull/1', summary: 'Corrected the validation defect and submitted again.', version: returned.version }, { actorId: student.id });
    expect(retry.id).not.toBe(submission.id);
    expect(retry.status).toBe('submitted');
    expect((await db.getRepository(Task).findOneByOrFail({ id: task.id })).status).toBe('review');
  });
  it('notifies both recipients of inconclusive evidence without claiming PASS', async () => {
    runner.grade.mockResolvedValue({ status: 'not_configured', passed: 0, failed: 0 });
    const submission = await submit(); await review.run(submission.id, principal());
    expect(await notices('task.ai_review')).toHaveLength(2);
    expect((await db.query('SELECT status FROM submission_code_reviews WHERE submissionId=@0', [submission.id]))[0].status).toBe('inconclusive');
  });
  it('persists submission, AI result and human review even when both recipients mute tasks', async () => {
    for (const u of [owner, student]) await db.query("INSERT INTO notification_preferences(userId,category,enabled) VALUES(@0,'task',0)", [u.id]);
    const submission = await submit(); await review.run(submission.id, principal());
    const current = await db.getRepository(Task).findOneByOrFail({ id: task.id });
    expect((await submissions.review(submission.id, { rubric, feedback: 'Giảng viên kiểm tra và xác nhận bài.', taskVersion: current.version }, { actorId: owner.id })).status).toBe('approved');
    for (const type of ['task.submitted', 'task.ai_review', 'task.reviewed']) expect(await notices(type)).toHaveLength(0);
    expect((await db.getRepository(Task).findOneByOrFail({ id: task.id })).status).toBe('done');
  });
  it('sends human review to the student with the actual task deep link', async () => {
    const submission = await submit(); await review.run(submission.id, principal());
    const current = await db.getRepository(Task).findOneByOrFail({ id: task.id });
    await submissions.review(submission.id, { rubric, feedback: 'Giảng viên kiểm tra và xác nhận bài.', taskVersion: current.version }, { actorId: owner.id });
    expect(await notices('task.reviewed')).toEqual([{ userId: student.id, linkUrl: `/intern/work/${task.id}` }]);
  });
  it('records a student withdrawal as a withdrawal rather than instructor review', async () => {
    const submission = await submit();
    await submissions.withdraw(submission.id, { actorId: student.id });
    const [event] = await db.query("SELECT action,actorId,summary FROM activity_events WHERE targetId=@0 AND action='submission.withdraw'", [submission.id]);
    expect(event).toMatchObject({ action: 'submission.withdraw', summary: 'Sinh viên đã rút bài nộp để cập nhật code' });
    expect(event.actorId.toLowerCase()).toBe(student.id.toLowerCase());
    expect((await db.getRepository(Task).findOneByOrFail({ id: task.id })).status).toBe('doing');
    expect(await db.query("SELECT action FROM audit_logs WHERE targetId=@0 AND action='submission.withdraw'", [submission.id])).toHaveLength(1);
  });
  it('does not send task evidence to a new mentor outside the session or a locked reviewer', async () => {
    await db.getRepository(Project).update(project.id, { mentorId: foreign.id });
    await db.transaction(em => notifySubmissionReviewer(em, task.id, { type: 'task.submitted', title: 'Scope guard' }));
    expect(await notices('task.submitted')).toHaveLength(0);
    await db.getRepository(Project).update(project.id, { mentorId: owner.id }); await db.getRepository(User).update(owner.id, { status: 'locked' });
    await db.transaction(em => notifySubmissionReviewer(em, task.id, { type: 'task.submitted', title: 'Locked guard' }));
    expect(await notices('task.submitted')).toHaveLength(0);
  });
  it.each(['locked', 'foreign-session'])('does not call runner or AI when the reviewer becomes %s', async state => {
    const submission = await submit();
    if (state === 'locked') await db.getRepository(User).update(owner.id, { status: 'locked' });
    else await db.getRepository(Project).update(project.id, { mentorId: foreign.id });
    await review.run(submission.id, principal());
    expect(runner.grade).not.toHaveBeenCalled(); expect(ai.generateStructuredWithRun).not.toHaveBeenCalled();
    expect((await db.query('SELECT status,errorCode FROM submission_code_reviews WHERE submissionId=@0', [submission.id]))[0]).toMatchObject({ status: 'failed', errorCode: 'AI_REVIEWER_UNAVAILABLE' });
    expect(await notices('task.ai_review')).toHaveLength(0);
  });
  it.each(['locked', 'mentor-replaced'] as const)('fences a completed AI result after mid-flight reviewer authority change: %s', async state => {
    const submission = await submit();
    ai.generateStructuredWithRun.mockImplementationOnce(async () => {
      if (state === 'locked') await db.getRepository(User).update(owner.id, { status: 'locked' });
      else {
        await db.query('INSERT INTO session_instructors(sessionId,instructorId) VALUES(@0,@1)', [sprint.sessionId, foreign.id]);
        await db.getRepository(Project).update(project.id, { mentorId: foreign.id });
      }
      return { data: { rubric: { functional: 35, quality: 35, testing: 35, errors: 35, security: 35, dod: 35 }, score: 35,
        summary: 'Stale reviewer feedback must not return this submission.', findings: [], limitations: [] }, run: { id: null } };
    });
    try {
      await review.run(submission.id, principal());
      expect(runner.grade).toHaveBeenCalledTimes(1);expect(ai.generateStructuredWithRun).toHaveBeenCalledTimes(1);
      expect((await db.query('SELECT status,errorCode FROM submission_code_reviews WHERE submissionId=@0', [submission.id]))[0])
        .toMatchObject({ status: 'failed', errorCode: 'AI_REVIEWER_UNAVAILABLE' });
      expect((await db.query('SELECT status,score,reviewerId FROM task_submissions WHERE id=@0', [submission.id]))[0])
        .toEqual({ status: 'submitted', score: null, reviewerId: null });
      expect((await db.getRepository(Task).findOneByOrFail({ id: task.id })).status).toBe('review');
      expect(await notices('task.ai_review')).toHaveLength(0);
      expect(await db.query("SELECT id FROM audit_logs WHERE targetId=@0 AND action='submission.ai_returned'", [submission.id])).toHaveLength(0);
    } finally {
      if (state === 'mentor-replaced') await db.query('DELETE FROM session_instructors WHERE sessionId=@0 AND instructorId=@1', [sprint.sessionId, foreign.id]);
    }
  });
  it('pages all64 persisted reviews including the durable intake with current domain scope, exact filters and no private content', async () => {
    const submission = await submit();
    await db.query(`INSERT INTO submission_code_reviews(id,submissionId,headSha,status,leaseId,errorCode,createdAt,completedAt,evidenceJson)
      SELECT NEWID(),@0,@1,CASE WHEN CONVERT(int,[key])%3=0 THEN 'inconclusive' ELSE 'failed' END,NEWID(),'AI_PROVIDER_TIMEOUT',
      DATEADD(second,CONVERT(int,[key]),'2026-01-01'),DATEADD(second,CONVERT(int,[key])+1,'2026-01-01'),'{"private":"PRIVATE_HISTORY_CANARY"}'
      FROM OPENJSON(@2)`, [submission.id, sha, JSON.stringify(Array.from({ length: 63 }, (_, index) => index))]);
    const page = await review.history(submission.id, principal(), { page: '3', pageSize: '25' });
    expect(page).toMatchObject({ total: 64, page: 3, pageSize: 25 });expect(page.items).toHaveLength(14);
    expect(new Date(page.items[0].createdAt).getTime()).toBeGreaterThan(new Date(page.items[12].createdAt).getTime());
    expect(JSON.stringify(page)).not.toMatch(/leaseId|PRIVATE_HISTORY_CANARY|evidenceJson/);
    const filtered = await review.history(submission.id, principal(), { status: 'failed', pageSize: '10' });
    expect(filtered.total).toBe(42);expect(filtered.items).toHaveLength(10);expect(filtered.items.every((row: { status: string }) => row.status === 'failed')).toBe(true);
    await expect(review.history(submission.id, { userId: foreign.id, email: foreign.email }, {})).rejects.toMatchObject({ status: 403 });
    await expect(review.history(submission.id, principal(), { page: '0' })).rejects.toMatchObject({ status: 400 });
  });
  it('retains the linked SQL AI run after a provider outage without rejecting, grading or notifying the submission', async () => {
    const submission = await submit();let runId:string|undefined;
    ai.generateStructuredWithRun.mockImplementationOnce(async (invocation:{businessJobId:string;onRunPersisted:(id:string)=>Promise<void>}) => {
      const run=await db.getRepository(AiRun).save({feature:'code_review',provider:'mock',model:'strict-fixture',status:'running',
        userId:student.id,resourceType:'task_submission',resourceId:submission.id,promptVersion:'code-review-v5',startedAt:new Date()});
      runId=run.id;await invocation.onRunPersisted(run.id);
      const [linked]=await db.query('SELECT id,aiRunId FROM submission_code_reviews WHERE submissionId=@0',[submission.id]);
      expect(linked.id.toLowerCase()).toBe(invocation.businessJobId.toLowerCase());expect(linked.aiRunId.toLowerCase()).toBe(run.id.toLowerCase());
      await db.getRepository(AiRun).update(run.id,{status:'failed',errorCode:'AI_PROVIDER_UNAVAILABLE',completedAt:new Date()});
      throw new AiProviderUnavailableError();
    });
    await review.run(submission.id,principal());
    const [row]=await db.query('SELECT status,errorCode,aiRunId FROM submission_code_reviews WHERE submissionId=@0',[submission.id]);
    expect(row).toMatchObject({status:'failed',errorCode:'AI_PROVIDER_UNAVAILABLE'});expect(row.aiRunId.toLowerCase()).toBe(runId!.toLowerCase());
    expect((await review.history(submission.id,principal(),{})).items[0]).toMatchObject({provider:'mock',model:'strict-fixture'});
    expect((await db.query('SELECT status,score FROM task_submissions WHERE id=@0',[submission.id]))[0]).toEqual({status:'submitted',score:null});
    expect(await notices('task.ai_review')).toHaveLength(0);
  });
  it('binds Agent decision receipts to the exact review job and rejects foreign provenance or a replaced lease', async () => {
    const submission=await submit(),[existing]=await db.query('SELECT id FROM submission_code_reviews WHERE submissionId=@0',[submission.id]),reviewId=existing.id;
    const claimed=(await db.transaction(em=>claimReviewJob(em,reviewId,'c'.repeat(64))))!,leaseId=claimed.token;
    const current=await db.getRepository(Task).findOneByOrFail({id:task.id});
    const identity={reviewId,leaseId,submissionId:submission.id,internId:student.id,actorId:owner.id,taskId:task.id,taskVersion:current.version,headSha:sha};
    const agent=await new AgentStateStore(db).create({actorId:owner.id,requestId:randomUUID(),agentId:'code-reviewer',agentVersion:'1',
      promptVersion:'business-code-reviewer-v1',policyVersion:'fixture-only',input:{resourceId:submission.id,businessJobId:reviewId}});
    const run=await db.getRepository(AiRun).save({feature:'agent.business.decision',provider:'mock',model:'strict-fixture',status:'running',
      userId:owner.id,resourceType:'agent_run',resourceId:agent.id,promptVersion:'business-code-reviewer-v1',startedAt:new Date()});
    await db.transaction(em=>linkCodeReviewAiRun(em,identity,run.id));
    await db.query('UPDATE agent_runs SET inputJson=@1 WHERE id=@0',[agent.id,JSON.stringify({resourceId:submission.id,businessJobId:randomUUID()})]);
    await expect(db.transaction(em=>linkCodeReviewAiRun(em,identity,run.id))).rejects.toMatchObject({status:409});
    await db.query('UPDATE agent_runs SET inputJson=@1 WHERE id=@0',[agent.id,JSON.stringify({resourceId:submission.id,businessJobId:reviewId})]);
    await db.query('UPDATE submission_code_reviews SET leaseId=NEWID() WHERE id=@0',[reviewId]);
    await expect(db.transaction(em=>linkCodeReviewAiRun(em,identity,run.id))).rejects.toMatchObject({status:409});
    expect((await db.query('SELECT status FROM task_submissions WHERE id=@0',[submission.id]))[0].status).toBe('submitted');
    expect(await notices('task.ai_review')).toHaveLength(0);
  });
});
