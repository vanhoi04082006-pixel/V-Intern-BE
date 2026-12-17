import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { DomainWorkers } from '../operations/domain-workers.service';
import { InterviewSession } from './entities/interview-session.entity';
import { INTERVIEW_EVALUATION_STALL_MS } from './interview-evaluation-lease';
import { InterviewService } from './interview.service';

/** Reconciles abandoned attempts only. New inference always needs domain authorization. */
@Injectable()
export class InterviewEvaluationRecoveryWorker implements OnModuleInit, OnModuleDestroy {
  private timer?: NodeJS.Timeout;
  private running?: Promise<number>;
  private stopping = false;
  private readonly logger = new Logger(InterviewEvaluationRecoveryWorker.name);

  constructor(
    private readonly db: DataSource,
    private readonly interviews: InterviewService,
    private readonly config: ConfigService,
    private readonly workers: DomainWorkers,
  ) {
    this.workers.register('interview_evaluation', this.enabled(), 1);
  }

  private enabled() {
    return this.config.get('NODE_ENV') !== 'test' && this.config.get('INTERVIEW_EVALUATION_RECOVERY_ENABLED', 'true') === 'true';
  }

  onModuleInit() {
    if (this.enabled()) this.timer = setInterval(() => { void this.tick(); }, 30000).unref();
  }

  async onModuleDestroy() {
    this.stopping = true;
    clearInterval(this.timer);
    this.workers.observe('interview_evaluation', this.running ? 1 : 0, true);
    await this.running;
  }

  tick(): Promise<number> {
    if (this.stopping) return Promise.resolve(0);
    if (this.running) return this.running;
    this.running = this.scan().finally(() => { this.running = undefined; });
    return this.running;
  }

  private async scan() {
    this.workers.observe('interview_evaluation', 1, false, true);
    let recovered = 0;
    try {
      if (!await this.workers.canPoll('interview_evaluation')) return 0;
      const rows: Array<{ id: string }> = await this.db.query(`SELECT TOP(25) id FROM interview_sessions
        WHERE status='evaluating' AND COALESCE(evaluationStartedAt,updatedAt)<=DATEADD(millisecond,@0,SYSUTCDATETIME())
        ORDER BY COALESCE(evaluationStartedAt,updatedAt),id`, [-INTERVIEW_EVALUATION_STALL_MS]);
      for (const row of rows) {
        if (this.stopping) break;
        recovered += await this.db.transaction(async em => {
          if (!await this.workers.beforeClaim(em, 'interview_evaluation')) return 0;
          const session = await em.getRepository(InterviewSession).createQueryBuilder('s').setLock('pessimistic_write')
            .where('s.id=:id', { id: row.id }).getOne();
          if (!session) return 0;
          return Number(await this.interviews.recoverInterruptedEvaluation(em, session, 'worker'));
        });
      }
    } catch {
      this.logger.warn('INTERVIEW_EVALUATION_RECOVERY_FAILED');
    } finally {
      this.workers.observe('interview_evaluation', 0, this.stopping);
    }
    return recovered;
  }
}
