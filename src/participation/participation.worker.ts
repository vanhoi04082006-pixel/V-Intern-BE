import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { DataSource } from "typeorm";
import { ParticipationLedger } from "./participation-ledger.service";
import { DomainWorkers } from '../operations/domain-workers.service';
@Injectable()
export class ParticipationWorker implements OnModuleInit, OnModuleDestroy {
  private timer?: ReturnType<typeof setInterval>;
  private running = false;
  private stopping = false;
  private after = "00000000-0000-0000-0000-000000000000";
  private readonly logger = new Logger(ParticipationWorker.name);
  constructor(
    private readonly db: DataSource,
    private readonly ledger: ParticipationLedger,
    private readonly config: ConfigService,
    private readonly workers:DomainWorkers=new DomainWorkers(db,config),
  ) {this.workers.register('participation',this.config.get('NODE_ENV')!=='test'&&this.config.get('PARTICIPATION_WORKER_ENABLED','true')==='true',1);}
  onModuleInit() {
    if (
      this.config.get("NODE_ENV") === "test" ||
      this.config.get("PARTICIPATION_WORKER_ENABLED", "true") !== "true"
    )
      return;
    this.timer = setInterval(() => void this.tick(), 60000);
    this.timer.unref();
  }
  async onModuleDestroy() {
    this.stopping=true;this.workers.observe('participation',this.running?1:0,true);
    if (this.timer) clearInterval(this.timer);
    const deadline=Date.now()+25000;while(this.running&&Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,100));
  }
  async tick(sessionId: string | null = null) {
    if (this.running||this.stopping) return { processed: 0, busy: true };
    this.running = true;
    this.workers.observe('participation',1,false,true);
    let processed = 0;
    try {
      if(!await this.workers.canPoll('participation'))return {processed:0,paused:true};
      const tasks: Array<{ id: string }> = await this.db.query(
        `SELECT TOP(50) t.id FROM tasks t JOIN sprints s ON s.id=t.sprintId
        JOIN internship_sessions se ON se.id=s.sessionId AND se.status='active'
        JOIN participation_policies p ON p.sessionId=se.id
        WHERE t.deletedAt IS NULL AND t.assigneeId IS NOT NULL AND t.status IN('todo','doing','review')
        AND (@0 IS NULL OR se.id=@0) AND (t.dueDate<SYSUTCDATETIME() OR EXISTS(SELECT 1 FROM participation_incidents i WHERE i.taskId=t.id AND i.status='active'))
        ORDER BY CASE WHEN t.id>CAST(@1 AS uniqueidentifier) THEN 0 ELSE 1 END,t.id`,
        [sessionId, this.after],
      );
      for (const task of tasks) {
        if(this.stopping)break;
        // Admission ends before the domain ledger transaction; an admitted unit drains.
        if(!await this.db.transaction(em=>this.workers.beforeClaim(em,'participation')))return {processed,paused:true,batchLimit:50};
        this.after = task.id;
        try {
          await this.ledger.syncTask(task.id);
          processed++;
        } catch {
          this.logger.warn("Participation task reconciliation will retry.");
        }
      }
      return { processed, batchLimit: 50 };
    } catch {
      this.logger.warn("Participation scan temporarily unavailable.");
      return { processed, failed: true };
    } finally {
      this.running = false;
      this.workers.observe('participation',0,this.stopping);
    }
  }
}
