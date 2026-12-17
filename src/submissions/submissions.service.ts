import { GithubEvidenceService, SubmissionSnapshot } from '../github/github-evidence.service';
import { assertTaskDependencies } from '../tasks/task-dependencies';
import { parseGithubSource } from '../github/github-security';
import { assertReviewerScope } from './submission-access';
import { ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { DataSource, EntityManager } from 'typeorm';
import { TasksService } from '../tasks/tasks.service';
import { Task } from '../tasks/entities/task.entity';
import { TaskStatusHistory } from '../tasks/entities/task-status-history.entity';
import { Assignment } from '../assignments/entities/assignment.entity';
import { AuditLog } from '../audit/entities/audit-log.entity';
import { ActivityEvent } from '../audit/entities/activity-event.entity';
import { presentActivity } from '../audit/activity-presentation';
import { notifyInTransaction } from '../common/utils/notify';
import { notifySubmissionReviewer } from './submission-notifications';
import { RequestPrincipal } from '../common/types/request-principal';
import { ActorContext } from '../users/users.service';
import { PermissionsService } from '../rbac/permissions.service';
import { ReviewSubmissionDto, SubmitTaskDto } from './submission.dto';
import { assertSubmissionOwner, scoreSubmission, validatePullRequestUrl } from './submission-policy';
import { ParticipationLedger } from '../participation/participation-ledger.service';
import { adjustedSubmissionScore } from '../participation/participation-policy';
import {cancelReviewJob,enqueueReviewJob} from '../code-review/code-review-job-state';
import { assertAcceptedCodeReview } from './submission-review-gate';
export interface Submission {
  id: string; taskId: string; internId: string; prUrl: string; summary: string;
  status: 'submitted' | 'approved' | 'rework' | 'withdrawn' | 'ai_rework'; score: number | null; rubricJson: string | null;
  rubricVersion: string; feedback: string | null; reviewerId: string | null;
  submittedAt: Date; reviewedAt: Date | null;
  baseScore?: number | null; latePenalty?: number | null; participationIncidentId?: string | null;
  headSha?: string; baseSha?: string; repositoryId?: string | number; sourceKind?: SubmissionSnapshot['sourceKind']; sourceRef?: string; pullNumber?: number | null;
}
@Injectable()
export class SubmissionsService {
  constructor(
    private readonly db: DataSource,
    private readonly tasks: TasksService,
    private readonly permissions: PermissionsService,
    private readonly github: GithubEvidenceService,
    private readonly participation: ParticipationLedger,
  ) {}
  async list(taskId: string, principal: RequestPrincipal): Promise<Submission[]> {
    await this.tasks.getOneDetailed(taskId, principal);
    return this.db.query('SELECT TOP (50) * FROM task_submissions WHERE taskId=@0 ORDER BY submittedAt DESC,id DESC', [taskId]);
  }
  private async lockedTask(em: EntityManager, id: string): Promise<Task> {
    const task = await em.getRepository(Task).findOne({ where: { id }, lock: { mode: 'pessimistic_write' } });
    if (!task || task.deletedAt) throw new NotFoundException('Task not found.');
    return task;
  }
  private async changeTask(em: EntityManager, task: Task, status: Task['status'], ctx: ActorContext, reason: string): Promise<void> {
    if (task.status === status) return;
    const fromStatus = task.status;
    task.status = status;
    if (status === 'done') task.progress = 100;
    await em.save(Task, task);
    await em.save(TaskStatusHistory, em.create(TaskStatusHistory, { taskId: task.id, fromStatus, toStatus: status, changedById: ctx.actorId, reason }));
  }
  private async record(em: EntityManager, ctx: ActorContext, id: string, action: string, detail: object): Promise<void> {
    await em.save(AuditLog, em.create(AuditLog, { actorId: ctx.actorId, action, targetType: 'task_submission', targetId: id, detail: JSON.stringify(detail), ip: ctx.ip ?? null, userAgent: ctx.userAgent ?? null }));
    await em.save(ActivityEvent, em.create(ActivityEvent, presentActivity({ actorId: ctx.actorId, module: 'tasks', action, targetType: 'task_submission', targetId: id, summary: action === 'submission.create' ? 'Đã nộp bài để giảng viên review' : 'Giảng viên đã review bài nộp' })));
  }
  async submit(taskId: string, dto: SubmitTaskDto, ctx: ActorContext): Promise<Submission> {
    const actorId = ctx.actorId;
    if (!actorId) throw new ForbiddenException('Authentication required.');
    await this.tasks.getOneDetailed(taskId, { userId: actorId, email: '' });
    const managedWorkflow = await this.github.isWorkflowTask(taskId);
    const prUrl = managedWorkflow ? parseGithubSource(dto.prUrl, dto.ref).url : validatePullRequestUrl(dto.prUrl);
    const snapshot = managedWorkflow ? await this.github.snapshot(taskId, actorId, prUrl, dto.ref) : null;
    return this.db.transaction(async em => {
      const task = await this.lockedTask(em, taskId);
      const active = await em.getRepository(Assignment).exists({ where: { internId: actorId, projectId: task.projectId, status: 'active' } });
      assertSubmissionOwner(task, actorId, active);
      await assertTaskDependencies(em, task);
      if (task.version !== dto.version) throw new ConflictException('Task changed. Reload before submitting.');
      const pending: Submission[] = await em.query("SELECT id FROM task_submissions WHERE taskId=@0 AND status='submitted'", [taskId]);
      if (pending.length) throw new ConflictException('A submission is already waiting for review.');
      const id = randomUUID();
      await em.query("INSERT INTO task_submissions(id,taskId,internId,prUrl,summary,status) VALUES(@0,@1,@2,@3,@4,'submitted')", [id, taskId, ctx.actorId, prUrl, dto.summary]);
      if (snapshot) await em.query('UPDATE task_submissions SET headSha=@1,baseSha=@2,repositoryId=@3,sourceKind=@4,sourceRef=@5,pullNumber=@6 WHERE id=@0', [id, snapshot.headSha, snapshot.baseSha, snapshot.repositoryId, snapshot.sourceKind, snapshot.sourceRef, snapshot.pullNumber]);
      await this.changeTask(em, task, 'review', ctx, 'Đã nộp code để AI và giảng viên review');
      if(snapshot)await enqueueReviewJob(em,id,actorId);
      await this.record(em, ctx, id, 'submission.create', { taskId, prUrl });
      await notifySubmissionReviewer(em, task.id, { type: 'task.submitted', title: `Sinh viên đã nộp bài: ${task.code}`, body: dto.summary.slice(0, 1000) });
      const rows: Submission[] = await em.query('SELECT * FROM task_submissions WHERE id=@0', [id]);
      return rows[0];
    });
  }
  /**
   * P0 BE-004: reviewer must manage the task's scope — the project's managing
   * mentor (claimed) for the project, plus session ownership when the task sits
   * in a session sprint. Mirrors the sprint write rule (assertSprintManaged);
   * admin bypasses. Checked BEFORE state early-returns so foreign reviewers
   * learn nothing about review state.
   */
  async withdraw(id: string, ctx: ActorContext): Promise<Submission> {
    if (!ctx.actorId) throw new ForbiddenException('Authentication required.');
    return this.db.transaction(async em => {
      const rows: Submission[] = await em.query('SELECT * FROM task_submissions WHERE id=@0', [id]);
      if (!rows.length || rows[0].internId.toLowerCase() !== ctx.actorId!.toLowerCase()) throw new NotFoundException('Submission not found.');
      const task = await this.lockedTask(em, rows[0].taskId);
      const current: Submission[] = await em.query('SELECT * FROM task_submissions WITH(UPDLOCK,HOLDLOCK) WHERE id=@0', [id]);
      if (current[0].status !== 'submitted' || task.assigneeId?.toLowerCase() !== ctx.actorId!.toLowerCase()) throw new ConflictException('Only your current pending submission can be withdrawn.');
      const activeReviews:Array<{id:string}>=await em.query("SELECT id FROM submission_code_reviews WHERE submissionId=@0 AND status IN('queued','waiting_ai','running')",[id]);
      for(const review of activeReviews)await cancelReviewJob(em,review.id,ctx.actorId!,'REVIEW_SUBMISSION_WITHDRAWN');
      await em.query("UPDATE task_submissions SET status='withdrawn' WHERE id=@0", [id]);
      await this.changeTask(em, task, 'doing', ctx, 'Sinh viên rút bài để cập nhật code');
      await this.record(em, ctx, id, 'submission.withdraw', { headSha: current[0].headSha });
      return { ...current[0], status: 'withdrawn' };
    });
  }
  async review(id: string, dto: ReviewSubmissionDto, ctx: ActorContext): Promise<Submission> {
    const baseScore = scoreSubmission(dto.rubric);
    if (!ctx.actorId) throw new ForbiddenException('Authentication required.');
    const before: Submission[] = await this.db.query('SELECT * FROM task_submissions WHERE id=@0', [id]);
    if (!before.length) throw new NotFoundException('Submission not found.');
    const visible = await this.tasks.getOneDetailed(before[0].taskId, { userId: ctx.actorId, email: '' });
    await assertReviewerScope(this.db, this.permissions, visible, ctx.actorId);
    if (before[0].headSha) await this.github.assertFresh(before[0].taskId, before[0] as SubmissionSnapshot);
    return this.db.transaction(async em => {
      await this.participation.lockScope(em, before[0].taskId);
      const found: Submission[] = await em.query('SELECT * FROM task_submissions WHERE id=@0', [id]);
      if (!found.length) throw new NotFoundException('Submission not found.');
      const task = await this.lockedTask(em, found[0].taskId);
      const rows: Submission[] = await em.query('SELECT * FROM task_submissions WITH(UPDLOCK,ROWLOCK) WHERE id=@0', [id]);
      const item = rows[0];
      if (item.internId === ctx.actorId) throw new ForbiddenException('You cannot review your own submission.');
      if (!ctx.actorId) throw new ForbiddenException('Authentication required.');
      await assertReviewerScope(em, this.permissions, task, ctx.actorId);
      if (item.status !== 'submitted') return item;
      if (task.assigneeId !== item.internId || task.status !== 'review' || task.version !== dto.taskVersion) throw new ConflictException('Task changed. Reload before reviewing.');
      const [activeReview]=await em.query("SELECT id FROM submission_code_reviews WHERE submissionId=@0 AND status IN('queued','waiting_ai','running')",[id]);
      if(activeReview)throw new ConflictException('Chờ AI và kiểm thử đề xuất đạt trước khi giảng viên đánh giá.');
      if (!item.headSha || item.headSha !== before[0].headSha) throw new ConflictException({ code: 'AI_REVIEW_REQUIRED', message: 'Cần bằng chứng commit hiện tại và kết quả AI đề xuất đạt trước khi giảng viên đánh giá.' });
      const [acceptedReview]: Array<{ id: string; status: string; headSha: string }> = await em.query('SELECT TOP(1) id,status,headSha FROM submission_code_reviews WITH(UPDLOCK,HOLDLOCK) WHERE submissionId=@0 ORDER BY createdAt DESC,id DESC', [id]);
      assertAcceptedCodeReview(item.headSha, acceptedReview);
      const incident = await this.participation.synchronize(em, task.id);
      const adjustment = adjustedSubmissionScore(baseScore, incident?.status === 'active' ? Number(incident.points) : 0);
      if (adjustment.latePenalty > 0 && dto.confirmedLatePenalty !== adjustment.latePenalty) throw new ConflictException({ code: 'PARTICIPATION_PENALTY_CONFIRM_REQUIRED', message: 'Xem điểm rubric gốc và điểm trừ do nộp trễ trước khi xác nhận.', details: { ...adjustment, incidentId: incident?.id, policyVersion: incident?.policyVersion, deadlineVersion: incident?.deadlineVersion } });
      const score = adjustment.score;
      const status = score >= 70 ? 'approved' : 'rework';
      await em.query('UPDATE task_submissions SET status=@1,score=@2,rubricJson=@3,feedback=@4,reviewerId=@5,reviewedAt=SYSUTCDATETIME(),baseScore=@6,latePenalty=@7,participationIncidentId=@8 WHERE id=@0', [id, status, score, JSON.stringify(dto.rubric), dto.feedback, ctx.actorId, baseScore, adjustment.latePenalty, incident?.id ?? null]);
      await this.changeTask(em, task, status === 'approved' ? 'done' : 'doing', ctx, `${status}: ${score}/100; ${dto.feedback}`.slice(0, 512));
      await this.record(em, ctx, id, 'submission.review', { taskId: task.id, status, score, baseScore, latePenalty: adjustment.latePenalty, participationIncidentId: incident?.id ?? null, rubricVersion: 'task-review-v1', rubric: dto.rubric, headSha: item.headSha, acceptedAiReviewId: acceptedReview.id });
      await notifyInTransaction(em, [item.internId], {
        category: 'task', type: `task.reviewed.${status}`,
        title: status === 'approved' ? `Đã duyệt bài: ${task.code}` : `Cần làm lại: ${task.code}`,
        body: `Kết quả: ${status === 'approved' ? 'Giảng viên đã duyệt' : 'Giảng viên yêu cầu sửa'}\nĐiểm chính thức: ${score}/100${adjustment.latePenalty ? ` (rubric ${baseScore}, trừ trễ hạn ${adjustment.latePenalty})` : ''}\nNhận xét:\n${dto.feedback}\nBước tiếp theo: ${status === 'approved' ? 'Bài nộp đã được xác nhận. Tiếp tục nhiệm vụ tiếp theo trong kế hoạch.' : 'Đọc nhận xét, sửa code, kiểm thử và nộp lại để AI đánh giá.'}`, linkUrl: `/intern/work/${task.id}`,
      });
      const result: Submission[] = await em.query('SELECT * FROM task_submissions WHERE id=@0', [id]);
      return result[0];
    });
  }
}
