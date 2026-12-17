import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { createHash, randomInt, randomUUID } from "node:crypto";
import { DataSource, QueryFailedError } from "typeorm";
import {
  aiErrorCode,
  AiProviderTimeoutError,
  isRetryableAiError,
} from "../ai/ai-errors";
import { AgentRuntimeError } from "../agents/contracts/agent-errors";
import { validateCvFacts, validateRoleMatch } from "./application-policy";
import { ApplicationsService, CandidateApplication } from "./applications.service";
import { IntakeAgents } from "./intake-agents.service";
import { InterviewBookingsService } from "./interview-bookings.service";
import { CvScreeningService } from "./cv-screening.service";
import { OllamaAvailability } from '../ai/providers/ollama-availability';
import { recordCvProcessing } from './cv-processing-journal';
import { retryCvProcessing } from './cv-processing-commands';
import { DomainWorkers } from '../operations/domain-workers.service';
import { CV_PRIORITY_ORDER } from './cv-priority.policy';

const maxWorkerAttempts = 3;
const technicalFailureMessage =
  "Hệ thống chưa xử lý xong CV do lỗi kỹ thuật. Hồ sơ sẽ cần được xử lý lại.";

type ClaimedApplication = CandidateApplication & {
  factsJson: string | null;
  matchJson: string | null;
  matchContextHash: string | null;
  processingAttempt: number;
  workerAttempts: number;
  priorWorkerAttempts: number;
  priorLeaseToken: string | null;
};

function readCheckpoint<T>(json: string | null, validate: (value: unknown) => T): T | null {
  if (!json) return null;
  try {
    return validate(JSON.parse(json));
  } catch {
    return null;
  }
}

function isTransientSqlError(error: unknown) {
  if (!(error instanceof QueryFailedError)) return false;
  const driver = error.driverError as { number?: number; code?: string };
  return [1205, 1222].includes(driver.number ?? 0) ||
    ["ETIMEOUT", "ESOCKET", "ECONNRESET", "ENOTOPEN", "ECONNCLOSED"].includes(driver.code ?? "");
}

@Injectable()
export class ApplicationWorkflow
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private timer?: ReturnType<typeof setInterval>;
  private running = 0;
  private readonly logger = new Logger(ApplicationWorkflow.name);
  private availability?: OllamaAvailability;
  private stopping = false;
  constructor(
    private readonly db: DataSource,
    private readonly config: ConfigService,
    private readonly apps: ApplicationsService,
    private readonly agents: IntakeAgents,
    private readonly bookings: InterviewBookingsService,
    private readonly screening?: CvScreeningService,
    private readonly workers: DomainWorkers = new DomainWorkers(db, config),
  ) {
    this.workers.register('cv', this.config.get('NODE_ENV')!=='test' && this.config.get('APPLICATION_WORKER_ENABLED', 'false') === 'true', this.parallelism());
  }
  onApplicationBootstrap() {
    if (
      this.config.get("APPLICATION_WORKER_ENABLED", "false") !== "true" ||
      this.config.get("NODE_ENV") === "test"
    )
      return;
    const intervalMs = Number(
      this.config.get("APPLICATION_WORKER_INTERVAL_MS", "10000"),
    );
    this.timer = setInterval(
      () =>
        void Promise.resolve().then(()=>Promise.all(Array.from({length:this.parallelism()},()=>this.tick()))).catch((error) =>
          this.logger.error(
            "APPLICATION_WORKER_FAILED " + (isTransientSqlError(error) ? 'APPLICATION_SQL_TRANSIENT' : aiErrorCode(error)),
          ),
        ),
      Number.isFinite(intervalMs) && intervalMs >= 500 ? intervalMs : 10000,
    );
    this.timer.unref();
  }
  async onModuleDestroy() {
    this.stopping = true;
    this.workers.observe('cv', this.running, true);
    if (this.timer) clearInterval(this.timer);
    // Keep leases alive during bounded graceful drain; SQL fencing handles crash recovery.
    const deadline=Date.now()+25000;
    while(this.running>0 && Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,100));
  }
  private parallelism(){const value=Number(this.config.get('APPLICATION_WORKER_CONCURRENCY',1));if(!Number.isSafeInteger(value)||value<1||value>8)throw Error('Invalid APPLICATION_WORKER_CONCURRENCY');return value;}
  async retry(actor: string, roundId: string, id: string) {
    await this.apps.staffApplication(actor, roundId, id);
    return this.db.transaction(async em=>{
      const queued=await retryCvProcessing(em,id);
      if(queued){
        await recordCvProcessing(em,id,'staff_retry','queued',actor);
        await em.query("INSERT INTO audit_logs(actorId,action,targetType,targetId,detail) VALUES(@0,'cv.processing.retry','cv_application',@1,N'{\"source\":\"recruitment-workflow\"}')",[actor,id]);
      }
      return {queued};
    });
  }
  async tick() {
    if (this.stopping || this.running>=this.parallelism()) return 0;
    this.running++;
    this.workers.observe('cv', this.running, false, true);
    const lease = randomUUID();
    let heartbeat: ReturnType<typeof setInterval> | undefined;
    try {
      if (!await this.workers.canPoll('cv')) return 0;
      this.availability ??= new OllamaAvailability(this.config);
      if(!await this.availability.available(false,['cv-analyst','cv-analysis','role-matcher','cv-role-match','interview-coordinator','interview-coordination'])){
        await this.db.transaction(async em=>{
          const changed=await em.query("UPDATE TOP(100) cv_applications SET lastCode='WAITING_FOR_AI' OUTPUT inserted.id WHERE status='queued' AND verifiedAt IS NOT NULL AND (lastCode IS NULL OR lastCode<>'WAITING_FOR_AI')");
          for(const row of changed)await recordCvProcessing(em,row.id,'ai_unavailable','waiting_for_ai');
        });
        return 0;
      }
      const app = await this.db.transaction(async em=>{
       if (!await this.workers.beforeClaim(em, 'cv')) return undefined;
       const [claimed]: ClaimedApplication[] = await em.query(
        `;WITH due AS(
          SELECT TOP(1) * FROM cv_applications WITH(UPDLOCK,ROWLOCK)
          WHERE verifiedAt IS NOT NULL
          AND (status='queued' OR status='analyzing' AND (leaseUntil IS NULL OR leaseUntil<=SYSUTCDATETIME()))
          ORDER BY ${CV_PRIORITY_ORDER}
        )
        UPDATE due SET status='analyzing',lastCode=NULL,leaseToken=@0,leaseUntil=DATEADD(second,90,SYSUTCDATETIME()),
          workerAttempts=CASE WHEN workerAttempts<@1 THEN workerAttempts+1 ELSE workerAttempts END,
          processingAttempt=processingAttempt+1,updatedAt=SYSUTCDATETIME()
        OUTPUT inserted.*,deleted.workerAttempts AS priorWorkerAttempts,deleted.leaseToken AS priorLeaseToken`,
        [lease, maxWorkerAttempts],
      );
       if(claimed)await recordCvProcessing(em,claimed.id,claimed.priorLeaseToken?'lease_recovered':'claimed','starting');
       return claimed;
      });
      if (!app) return 0;
      heartbeat = setInterval(() => {
        void this.db
          .query(
            "UPDATE cv_applications SET leaseUntil=DATEADD(second,90,SYSUTCDATETIME()) WHERE id=@0 AND leaseToken=@1 AND status='analyzing' AND leaseUntil>SYSUTCDATETIME()",
            [app.id, lease],
          )
          .catch(() => undefined);
      }, 15000);
      heartbeat.unref();
      try {
        if (app.priorLeaseToken) await this.closeInterruptedAiRuns(app.id, lease);
        if (app.priorWorkerAttempts >= maxWorkerAttempts) {
          return await this.finish(app.id, lease, "failed", technicalFailureMessage, "APPLICATION_LEASE_EXPIRED");
        }
        const [round] = await this.db.query(
          "SELECT ownerId FROM recruitment_rounds WHERE id=@0 AND status<>'closed'",
          [app.roundId],
        );
        if (!round) return await this.finish(app.id, lease, "failed", technicalFailureMessage, "ROUND_CLOSED");
        const policy = await this.screening?.latest(app.roundId);
        if (policy) {
          if(!await this.availability.available(true,['cv-quality-screening'])){
            await this.updateAndRecord("UPDATE cv_applications SET status='queued',lastCode='WAITING_FOR_AI',workerAttempts=@2,leaseToken=NULL,leaseUntil=NULL,updatedAt=SYSUTCDATETIME() OUTPUT inserted.id WHERE id=@0 AND leaseToken=@1 AND status='analyzing' AND leaseUntil>SYSUTCDATETIME()",[app.id,lease,app.priorWorkerAttempts],'ai_unavailable','waiting_for_ai');
            return 1;
          }
          if(!await this.stage(app.id,lease,'cv_quality_screening'))return 0;
          const result = await this.screening!.screen(round.ownerId, lease, app, policy);
          if (result === 'cv_rejected' || result === 'stale') return 1;
          if (result === 'needs_information') {
            return await this.finish(app.id, lease, result, 'Chưa đủ dữ liệu để chấm CV. Vui lòng nộp lại bản PDF có văn bản hoặc DOCX hợp lệ.');
          }
        }
        const roles = await this.bookings.recruitingRoles(app.roundId);
        if (!roles.length)
          return await this.finish(
            app.id,
            lease,
            "waitlisted",
            "Chưa có nghề đang tuyển đủ điều kiện. Hồ sơ được giữ trong danh sách chờ.",
          );
        const segments = JSON.parse(app.segmentsJson ?? "[]");
        if(!await this.stage(app.id,lease,'cv_analysis'))return 0;
        const savedFacts = readCheckpoint(app.factsJson, (value) => validateCvFacts(value, segments));
        const facts = savedFacts ?? await this.agents.analyze(
          round.ownerId, app.id, app.revision, segments, app.processingAttempt,
        );
        if (!savedFacts) {
          const saved = await this.db.transaction(async em=>{
            const active=await em.query("SELECT id FROM cv_applications WITH(UPDLOCK,HOLDLOCK) WHERE id=@0 AND leaseToken=@1 AND status='analyzing' AND leaseUntil>SYSUTCDATETIME()",[app.id,lease]);
            if(!active.length)return [];
            await this.agents.guardCommit?.(em,facts);
            return em.query(
            "UPDATE cv_applications SET factsJson=@2 OUTPUT inserted.id WHERE id=@0 AND leaseToken=@1 AND status='analyzing' AND leaseUntil>SYSUTCDATETIME()",
            [app.id, lease, JSON.stringify(facts)],
            );
          });
          if (!saved.length) return 0;
        }
        if (!facts.facts.length || facts.confidence < 0.5)
          return await this.finish(
            app.id,
            lease,
            "needs_information",
            "CV chưa có đủ bằng chứng đáng tin cậy để chọn nghề. Vui lòng bổ sung CV.",
          );
        const catalog = [...roles].sort((a, b) => a.code.localeCompare(b.code));
        const matchHash = createHash("sha256").update(JSON.stringify([
          "cv-role-match-v1", app.revision, facts,
          catalog.map(({ code, name, description, requiredSkillsJson }) => [code, name, description, requiredSkillsJson]),
        ])).digest("hex");
        const savedMatch = savedFacts && app.matchContextHash === matchHash
          ? readCheckpoint(app.matchJson, (value) => validateRoleMatch(value, catalog.map((role) => role.code), facts.facts.length))
          : null;
        if(!await this.stage(app.id,lease,'role_matching'))return 0;
        const match = savedMatch ?? await this.agents.match(
          round.ownerId, app.id, app.revision, facts, catalog, app.processingAttempt,
        );
        const matchedRole = match.confidence >= 0.5 ? match.roleCode : null;
        const updated = await this.db.transaction(async em=>{
          const active=await em.query("SELECT id FROM cv_applications WITH(UPDLOCK,HOLDLOCK) WHERE id=@0 AND leaseToken=@1 AND status='analyzing' AND leaseUntil>SYSUTCDATETIME()",[app.id,lease]);
          if(!active.length)return [];
          if(!savedMatch)await this.agents.guardCommit?.(em,match);
          return em.query(
          "UPDATE cv_applications SET matchJson=@2,matchedRole=@3,matchContextHash=@4 OUTPUT inserted.id WHERE id=@0 AND leaseToken=@1 AND status='analyzing' AND leaseUntil>SYSUTCDATETIME()",
          [app.id, lease, JSON.stringify(match), matchedRole, matchHash],
          );
        });
        if (!updated.length) return 0;
        if (!matchedRole)
          return await this.finish(
            app.id,
            lease,
            "needs_information",
            "Chưa tìm được nghề phù hợp với bằng chứng trong CV. Vui lòng bổ sung thông tin.",
          );
        const slots = await this.bookings.available(
          app.roundId,
          matchedRole,
        );
        if (!slots.length)
          return await this.finish(
            app.id,
            lease,
            "waitlisted",
            "Nghề phù hợp đã được xác định; chưa còn chỗ đủ thời gian chuẩn bị.",
          );
        if(!await this.stage(app.id,lease,'interview_coordination'))return 0;
        const choice = await this.agents
          .coordinate(
            round.ownerId,
            app.id,
            app.revision,
            matchedRole,
            slots,
            app.processingAttempt,
          )
          .catch((error) => {
            // Agent điều phối lỗi không được làm mất lịch: chính sách lịch là khung sớm nhất.
            this.logger.warn(
              "INTERVIEW_COORDINATOR_FALLBACK " + aiErrorCode(error),
            );
            return { slotId: null, reason: "coordinator-unavailable" };
          });
        // Chính sách: luôn nhận khung sớm nhất còn chỗ. Agent chỉ xác nhận lại lựa chọn,
        // vì vậy nếu Agent chọn khung muộn hơn, máy chủ vẫn dùng khung sớm nhất.
        const earliest = slots[0];
        const agentPick = slots.find(
          (slot) => slot.id.toLowerCase() === (choice.slotId ?? "").toLowerCase(),
        );
        const candidates = [
          earliest,
          ...slots.filter((slot) => slot.id !== earliest.id),
        ];
        let bookedSlot: typeof earliest | null = null;
        if(!await this.stage(app.id,lease,'booking'))return 0;
        for (const candidate of candidates) {
          const reserved = await this.bookings.reserve(
            round.ownerId,
            app.id,
            candidate.id,
            lease,
          );
          if (reserved.booked) {
            bookedSlot = candidate;
            break;
          }
        }
        if (!bookedSlot)
          return await this.finish(
            app.id,
            lease,
            "waitlisted",
            "Khung giờ vừa hết chỗ hoặc không còn hợp lệ. Hồ sơ được đưa vào danh sách chờ.",
          );
        if (agentPick && agentPick.id !== bookedSlot.id)
          await this.apps.event(
            this.db.manager,
            app.id,
            "coordinated",
            `Agent đề xuất ${new Date(agentPick.startsAt).toISOString()}; hệ thống giữ khung sớm nhất ${new Date(bookedSlot.startsAt).toISOString()}.`,
          );
        return 1;
      } catch (error) {
        const agentError = error instanceof AgentRuntimeError ? error : null;
        const sqlTransient = isTransientSqlError(error);
        const aiCode = aiErrorCode(error);
        const code = agentError && /^AGENT_[A-Z_]{1,57}$/.test(agentError.code)
          ? agentError.code
          : sqlTransient ? "APPLICATION_SQL_TRANSIENT"
          : aiCode === "AI_EVALUATION_FAILED" ? "APPLICATION_PROCESSING_FAILED" : aiCode;
        const retryable = error instanceof AiProviderTimeoutError ||
          isRetryableAiError(error) || sqlTransient ||
          agentError?.retryable || agentError?.code === "AGENT_RUN_EXPIRED" ||
          aiCode === "AI_EVALUATION_FAILED" || aiCode === "AI_INVALID_RESPONSE" || aiCode === "AI_PROVIDER_TIMEOUT";
        if (retryable && app.workerAttempts < maxWorkerAttempts) {
          const backoffSeconds = 30 * 2 ** (app.workerAttempts - 1) + randomInt(0, 11);
          await this.updateAndRecord(
            "UPDATE cv_applications SET leaseToken=NULL,leaseUntil=DATEADD(second,CAST(@2 AS int),SYSUTCDATETIME()),lastCode=@3,updatedAt=SYSUTCDATETIME() OUTPUT inserted.id WHERE id=@0 AND leaseToken=@1 AND status='analyzing' AND leaseUntil>SYSUTCDATETIME()",
            [app.id, lease, backoffSeconds, code],
            'retry_scheduled','retry_wait',
          );
          return 1;
        }
        return await this.finish(app.id, lease, "failed", technicalFailureMessage, code);
      }
    } finally {
      if (heartbeat) clearInterval(heartbeat);
      this.running--;
      this.workers.observe('cv', this.running, this.stopping);
    }
  }
  private async updateAndRecord(sql:string,params:unknown[],kind:string,stage:string){
    return this.db.transaction(async em=>{
      const changed=await em.query(sql,params);
      for(const row of changed)await recordCvProcessing(em,row.id,kind,stage);
      return changed.length>0;
    });
  }
  private stage(id:string,lease:string,stage:string){
    return this.updateAndRecord("UPDATE cv_applications SET processingStage=@2 OUTPUT inserted.id WHERE id=@0 AND leaseToken=@1 AND status='analyzing' AND leaseUntil>SYSUTCDATETIME()",[id,lease,stage],'stage_started',stage);
  }
  private async closeInterruptedAiRuns(applicationId: string, lease: string) {
    // The worker that reclaimed the lease can close only the prior calls for this CV.
    // Agent decisions reference their agent runs. The final model call references the CV.
    await this.db.query(
      `UPDATE ledger SET status='failed',completedAt=SYSUTCDATETIME(),errorCode='AI_RUN_INTERRUPTED'
       FROM ai_runs ledger
       JOIN cv_applications app ON app.id=@0 AND app.leaseToken=@1 AND app.status='analyzing'
       WHERE app.leaseUntil>SYSUTCDATETIME() AND ledger.createdAt<app.updatedAt AND ledger.status='running'
       AND (
         (ledger.resourceType='cv_application' AND TRY_CONVERT(uniqueidentifier,ledger.resourceId)=app.id
           AND ledger.feature IN('cv-quality-screening','cv-analysis','cv-role-match','interview-coordination'))
         OR
         (ledger.resourceType='agent_run' AND ledger.feature='agent.business.decision' AND EXISTS(
           SELECT 1 FROM agent_runs agent
           WHERE agent.id=TRY_CONVERT(uniqueidentifier,ledger.resourceId)
             AND agent.createdAt<app.updatedAt
             AND agent.agentId IN('cv-analyst','role-matcher','interview-coordinator')
             AND JSON_VALUE(agent.inputJson,'$.resourceType')='cv_application'
             AND TRY_CONVERT(uniqueidentifier,JSON_VALUE(agent.inputJson,'$.resourceId'))=app.id
         ))
       )`,
      [applicationId, lease],
    );
  }

  private async finish(
    id: string,
    lease: string,
    status: string,
    message: string,
    code: string | null = null,
  ) {
    await this.db.transaction(async (em) => {
      const changed = await em.query(
        "UPDATE cv_applications SET status=@2,leaseToken=NULL,leaseUntil=NULL,lastCode=@3,updatedAt=SYSUTCDATETIME() OUTPUT inserted.id WHERE id=@0 AND leaseToken=@1 AND status='analyzing' AND leaseUntil>SYSUTCDATETIME()",
        [id, lease, status, code],
      );
      if (changed.length) await this.apps.event(em, id, status, message);
    });
    return 1;
  }
}
