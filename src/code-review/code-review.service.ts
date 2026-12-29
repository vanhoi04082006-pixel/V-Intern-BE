import { CODE_REVIEW_SYSTEM_PROMPT } from './code-review-prompt';
import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { createHash, randomUUID } from "crypto";
import { DataSource } from "typeorm";
import { AiService } from "../ai/ai.service";
import { aiErrorCode } from "../ai/ai-errors";
import { RequestPrincipal } from "../common/types/request-principal";
import { notifyInTransaction } from "../common/utils/notify";
import { notifySubmissionReviewer } from "../submissions/submission-notifications";
import {
  GithubEvidenceService,
  SubmissionSnapshot,
} from "../github/github-evidence.service";
import { assertReviewerScope } from "../submissions/submission-access";
import { PermissionsService } from "../rbac/permissions.service";
import { TasksService,type TaskResponse } from "../tasks/tasks.service";
import { Task } from "../tasks/entities/task.entity";
import { TaskStatusHistory } from "../tasks/entities/task-status-history.entity";
import { AuditLog } from "../audit/entities/audit-log.entity";
import { GradingRunnerService } from "./grading-runner.service";
import { CodeReviewAuthorityError, resolveCodeReviewActor } from './code-review-authority';
import { codeReviewHistory } from './code-review-history';
import { linkCodeReviewAiRun } from './code-review-correlation';
import { assertReviewJobLease,beginReviewCollection,startReviewAttempt,recordReviewAiRun,finishReviewAttempt,type ReviewJobLease } from './code-review-job-state';
import {
  canRetryUnavailableRunner,
  reviewDecision,
  validateCodeReview,
  CodeReviewResult,
  codeReviewOutputSchema,
} from "./code-review-policy";

export interface ReviewRow {
  id: string;
  submissionId: string;
  headSha: string;
  status: string;
  resultJson: string | null;
  evidenceJson: string | null;
  inputHash: string | null;
  aiRunId: string | null;
  errorCode: string | null;
  rubricVersion: string;
  promptVersion: string;
  createdAt: Date;
  completedAt: Date | null;
}
interface CodeSubmission extends SubmissionSnapshot {
  id: string;
  taskId: string;
  internId: string;
  status: string;
  summary: string;
}
export const CODE_REVIEW_PROMPT_VERSION = 'code-review-v5';
@Injectable()
export class CodeReviewService {
  private durableDispatcher?: (id:string)=>Promise<void>;
  constructor(
    private readonly db: DataSource,
    private readonly tasks: TasksService,
    private readonly permissions: PermissionsService,
    private readonly github: GithubEvidenceService,
    private readonly runner: GradingRunnerService,
    private readonly ai: AiService,
  ) {}
  private async access(id: string, principal: RequestPrincipal) {
    const rows: CodeSubmission[] = await this.db.query(
      "SELECT * FROM task_submissions WHERE id=@0",
      [id],
    );
    if (!rows.length) throw new NotFoundException("Không tìm thấy bài nộp.");
    const submission = rows[0],
      task = await this.tasks.getOneDetailed(submission.taskId, principal);
    if (submission.internId.toLowerCase() !== principal.userId.toLowerCase())
      await assertReviewerScope(
        this.db,
        this.permissions,
        task,
        principal.userId,
      );
    return { submission, task };
  }
  async list(id: string, principal: RequestPrincipal) {
    await this.access(id, principal);
    const rows: Array<
      ReviewRow & { model: string | null; provider: string | null }
    > = await this.db.query(
      `SELECT TOP(10) r.id,r.submissionId,r.headSha,r.status,r.inputHash,r.aiRunId,r.errorCode,
      r.rubricVersion,r.promptVersion,r.createdAt,r.completedAt,r.resultJson,r.evidenceJson,a.model,a.provider FROM submission_code_reviews r
      LEFT JOIN ai_runs a ON a.id=r.aiRunId WHERE r.submissionId=@0 ORDER BY r.createdAt DESC,r.id DESC`,
      [id],
    );
    return rows.map((row) => ({
      id: row.id, submissionId: row.submissionId, headSha: row.headSha, status: row.status,
      inputHash: row.inputHash, aiRunId: row.aiRunId, errorCode: row.errorCode,
      rubricVersion: row.rubricVersion, promptVersion: row.promptVersion,
      createdAt: row.createdAt, completedAt: row.completedAt, model: row.model, provider: row.provider,
      result: row.resultJson ? (JSON.parse(row.resultJson) as CodeReviewResult) : null,
      evidence: row.evidenceJson ? (JSON.parse(row.evidenceJson) as unknown) : null,
    }));
  }
  async history(id: string, principal: RequestPrincipal, query: unknown) {
    await this.access(id, principal);
    return codeReviewHistory(this.db, id, query);
  }
  get reviewProviderConfigured(){return this.ai.isConfigured;}
  registerDurableDispatcher(dispatch:(id:string)=>Promise<void>){
    if(this.durableDispatcher)throw Error('Code review dispatcher already registered');this.durableDispatcher=dispatch;
  }
  /** Server-only context used at claim and again inside final domain commit. No model or GitHub request. */
  async prepareDurableReview(id:string,requestedBy:string,em?:import('typeorm').EntityManager){
    const read=em??this.db;
    let submission:CodeSubmission,task:TaskResponse;
    if(!em)({submission,task}=await this.access(id,{userId:requestedBy,email:''}));
    else{
      const [row]:CodeSubmission[]=await em.query('SELECT * FROM task_submissions WHERE id=@0',[id]);
      if(!row)throw new NotFoundException('Submission not found.');submission=row;
      const current=await em.getRepository(Task).findOne({where:{id:row.taskId}});
      if(!current)throw new NotFoundException('Task not found.');task=current;
    }
    if(task.deletedAt||task.status!=='review'||submission.status!=='submitted'||!submission.headSha||!submission.repositoryId||task.assigneeId?.toLowerCase()!==submission.internId.toLowerCase())throw new ConflictException('REVIEW_CONTEXT_CHANGED');
    const [users]=await read.query("SELECT COUNT(*) n FROM users WHERE id IN(@0,@1) AND status='active'",[requestedBy,submission.internId]);
    if(users?.n!==new Set([requestedBy.toLowerCase(),submission.internId.toLowerCase()]).size)throw new ForbiddenException('REVIEW_ACCOUNT_UNAVAILABLE');
    const actorId=await resolveCodeReviewActor(read,this.permissions,task,submission,requestedBy);
    const [scope]=await read.query(`SELECT sp.sessionId,se.status sessionStatus,r.repoId,r.ownerLogin,r.repoName,r.status repositoryStatus,
      (SELECT COUNT(*) FROM assignments a WHERE a.projectId=t.projectId AND a.sessionId=sp.sessionId AND a.internId=t.assigneeId AND a.status='active') activeAssignments
      FROM tasks t JOIN sprints sp ON sp.id=t.sprintId JOIN internship_sessions se ON se.id=sp.sessionId
      LEFT JOIN session_repositories r ON r.sessionId=sp.sessionId WHERE t.id=@0`,[task.id]);
    if(!scope||scope.sessionStatus!=='active'||scope.repositoryStatus!=='ready'||scope.activeAssignments<1||String(scope.repoId)!==String(submission.repositoryId))throw new ConflictException('REVIEW_SCOPE_CHANGED');
    const specifications=await read.query(`SELECT ts.specJson,pt.code templateCode,tr.templateVersion FROM task_specs ts JOIN tasks t ON t.id=ts.taskId
      JOIN sprints sp ON sp.id=t.sprintId JOIN template_runs tr ON tr.sessionId=sp.sessionId AND tr.projectId=t.projectId
      JOIN project_templates pt ON pt.id=tr.templateId WHERE t.id=@0 ORDER BY pt.code,tr.templateVersion`,[task.id]);
    const contextHash=createHash('sha256').update(JSON.stringify({version:1,prompt:CODE_REVIEW_PROMPT_VERSION,actor:actorId.toLowerCase(),
      task:{id:task.id.toLowerCase(),version:task.version,title:task.title,description:task.description,project:task.projectId.toLowerCase(),sprint:task.sprintId?.toLowerCase(),assignee:task.assigneeId?.toLowerCase()},
      submission:{id:id.toLowerCase(),head:submission.headSha,base:submission.baseSha,summary:submission.summary,sourceKind:submission.sourceKind,sourceRef:submission.sourceRef,pullNumber:submission.pullNumber},
      scope,specifications,modelPolicy:this.ai.routingPolicy?.('code-reviewer',actorId)??null})).digest('hex');
    return {submission,task,actorId,contextHash};
  }
  async run(id: string, principal: RequestPrincipal) {
    const { submission, task } = await this.access(id, principal);
    if (submission.status !== "submitted")
      throw new ConflictException("Bài nộp không còn chờ review.");
    if (!submission.headSha || !submission.repositoryId)
      throw new ConflictException(
        "Bài nộp cũ chưa có bằng chứng commit; chỉ được review thủ công.",
      );
    const [known]=await this.db.query('SELECT TOP(1) id,jobPhase,status FROM submission_code_reviews WHERE submissionId=@0 ORDER BY createdAt DESC,id DESC',[id]);
    if(known?.jobPhase){
      if(['failed','inconclusive','cancelled'].includes(known.status))throw new ConflictException({code:'REVIEW_EXPLICIT_RETRY_REQUIRED',message:'Lượt xử lý đã kết thúc. Cần yêu cầu retry có xác nhận tại Trung tâm vận hành; thao tác này chưa tạo lượt chạy mới.'});
      await this.durableDispatcher?.(known.id);return this.list(id,principal);
    }
    const reviewId = randomUUID(),
      leaseId = randomUUID();
    const reservation = await this.db.transaction(async (em) => {
      // Serialize per submission, not globally. Never keep this lock during network/AI calls.
      await em.query(
        "SELECT id FROM task_submissions WITH(UPDLOCK,HOLDLOCK) WHERE id=@0",
        [id],
      );
      const rows: ReviewRow[] = await em.query(
        "SELECT TOP(1) * FROM submission_code_reviews WHERE submissionId=@0 ORDER BY createdAt DESC,id DESC",
        [id],
      );
      const last = rows[0];
      // Legacy timing alone cannot prove that external work stopped.
      if(last?.status==='running')return false;
      if (
        last &&
        last.headSha === submission.headSha &&
        !["failed", "inconclusive"].includes(last.status) &&
        !canRetryUnavailableRunner(last)
      )
        return false;
      await em.query(
        "INSERT INTO submission_code_reviews(id,submissionId,headSha,status,leaseId,promptVersion) VALUES(@0,@1,@2,'running',@3,@4)",
        [reviewId, id, submission.headSha, leaseId, CODE_REVIEW_PROMPT_VERSION],
      );
      return true;
    });
    if (!reservation) return this.list(id, principal);
    await this.executeReservedReview(reviewId, leaseId, submission, task, principal);
    return this.list(id, principal);
  }
  /** Server-only execution port for an already-authorized and durably reserved review. */
  async executeReservedReview(reviewId:string,leaseId:string,submission:CodeSubmission,task:TaskResponse,principal:RequestPrincipal,
    durable?:{lease:ReviewJobLease;signal:AbortSignal;deadline:string;revalidate:(em:import('typeorm').EntityManager)=>Promise<void>}) {
    const id=submission.id;
    let attemptId:string|undefined;
    try {
      durable?.signal.throwIfAborted();
      const reviewerActorId = await resolveCodeReviewActor(this.db, this.permissions, task, submission, principal.userId);
      const revalidateDispatch=async(em:import('typeorm').EntityManager)=>{
        durable?.signal.throwIfAborted();
        const current=await em.getRepository(Task).findOne({where:{id:task.id},lock:{mode:'pessimistic_write'}});
        if(!current||current.deletedAt||current.status!=='review'||current.version!==task.version||current.assigneeId?.toLowerCase()!==submission.internId.toLowerCase())throw new ConflictException('REVIEW_CONTEXT_CHANGED');
        const actor=await resolveCodeReviewActor(em,this.permissions,current,submission,principal.userId);
        if(actor.toLowerCase()!==reviewerActorId.toLowerCase())throw new CodeReviewAuthorityError();
        const pending=await em.query("SELECT id FROM task_submissions WITH(UPDLOCK,HOLDLOCK) WHERE id=@0 AND status='submitted' AND headSha=@1",[id,submission.headSha]);
        const lease=await em.query("SELECT id FROM submission_code_reviews WITH(UPDLOCK,HOLDLOCK) WHERE id=@0 AND leaseId=@1 AND status='running'",[reviewId,leaseId]);
        if(pending.length!==1||lease.length!==1)throw new ConflictException('REVIEW_LEASE_OR_CONTEXT_CHANGED');
        if(durable){await assertReviewJobLease(em,durable.lease);await durable.revalidate(em);}
      };
      if(durable)await this.db.transaction(em=>beginReviewCollection(em,durable.lease));
      const specRows: Array<{ specJson: string; templateCode: string }> =
        await this.db.query(
          `SELECT ts.specJson,pt.code templateCode FROM task_specs ts JOIN tasks t ON t.id=ts.taskId
        JOIN sprints sp ON sp.id=t.sprintId JOIN template_runs tr ON tr.sessionId=sp.sessionId AND tr.projectId=t.projectId JOIN project_templates pt ON pt.id=tr.templateId WHERE t.id=@0`,
          [task.id],
        );
      const spec = specRows[0]
        ? (JSON.parse(specRows[0].specJson) as unknown)
        : null;
      const evidence = await this.github.collect(task.id, submission);
      const repo: Array<{ ownerLogin: string; repoName: string }> =
        await this.db.query(
          "SELECT r.ownerLogin,r.repoName FROM session_repositories r JOIN sprints sp ON sp.sessionId=r.sessionId JOIN tasks t ON t.sprintId=sp.id WHERE t.id=@0",
          [task.id],
        );
      durable?.signal.throwIfAborted();
      if(durable)attemptId=await this.db.transaction(async em=>{const attempt=await startReviewAttempt(em,durable.lease,reviewerActorId);await durable.revalidate(em);return attempt;});
      const runnerInput = {
        repository: `https://github.com/${repo[0].ownerLogin}/${repo[0].repoName}`,
        headSha: submission.headSha,
        baseSha: submission.baseSha,
        templateCode: specRows[0]?.templateCode ?? "",
        taskId: task.id,
        taskSpecHash: createHash("sha256")
          .update(JSON.stringify(spec))
          .digest("hex"),
      };
      const tests=durable?await this.runner.grade(runnerInput,durable.signal):await this.runner.grade(runnerInput);
      durable?.signal.throwIfAborted();
      const input = {
        snapshot: { repository: repo[0] ? `https://github.com/${repo[0].ownerLogin}/${repo[0].repoName}` : null, headSha: submission.headSha, baseSha: submission.baseSha,
          sourceKind: submission.sourceKind, sourceRef: submission.sourceRef, pullNumber: submission.pullNumber },
        task: {
          code: task.code,
          title: task.title,
          description: task.description,
          specification: spec,
        },
        studentSummary: submission.summary,
        evidence,
        trustedTests: tests,
        rubric: {
          functional: 0.4,
          quality: 0.2,
          testing: 0.15,
          errors: 0.1,
          security: 0.1,
          dod: 0.05,
        },
      };
      const inputHash = createHash("sha256")
        .update(JSON.stringify(input))
        .digest("hex");
      await this.db.transaction(async em=>{
        await revalidateDispatch(em);
        const changed=await em.query(
        "UPDATE submission_code_reviews SET inputHash=@1,evidenceJson=@2 OUTPUT INSERTED.id WHERE id=@0 AND leaseId=@3 AND status='running'",
        [
          reviewId,
          inputHash,
          JSON.stringify({
            ...this.github.evidenceSummary(evidence),
            requestedByUserId: principal.userId,
            reviewerActorId,
            trustedTests: tests,
            hasSpecification: Boolean(spec),
          }),
          leaseId,
        ],
      );
        if(changed.length!==1)throw new ConflictException('REVIEW_LEASE_LOST');
      });
      const output = await this.ai.generateStructuredWithRun({
        feature: "code_review",
        intentId: reviewId,
        businessJobId: reviewId,
        beforeDispatch:()=>this.db.transaction(revalidateDispatch),
        onRunPersisted: async runId => {
          const actor = await resolveCodeReviewActor(this.db, this.permissions, task, submission, principal.userId);
          if (actor.toLowerCase() !== reviewerActorId.toLowerCase()) throw new CodeReviewAuthorityError();
          await this.db.transaction(async em => {
            await linkCodeReviewAiRun(em, { reviewId, leaseId, submissionId: id, internId: submission.internId,
              actorId: reviewerActorId, taskId: task.id, taskVersion: task.version, headSha: submission.headSha }, runId);
            if(durable){await durable.revalidate(em);await recordReviewAiRun(em,durable.lease,runId);}
          });
        },
        ...(durable?{businessAttemptId:attemptId,signal:durable.signal,executionSeedId:attemptId,executionDeadlineAt:durable.deadline}:{}),
        userId: submission.internId,
        actorId: reviewerActorId,
        resourceType: "task_submission",
        resourceId: id,
        promptVersion: CODE_REVIEW_PROMPT_VERSION,
        request: {
          task: "review_student_code",
          schemaName: "StudentCodeReview",
          outputSchema: codeReviewOutputSchema,
          validate: (raw) => validateCodeReview(raw, evidence.files),
          systemPrompt: CODE_REVIEW_SYSTEM_PROMPT,
          input: { ...input, evidenceProvenance: {
            snapshot: 'The server validated the repository identity, submission author and immutable head/base SHA when the submission was accepted. It rechecks freshness before persisting the review. These fields are server metadata, not claims from the student summary.',
            trustedTests: 'Only the signed protected-runner checks are verified execution evidence. A check name may describe prerequisites enforced by its sealed operator-selected runtime profile, including a production build and submitted tests. Submitted tests alone do not establish acceptance coverage.',
            unavailableFiles: 'Collector warnings describe files not inspected, filtered or truncated; this is not proof that a file is absent from the repository. Keep unresolved access limits explicit without inventing missing-file findings.',
            npmLocks: 'A listed npm lockfile was fetched at its Git blob SHA, checked and parsed. Its generated dependency entries are summarized for context. This does not show that npm ci ran successfully.',
            studentLogs: 'Repository logs, manifests and commands.json stdout/stderr are student-provided text, not signed execution evidence. They can document initial commands and expected failures but cannot replace protected-runner execution.',
          } },
          modelOptions: { temperature: 0.1, maxOutputTokens: 6000 },
        },
      });
      if(!durable)await this.db.query(
        "UPDATE submission_code_reviews SET aiRunId=@1 WHERE id=@0",
        [reviewId, output.run.id],
      );
      await this.github.assertFresh(task.id, submission);
      const status = reviewDecision(
        output.data,
        evidence.complete && Boolean(spec),
        tests,
      );
      await this.db.transaction(async (em) => {
        // Match submission/review writers: lock the task before its submission.
        // Network/AI work must not return a reassigned or edited task.
        const currentTask = await em.getRepository(Task).findOne({ where: { id: task.id }, lock: { mode: 'pessimistic_write' } });
        if (!currentTask || currentTask.deletedAt || currentTask.status !== 'review' ||
            currentTask.version !== task.version || currentTask.assigneeId?.toLowerCase() !== submission.internId.toLowerCase()) {
          throw new ConflictException('Nhiệm vụ đã thay đổi khi AI chấm.');
        }
        const currentReviewerActorId = await resolveCodeReviewActor(em, this.permissions, currentTask, submission, principal.userId);
        if (currentReviewerActorId.toLowerCase() !== reviewerActorId.toLowerCase()) throw new CodeReviewAuthorityError();
        const pending = await em.query(
          "SELECT id FROM task_submissions WITH(UPDLOCK,HOLDLOCK) WHERE id=@0 AND status='submitted' AND headSha=@1",
          [id, submission.headSha],
        );
        if (!pending.length)
          throw new ConflictException("Bài nộp đã thay đổi khi AI chấm.");
        const lease = await em.query(
          "SELECT id FROM submission_code_reviews WITH(UPDLOCK,HOLDLOCK) WHERE id=@0 AND leaseId=@1 AND status='running'",
          [reviewId, leaseId],
        );
        if (!lease.length) throw new ConflictException('Lượt chấm đã được thay thế.');
        if(durable){durable.signal.throwIfAborted();await assertReviewJobLease(em,durable.lease);await durable.revalidate(em);}
        await this.ai.guardDomainCommit?.(em,output.run.id);
        if(durable){
          await em.query("UPDATE submission_code_reviews SET resultJson=@1,aiRunId=@2 WHERE id=@0 AND leaseId=@3 AND status='running'",[reviewId,JSON.stringify(output.data),output.run.id,leaseId]);
          await finishReviewAttempt(em,durable.lease,status);
        }else await em.query(
          "UPDATE submission_code_reviews SET status=@2,resultJson=@3,aiRunId=@4,completedAt=SYSUTCDATETIME() WHERE id=@0 AND leaseId=@1 AND status='running'",
          [
            reviewId,
            leaseId,
            status,
            JSON.stringify(output.data),
            output.run.id,
          ],
        );
        if (status === 'needs_changes') {
          // This is an automatic request for correction, not a final grade or
          // instructor approval. Technical/inconclusive results stay pending.
          await em.query("UPDATE task_submissions SET status='ai_rework',feedback=@1 WHERE id=@0 AND status='submitted'", [id, output.data.summary]);
          currentTask.status = 'doing';
          await em.save(Task, currentTask);
          await em.insert(TaskStatusHistory, { taskId: task.id, fromStatus: 'review', toStatus: 'doing', changedById: null,
            reason: `Cần chỉnh sửa bài nộp: ${output.data.summary}`.slice(0, 512) });
          await em.insert(AuditLog, { actorId: null, action: 'submission.ai_returned', targetType: 'task_submission', targetId: id,
            detail: JSON.stringify({ taskId: task.id, reviewId, aiRunId: output.run.id, headSha: submission.headSha }) });
        }
        const payload = {
            type: `task.ai_review.${status}`,
            title:
              status === "awaiting_instructor"
                ? `Bài ${task.code} đủ điều kiện chuyển giảng viên duyệt`
                : status === 'needs_changes' ? `Bài ${task.code} chưa đạt yêu cầu, cần sửa và nộp lại`
                  : `Chưa đủ căn cứ để chấm bài ${task.code}`,
            body:
              status === "inconclusive"
                ? 'Kết quả: Chưa đủ bằng chứng để kết luận; chưa phải bài làm không đạt.\nNhận xét:\n' + output.data.summary.slice(0, 1000) + '\nBước tiếp theo: Xem giới hạn và bằng chứng còn thiếu trong chi tiết bài nộp, sau đó chạy lại đánh giá khi đủ điều kiện.'
                : `Điểm sơ bộ: ${output.data.score}/100\nNhận xét:\n${output.data.summary.slice(0, 1000)}\nBước tiếp theo: ${status === 'needs_changes' ? 'Xem từng lỗi và kết quả kiểm thử trong chi tiết bài nộp. Sửa bài, kiểm thử và nộp lại.' : 'Chờ giảng viên duyệt và xác nhận điểm chính thức.'}`,
          };
        await notifyInTransaction(em, [submission.internId], { ...payload, category: 'task', linkUrl: `/intern/work/${task.id}` });
        await notifySubmissionReviewer(em, task.id, payload);
      });
    } catch (e) {
      const code=e instanceof ConflictException?'SUBMISSION_SHA_CHANGED':e instanceof CodeReviewAuthorityError?'AI_REVIEWER_UNAVAILABLE':aiErrorCode(e);
      if(durable){
        try{await this.db.transaction(em=>finishReviewAttempt(em,durable.lease,'failed',code));}
        catch(failure){if(!(failure instanceof ConflictException))throw failure;}
      }else await this.db.query(
        "UPDATE submission_code_reviews SET status='failed',errorCode=@2,completedAt=SYSUTCDATETIME() WHERE id=@0 AND leaseId=@1 AND status='running'",
        [
          reviewId,
          leaseId,
          e instanceof ConflictException
            ? "SUBMISSION_SHA_CHANGED"
            : e instanceof CodeReviewAuthorityError
              ? 'AI_REVIEWER_UNAVAILABLE'
              : aiErrorCode(e),
        ],
      );
    }
  }
}
