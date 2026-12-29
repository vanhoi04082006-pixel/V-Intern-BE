import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from "@nestjs/common";
import { randomUUID } from "crypto";
import { DataSource, type EntityManager } from "typeorm";
import { PermissionsService } from "../rbac/permissions.service";
import { GithubAuthService } from "./github-auth.service";
import { GithubApiError, GithubClient } from "./github-client";
import { GithubWebhookService } from './github-webhook.service';
import { GithubRepositoryAccountService } from './github-repository-account.service';
import { GithubInvitationsService } from './github-invitations.service';
import { beginRepositoryCreation,confirmRepositoryCreation,failRepositoryCreation,recoverRepositoryCreation,repositoryCreationErrorCode } from './repository-creation-state';

function slug(value: string, fallback: string, max: number) {
  return value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[đĐ]/g, 'd').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, max).replace(/-+$/g, '') || fallback;
}

export interface SessionRepository {
  sessionId: string;
  ownerUserId: string;
  githubOwnerId: string | number;
  ownerLogin: string;
  repoName: string;
  repoId: string | number | null;
  htmlUrl: string | null;
  defaultBranch: string | null;
  status: "provisioning" | "ready" | "failed";
  leaseId: string;
  updatedAt: Date;
  errorCode: string | null;
  creationState?:string;
  creationRetryCount?:number;
  nextCreationAttemptAt?:Date|null;
  webhookStatus?: string;
  webhookUpdatedAt?: Date | null;
  webhookErrorCode?: string | null;
}
interface RemoteRepo {
  id: number;
  name: string;
  owner: { id: number; login: string };
  html_url: string;
  default_branch: string;
  private: boolean;
  description: string | null;
}
interface DeliveryTask {
  id: string; code: string; title: string; status: string; assignee: string | null;
  templateCode: string | null;
  submissionStatus: string | null; repositoryId: string | number | null; headSha: string | null; pullNumber: number | null;
}
type MergeState = 'no-pull-request' | 'updated' | 'conflict' | 'checking' | 'open' | 'closed' | 'merged' | 'different-branch' | 'unavailable';
type CheckState = 'none' | 'passing' | 'failed' | 'pending' | 'unavailable';
type GithubCheckRuns = { total_count: number; check_runs: Array<{ status: string; conclusion: string | null }> };
export interface HandoverReceipt { commitSha: string; evidence: string; confirmedAt: Date }
const shaPattern = /^[a-f0-9]{40}$/i;
const taskVersions = (tasks: DeliveryTask[]) => JSON.stringify(tasks.map(task => [
  task.id, task.status, task.submissionStatus, task.repositoryId, task.headSha, task.pullNumber,
]).sort((left, right) => String(left[0]).localeCompare(String(right[0]))));
@Injectable()
export class GithubRepositoriesService {
  constructor(
    private readonly db: DataSource,
    private readonly auth: GithubAuthService,
    private readonly client: GithubClient,
    private readonly permissions: PermissionsService,
    private readonly webhooks: GithubWebhookService,
    private readonly account: GithubRepositoryAccountService,
    private readonly invitations: GithubInvitationsService,
  ) {}
  async read(sessionId: string): Promise<SessionRepository | null> {
    return (
      (
        await this.db.query(
          "SELECT * FROM session_repositories WHERE sessionId=@0",
          [sessionId],
        )
      )[0] ?? null
    );
  }
  private async access(sessionId: string, actorId: string, manage = false) {
    const rows: Array<{
      id: string;
      code: string;
      leadInstructorId: string | null;
      status: string;
      name?: string;
      startDate?: Date;
      projectName?: string;
    }> = await this.db.query(
      `SELECT se.id,se.code,se.name,se.startDate,se.leadInstructorId,se.status,
        (SELECT TOP(1) p.name FROM template_runs tr JOIN projects p ON p.id=tr.projectId WHERE tr.sessionId=se.id ORDER BY tr.createdAt) AS projectName
        FROM internship_sessions se WHERE se.id=@0`,
      [sessionId],
    );
    const session = rows[0];
    if (!session) throw new NotFoundException("Không tìm thấy phiên.");
    if (session.leadInstructorId?.toLowerCase() === actorId.toLowerCase())
      return session;
    if (await this.permissions.hasRole(actorId, "admin")) return session;
    if (!manage) {
      const member = await this.db.query(
        `SELECT sessionId FROM session_instructors WHERE sessionId=@0 AND instructorId=@1
        UNION ALL SELECT sessionId FROM session_members WHERE sessionId=@0 AND userId=@1
        UNION ALL SELECT sessionId FROM assignments WHERE sessionId=@0 AND internId=@1 AND status IN ('active','completed')`,
        [sessionId, actorId],
      );
      if (member.length) return session;
    }
    throw new ForbiddenException(
      "Chỉ Admin hoặc giảng viên chủ trì có quyền đồng bộ repository của phiên.",
    );
  }
  async status(sessionId: string, actorId: string) {
    const session = await this.access(sessionId, actorId);
    const canManage = session.leadInstructorId?.toLowerCase() === actorId.toLowerCase() || await this.permissions.hasRole(actorId, 'admin');
    const row = await this.read(sessionId);
    const members: Array<{ userId: string; status: string }> =
      await this.db.query(
        `SELECT m.userId,u.displayName,m.status,m.login,m.invitationId,m.invitedAt,m.expiresAt,m.acceptedAt,m.lastCheckedAt,m.errorCode
        FROM session_repo_members m JOIN users u ON u.id=m.userId WHERE m.sessionId=@0 AND (@1=1 OR m.userId=@2)`,
        [sessionId, canManage ? 1 : 0, actorId],
      );
    return {
      repository: row
        ? {
            owner: row.ownerLogin,
            name: row.repoName,
            url: row.htmlUrl,
            status: row.status,
            errorCode: row.errorCode,
            updatedAt: row.updatedAt,
            webhookStatus: row.webhookStatus ?? 'not_configured',
            webhookUpdatedAt: row.webhookUpdatedAt ?? null,
            webhookErrorCode: row.webhookErrorCode ?? null,
          }
        : null,
      members,
      canManage,
    };
  }

  private async deliveryTasks(sessionId: string, database: DataSource | EntityManager = this.db): Promise<DeliveryTask[]> {
    return database.query(
      `SELECT t.id,t.code,t.title,t.status,u.displayName assignee,pt.code templateCode,s.status submissionStatus,s.repositoryId,s.headSha,s.pullNumber
        FROM tasks t JOIN sprints sp ON sp.id=t.sprintId AND sp.projectId=t.projectId
        LEFT JOIN users u ON u.id=t.assigneeId
        LEFT JOIN template_runs tr ON tr.sessionId=sp.sessionId AND tr.projectId=t.projectId
        LEFT JOIN project_templates pt ON pt.id=tr.templateId
        OUTER APPLY(SELECT TOP(1) sub.status,sub.repositoryId,sub.headSha,sub.pullNumber
          FROM task_submissions sub WHERE sub.taskId=t.id ORDER BY sub.submittedAt DESC,sub.id DESC) s
        WHERE sp.sessionId=@0 AND t.deletedAt IS NULL ORDER BY sp.startDate,t.code`, [sessionId],
    );
  }

  private async commitChecks(repoEndpoint: string, sha: string, token: string): Promise<CheckState> {
    try {
      const result = await this.client.call<GithubCheckRuns>(`${repoEndpoint}/commits/${sha}/check-runs?per_page=100&filter=latest`, token);
      const checks = result.check_runs;
      if (checks.some(check => ['failure', 'cancelled', 'timed_out', 'action_required', 'startup_failure', 'stale'].includes(check.conclusion ?? ''))) return 'failed';
      if (checks.some(check => check.status !== 'completed')) return 'pending';
      if (result.total_count !== checks.length || checks.some(check => !['success', 'neutral', 'skipped'].includes(check.conclusion ?? ''))) return 'unavailable';
      return checks.some(check => check.conclusion === 'success') ? 'passing' : 'none';
    } catch {
      return 'unavailable';
    }
  }

  async delivery(sessionId: string, actorId: string, full = false) {
    await this.access(sessionId, actorId, full);
    const [repository, tasks, receipts] = await Promise.all([
      this.read(sessionId), this.deliveryTasks(sessionId),
      this.db.query('SELECT TOP(1) commitSha,evidence,confirmedAt FROM session_product_handovers WHERE sessionId=@0 ORDER BY confirmedAt DESC,id DESC', [sessionId]) as Promise<HandoverReceipt[]>,
    ]);
    const total = tasks.length;
    const completed = tasks.filter(task => task.status === 'done' && task.submissionStatus === 'approved').length;
    const receipt = receipts[0] ?? null;
    const branchName = repository?.defaultBranch ?? null;
    const taskContracts = tasks.map(task => ({ id: task.id, code: task.code, title: task.title, templateCode: task.templateCode }));
    if (!repository || repository.status !== 'ready' || !repository.repoId || !branchName) {
      return { branchName, protected: null, headSha: null, integrationChecks: 'none' as const, total, completed, inspectionComplete: false, pullRequests: [], receipt, taskContracts, taskVersions: undefined };
    }
    const base = `/repos/${encodeURIComponent(repository.ownerLogin)}/${encodeURIComponent(repository.repoName)}`;
    const branchEndpoint = `${base}/branches/${encodeURIComponent(branchName)}`;
    const { token } = await this.auth.token(repository.ownerUserId);
    const remote = await this.client.call<RemoteRepo>(base, token);
    if (String(remote.id) !== String(repository.repoId) || remote.default_branch !== branchName) throw new ConflictException('Kho hoặc nhánh mặc định đã thay đổi. Hãy đối chiếu cấu hình phiên.');
    const branch = await this.client.call<{ protected: boolean; commit: { sha: string } }>(branchEndpoint, token);
    if (!shaPattern.test(branch.commit.sha)) throw new ServiceUnavailableException('Chưa đọc được phiên bản hiện tại trên GitHub.');
    // UI reads a bounded batch and says when more remain. Final verification covers every task.
    const visible = full ? tasks : tasks.slice(0, 30);
    const pullRequests = [];
    for (const task of visible) {
      let state: MergeState = 'no-pull-request';
      let checks: CheckState = 'none';
      let conflicts = false;
      if (Number.isSafeInteger(task.pullNumber) && task.pullNumber! > 0 && String(task.repositoryId) === String(repository.repoId)) {
        try {
          const pull = await this.client.call<{ state: string; merged: boolean; mergeable: boolean | null; merge_commit_sha: string | null; base: { ref: string }; head: { sha: string } }>(`${base}/pulls/${task.pullNumber}`, token);
          conflicts = pull.base.ref === branchName && pull.state === 'open' && pull.mergeable === false;
          if (pull.base.ref !== branchName) state = 'different-branch';
          else if (pull.head.sha.toLowerCase() !== task.headSha?.toLowerCase()) state = 'updated';
          else if (pull.merged && pull.merge_commit_sha && shaPattern.test(pull.merge_commit_sha)) {
            if (!full) state = 'merged';
            else {
              const reach = await this.client.call<{ status: string }>(`${base}/compare/${pull.merge_commit_sha}...${branch.commit.sha}?per_page=1`, token);
              state = ['identical', 'ahead'].includes(reach.status) ? 'merged' : 'closed';
            }
          } else if (pull.state !== 'open') state = 'closed';
          else state = pull.mergeable === false ? 'conflict' : pull.mergeable === null ? 'checking' : 'open';
          if (!full && state === 'open' && shaPattern.test(pull.head.sha)) {
            checks = await this.commitChecks(base, pull.head.sha, token);
          }
        } catch {
          state = 'unavailable';
        }
      }
      pullRequests.push({ taskId: task.id, code: task.code, title: task.title, assignee: task.assignee, state, checks, conflicts,
        number: task.pullNumber, url: task.pullNumber && state !== 'no-pull-request' ? `https://github.com/${encodeURIComponent(repository.ownerLogin)}/${encodeURIComponent(repository.repoName)}/pull/${task.pullNumber}` : null });
    }
    const integrationChecks = await this.commitChecks(base, branch.commit.sha, token);
    if (full) {
      const current = await this.client.call<{ commit: { sha: string } }>(branchEndpoint, token);
      if (current.commit.sha !== branch.commit.sha) throw new ConflictException('Nhánh chính vừa thay đổi. Hãy kiểm thử bản mới và xác nhận lại.');
    }
    return { branchName, protected: branch.protected, headSha: branch.commit.sha, integrationChecks, total, completed, inspectionComplete: visible.length === total, pullRequests, receipt, taskContracts,
      ...(full && { taskVersions: taskVersions(tasks) }) };
  }

  async confirmDelivery(sessionId: string, actorId: string, expectedSha: string, evidence: string) {
    const detail = await this.delivery(sessionId, actorId, true);
    if (detail.headSha?.toLowerCase() !== expectedSha.toLowerCase()) throw new ConflictException('Commit bàn giao đã thay đổi. Hãy kiểm thử bản hiện tại.');
    if (!detail.total || detail.completed !== detail.total || !detail.inspectionComplete || detail.pullRequests.some(pr => pr.state !== 'merged')) {
      throw new ConflictException('Cần duyệt xong mọi nhiệm vụ và ghép đúng phiên bản của tất cả PR vào nhánh mặc định.');
    }
    if (new Set(detail.pullRequests.map(pr => pr.number)).size !== detail.total) throw new ConflictException('Mỗi nhiệm vụ cần một PR riêng.');
    if (detail.integrationChecks === 'failed') throw new ConflictException('Kiểm tra trên commit bàn giao có lỗi. Hãy sửa và chạy lại trên nhánh mặc định.');
    if (detail.integrationChecks === 'pending' || detail.integrationChecks === 'unavailable') {
      throw new ConflictException('Chưa xác nhận được kết quả kiểm tra trên commit bàn giao. Hãy kiểm tra lại GitHub.');
    }
    return this.db.transaction(async em => {
      await em.query('SELECT id FROM internship_sessions WITH(UPDLOCK,HOLDLOCK) WHERE id=@0', [sessionId]);
      // Recheck local state under the session lock before recording evidence for the inspected commit.
      if (taskVersions(await this.deliveryTasks(sessionId, em)) !== detail.taskVersions) throw new ConflictException('Nhiệm vụ hoặc phiên bản đã duyệt vừa thay đổi.');
      const [existing] = await em.query('SELECT commitSha,evidence,confirmedAt FROM session_product_handovers WHERE sessionId=@0 AND commitSha=@1', [sessionId, expectedSha.toLowerCase()]);
      if (existing) return existing as HandoverReceipt;
      const [receipt] = await em.query(`INSERT INTO session_product_handovers(sessionId,commitSha,evidence,confirmedById)
        OUTPUT inserted.commitSha,inserted.evidence,inserted.confirmedAt VALUES(@0,@1,@2,@3)`, [sessionId, expectedSha.toLowerCase(), evidence.trim(), actorId]);
      return receipt as HandoverReceipt;
    });
  }
  async provision(sessionId: string, actorId: string) {
    const session = await this.access(sessionId, actorId, true);
    if (session.status !== "active")
      throw new ConflictException("Khởi động phiên trước khi tạo repository.");
    const existing = await this.read(sessionId);
    if (existing && existing.ownerUserId.toLowerCase() !== session.leadInstructorId?.toLowerCase() && !(await this.permissions.hasRole(existing.ownerUserId, 'admin')))
      throw new ConflictException('Chủ sở hữu repository cũ không còn được ủy quyền. Admin cần đối chiếu.');
    const credentials = existing
      ? { userId: existing.ownerUserId, ...await this.auth.token(existing.ownerUserId) }
      : await this.account.credentials();
    if (
      !credentials.connection.scopes
        .split(/[ ,]+/)
        .some((s) => s === "public_repo" || s === "repo")
    )
      throw new ServiceUnavailableException({
        code: "GITHUB_REPOSITORY_SCOPE_REQUIRED",
        message: "Kết nối GitHub cần quyền tạo repository public.",
      });
    const leaseId = randomUUID(),
      date = session.startDate ? new Date(session.startDate).toISOString().slice(0, 10).replace(/-/g, '') : 'session',
      repoName = existing?.repoName ?? `vintern-${slug(session.projectName ?? '', 'project', 24)}-${slug(session.name ?? session.code, 'session', 28)}-${date}-${sessionId.slice(0, 8).toLowerCase()}`;
    const claimed = await this.db.transaction(async (em) => {
      const rows: Array<SessionRepository&{leaseActive:number}> = await em.query(
        "SELECT *,CASE WHEN updatedAt>DATEADD(minute,-3,SYSUTCDATETIME()) THEN 1 ELSE 0 END leaseActive FROM session_repositories WITH(UPDLOCK,HOLDLOCK) WHERE sessionId=@0",
        [sessionId],
      );
      const row = rows[0];
      if (row && row.ownerUserId.toLowerCase() !== credentials.userId.toLowerCase())
        throw new ConflictException(
          "Chủ sở hữu phiên đã thay đổi; cần quản lý việc chuyển repository riêng.",
        );
      if (
        row &&
        String(row.githubOwnerId) !==
          String(credentials.connection.githubUserId)
      )
        throw new ConflictException(
          "Tài khoản GitHub chủ sở hữu đã thay đổi; cần đối chiếu repo cũ trước khi tạo lại.",
        );
      if (row?.status === "ready") return false;
      if (
        row?.status === "provisioning" &&
        row.leaseActive===1
      )
        return false;
      if (row){
        await recoverRepositoryCreation(em,sessionId);
        await em.query(
          "UPDATE session_repositories SET status='provisioning',leaseId=@1,errorCode=NULL,updatedAt=SYSUTCDATETIME() WHERE sessionId=@0",
          [sessionId, leaseId],
        );
      }
      else
        await em.query(
          "INSERT INTO session_repositories(sessionId,ownerUserId,ownerLogin,repoName,status,leaseId,githubOwnerId,creationState) VALUES(@0,@1,@2,@3,'provisioning',@4,@5,'unattempted')",
          [
            sessionId,
            credentials.userId,
            credentials.connection.login,
            repoName,
            leaseId,
            credentials.connection.githubUserId,
          ],
        );
      return true;
    });
    if (claimed) {
      let dispatchedAttemptId:string|undefined;
      try {
        const current = await this.client.call<{ id: number; login: string }>(
          "/user",
          credentials.token,
        );
        if (String(current.id) !== String(credentials.connection.githubUserId))
          throw new ForbiddenException("Danh tính GitHub đã thay đổi.");
        const marker = `V-INTERN session ${sessionId.toLowerCase()}`;
        let remote: RemoteRepo;
        try {
          remote = await this.client.call<RemoteRepo>(
            `/repos/${encodeURIComponent(current.login)}/${encodeURIComponent(repoName)}`,
            credentials.token,
          );
        } catch (e) {
          if (!(e instanceof GithubApiError) || e.upstreamStatus !== 404)
            throw e;
          // External readback can outlive a role, owner token or session-lead change.
          await this.access(sessionId,actorId,true);
          const [activeActor]=await this.db.query("SELECT id FROM users WHERE id=@0 AND status='active'",[actorId]);
          if(!activeActor)throw new ForbiddenException('Tài khoản thực hiện đã ngừng hoạt động.');
          const freshCredentials=await this.auth.token(credentials.userId);
          if(freshCredentials.token!==credentials.token||String(freshCredentials.connection.githubUserId)!==String(current.id))throw new ConflictException({code:'GITHUB_PROVISION_CONTEXT_CHANGED',message:'Repository owner credentials changed during readback.'});
          dispatchedAttemptId=await beginRepositoryCreation(this.db,sessionId,leaseId,actorId);
          remote = await this.client.call<RemoteRepo>(
            "/user/repos",
            credentials.token,
            "POST",
            {
              name: repoName,
              private: false,
              description: marker,
              auto_init: true,
            },
            [201],
          );
        }
        if (
          !Number.isSafeInteger(remote.id) ||
          remote.private ||
          remote.owner.id !== current.id ||
          remote.description !== marker ||
          remote.name !== repoName
        )
          throw new ConflictException(
            "Tên repository đã có hoặc không khớp phiên; hệ thống không tự nhận repo khác.",
          );
        await confirmRepositoryCreation(this.db,sessionId,leaseId,remote);
      } catch (e) {
        const creationCode=dispatchedAttemptId?await failRepositoryCreation(this.db,sessionId,leaseId,dispatchedAttemptId,e):null;
        await this.db.query(
          "UPDATE session_repositories SET status='failed',errorCode=@2,updatedAt=SYSUTCDATETIME() WHERE sessionId=@0 AND leaseId=@1",
          [
            sessionId,
            leaseId,
            creationCode??repositoryCreationErrorCode(e),
          ],
        );
      }
    }
    if ((await this.read(sessionId))?.status === "ready") {
      await this.invite(sessionId, actorId);
      const repository = await this.read(sessionId);
      await this.webhooks.register(sessionId, repository!.ownerUserId);
    }
    return this.status(sessionId, actorId);
  }
  async configureWebhook(sessionId: string, actorId: string) {
    const session = await this.access(sessionId, actorId, true);
    const repo = await this.read(sessionId);
    if (!repo || !(repo.ownerUserId.toLowerCase() === session.leadInstructorId?.toLowerCase() || await this.permissions.hasRole(repo.ownerUserId, 'admin')))
      throw new ForbiddenException('Chủ repository không còn được ủy quyền.');
    await this.webhooks.register(sessionId, repo.ownerUserId, true);
    return this.status(sessionId, actorId);
  }
  private async invitationAccess(sessionId: string, actorId: string, manage: boolean) {
    const session = await this.access(sessionId, actorId, manage);
    const repo = await this.read(sessionId);
    if (!repo || repo.status !== "ready" || !repo.repoId)
      throw new ConflictException("Repository chưa sẵn sàng.");
    if (repo.ownerUserId.toLowerCase() !== session.leadInstructorId?.toLowerCase() && !(await this.permissions.hasRole(repo.ownerUserId, 'admin')))
      throw new ForbiddenException(
        "Chủ sở hữu repository khác chủ trì phiên hiện tại.",
      );
    const { token, connection } = await this.auth.token(repo.ownerUserId);
    if (String(repo.githubOwnerId) !== String(connection.githubUserId))
      throw new ConflictException("Danh tính GitHub chủ sở hữu đã thay đổi.");
    const [currentOwner, remote] = await Promise.all([
      this.client.call<{ id: number; login: string }>("/user", token),
      this.client.call<RemoteRepo>(
        `/repos/${encodeURIComponent(repo.ownerLogin)}/${encodeURIComponent(repo.repoName)}`,
        token,
      ),
    ]);
    if (
      String(currentOwner.id) !== String(repo.githubOwnerId) ||
      String(remote.id) !== String(repo.repoId) ||
      String(remote.owner.id) !== String(repo.githubOwnerId) ||
      remote.private
    )
      throw new ForbiddenException(
        "Repository hoặc danh tính GitHub không còn khớp quyền đã cấp.",
      );
    return { repo, token };
  }
  async invite(sessionId: string, actorId: string, force = false, targetId?: string) {
    const { repo, token } = await this.invitationAccess(sessionId, actorId, true);
    return this.invitations.sync(repo, token, actorId, force, targetId);
  }
  async reconcile(sessionId: string, actorId: string) {
    const { repo, token } = await this.invitationAccess(sessionId, actorId, false);
    await this.invitations.sync(repo, token, actorId, false, actorId, true);
    return this.status(sessionId, actorId);
  }
}
