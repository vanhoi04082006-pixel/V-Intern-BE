import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import { DataSource, EntityManager } from 'typeorm';
import { DomainQueue, workerIdentity } from './domain-worker.policy';

// Add a capability only when the domain's claim boundary actually enforces it.
export const MANAGED_DOMAIN_QUEUES: readonly DomainQueue[] = ['cv','mail','repository_access','participation','admission_no_show','repository_sync','learning_alerts','telemetry_export','knowledge_recovery','planning','code_review','interview_speech','interview_evaluation'];
export const CONCURRENCY_MANAGED_QUEUES: readonly DomainQueue[] = ['cv', 'interview_speech', 'code_review'];
type Observation = { id: string; enabled: boolean; localLimit: number; activeClaims: number; stopping: boolean; lastTickAt: Date | null };
@Injectable()
export class DomainWorkers implements OnApplicationBootstrap, OnModuleDestroy {
  readonly instanceId = randomUUID();
  private readonly observations = new Map<DomainQueue, Observation>();
  private timer?: ReturnType<typeof setInterval>;
  private writing?: Promise<void>;
  private readonly persisted = new Set<DomainQueue>();
  private stopping = false;
  private readonly logger = new Logger(DomainWorkers.name);
  constructor(private readonly db: DataSource, private readonly config: ConfigService) {}

  register(queue: DomainQueue, enabled: boolean, localLimit: number) {
    if (!Number.isSafeInteger(localLimit) || localLimit < 1 || localLimit > 64) throw Error('Invalid worker local concurrency');
    const existing = this.observations.get(queue);
    if (existing) {
      if (existing.enabled !== enabled || existing.localLimit !== localLimit) throw Error('Conflicting worker registration');
      return existing.id;
    }
    const id = workerIdentity(this.instanceId, queue);
    this.observations.set(queue, { id, enabled, localLimit, activeClaims: 0, stopping: false, lastTickAt: null });
    return id;
  }
  observe(queue: DomainQueue, activeClaims: number, stopping = false, tick = false) {
    const observation = this.observations.get(queue);
    if (!observation || !Number.isSafeInteger(activeClaims) || activeClaims < 0) throw Error('Invalid worker observation');
    Object.assign(observation, { activeClaims, stopping });
    if (tick) observation.lastTickAt = new Date();
  }
  async onApplicationBootstrap() {
    if (this.config.get('NODE_ENV') === 'test') return; // Tests call heartbeat explicitly; no background writes.
    await this.heartbeat();
    this.timer = setInterval(() => void this.heartbeat().catch(() => this.logger.error('DOMAIN_WORKER_HEARTBEAT_FAILED')), 10_000);
    this.timer.unref();
  }
  async onModuleDestroy() {
    this.stopping = true;
    if (this.timer) clearInterval(this.timer);
    await this.writing?.catch(()=>this.logger.error('DOMAIN_WORKER_SHUTDOWN_HEARTBEAT_FAILED'));
    // Domain services own their drain/leases. Their observed count remains visible during shutdown.
    if (this.config.get('NODE_ENV') !== 'test') await this.heartbeat().catch(() => this.logger.error('DOMAIN_WORKER_FINAL_HEARTBEAT_FAILED'));
  }
  heartbeat(): Promise<void> {
    if (this.writing) return this.writing;
    const write = async () => {
      for (const [queue, item] of this.observations) {
        await this.db.transaction(async em => {
          const [row] = await em.query('SELECT id FROM domain_workers WITH(UPDLOCK,HOLDLOCK) WHERE id=@0', [item.id]);
          const values = [item.id, queue, this.instanceId, item.enabled, item.localLimit, item.activeClaims, this.stopping || item.stopping, item.lastTickAt];
          if (row) await em.query(`UPDATE domain_workers SET enabled=@3,localLimit=@4,activeClaims=@5,stopping=@6,lastTickAt=@7,heartbeatAt=SYSUTCDATETIME() WHERE id=@0`, values);
          else await em.query(`INSERT INTO domain_workers(id,queueKey,instanceId,protocolVersion,enabled,localLimit,activeClaims,stopping,lastTickAt,heartbeatAt)
            VALUES(@0,@1,@2,1,@3,@4,@5,@6,@7,SYSUTCDATETIME())`, values);
        });
        this.persisted.add(queue);
      }
    };
    this.writing = write().finally(() => { this.writing = undefined; });
    return this.writing;
  }
  async canPoll(queue: DomainQueue) {
    if (this.stopping) return false;
    const item = this.observations.get(queue);
    if (!item || item.stopping) return false;
    if (!this.persisted.has(queue)) await this.heartbeat();
    const [row] = await this.db.query(`SELECT c.paused,w.suspended FROM domain_queue_controls c JOIN domain_workers w ON w.queueKey=c.queueKey
      WHERE c.queueKey=@0 AND w.id=@1`, [queue, item.id]);
    return Boolean(row && !row.paused && !row.suspended);
  }
  /** Call INSIDE the domain claim transaction, before taking its job locks. */
  async beforeClaim(em: Pick<EntityManager, 'query'>, queue: DomainQueue) {
    const item = this.observations.get(queue);
    if (!item || item.stopping || this.stopping) return false;
    // One lock order: queue control -> worker -> domain job. Commands use the same order.
    const [control] = await em.query('SELECT paused,concurrencyLimit FROM domain_queue_controls WITH(UPDLOCK,HOLDLOCK) WHERE queueKey=@0', [queue]);
    if (!control || control.paused) return false;
    const [worker] = await em.query('SELECT suspended FROM domain_workers WHERE id=@0 AND queueKey=@1', [item.id, queue]);
    if (!worker || worker.suspended) return false;
    if (queue === 'cv' && control.concurrencyLimit !== null) {
      const [active] = await em.query("SELECT COUNT_BIG(*) n FROM cv_applications WHERE status='analyzing' AND leaseUntil>SYSUTCDATETIME()", []);
      if (Number(active.n) >= control.concurrencyLimit) return false;
    }
    if (queue === 'code_review' && control.concurrencyLimit !== null) {
      const [active] = await em.query(`SELECT COUNT_BIG(*) total FROM submission_code_reviews WITH(READCOMMITTEDLOCK)
        WHERE jobPhase IS NOT NULL AND status='running' AND leaseUntil>SYSUTCDATETIME() AND deadlineAt>SYSUTCDATETIME()`);
      if (Number(active.total) >= control.concurrencyLimit) return false;
    }
    if (queue === 'interview_speech') {
      // Logical live HTTP leases, not a measurement that a disconnected model stopped computing.
      const [active] = await em.query(`SELECT COUNT_BIG(*) total,
        COALESCE(SUM(CASE WHEN workerId=@0 THEN 1 ELSE 0 END),0) ownClaims
        FROM interview_speech_jobs WITH(READCOMMITTEDLOCK) WHERE status='running' AND leaseUntil>SYSUTCDATETIME()`, [item.id]);
      // The queue-control lock serializes all inserts. Release count-read locks before waiting for an owner/session,
      // so a finalizer holding that owner can update its indexed lease/status without a lock-order cycle.
      if (Number(active.total) >= (control.concurrencyLimit ?? 1) || Number(active.ownClaims) >= item.localLimit) return false;
    }
    return true;
  }
}
