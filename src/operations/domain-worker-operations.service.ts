import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { PermissionsService } from '../rbac/permissions.service';
import { DOMAIN_QUEUES, DomainQueue, parseWorkerCommand, workerCommandHash } from './domain-worker.policy';
import { CONCURRENCY_MANAGED_QUEUES, MANAGED_DOMAIN_QUEUES } from './domain-workers.service';
import {lockActiveAdmin} from '../rbac/active-admin';

function filters(raw: unknown, history = false) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new BadRequestException('Invalid operations filters.');
  const input = raw as Record<string, unknown>;
  const allowed = history ? ['page', 'pageSize', 'queue'] : ['page', 'pageSize', 'queue', 'search', 'availability'];
  if (Object.keys(input).some(key => !allowed.includes(key)) || Object.values(input).some(value => value !== undefined && typeof value !== 'string')) throw new BadRequestException('Invalid operations filters.');
  const value = (key: string) => typeof input[key] === 'string' && input[key].trim() ? input[key].trim() : null;
  const page = value('page') ?? '1', pageSize = value('pageSize') ?? '25', queue = value('queue'), search = value('search'), availability = value('availability');
  if (!/^[1-9]\d{0,6}$/.test(page) || !['10', '25', '50', '100'].includes(pageSize) ||
    queue && !(DOMAIN_QUEUES as readonly string[]).includes(queue) || search && search.length > 80 ||
    availability && !['unknown', 'offline', 'disabled', 'stopping', 'suspended', 'busy', 'idle'].includes(availability)) throw new BadRequestException('Invalid operations filters.');
  return { page: Number(page), pageSize: Number(pageSize), queue, search: search ? '%' + search.replace(/[!%_\[]/g, c => '!' + c) + '%' : null, availability };
}
const availabilitySql = `CASE WHEN w.heartbeatAt>DATEADD(second,5,@0) THEN 'unknown'
  WHEN w.heartbeatAt<DATEADD(second,-45,@0) THEN 'offline' WHEN w.enabled=0 THEN 'disabled'
  WHEN w.stopping=1 THEN 'stopping' WHEN w.suspended=1 THEN 'suspended'
  WHEN w.activeClaims IS NULL THEN 'unknown' WHEN w.activeClaims>0 THEN 'busy' ELSE 'idle' END`;

@Injectable()
export class DomainWorkerOperations {
  constructor(private readonly db: DataSource, private readonly permissions: PermissionsService) {}
  private async authorize(actor: string) {
    if (!await this.permissions.hasRole(actor, 'admin')) throw new ForbiddenException('Worker operations is restricted to administrators.');
  }
  async list(actor: string, raw: unknown) {
    await this.authorize(actor); const f = filters(raw);
    const [clock] = await this.db.query('SELECT SYSUTCDATETIME() observedAt');
    const from = `FROM domain_workers w WHERE (@1 IS NULL OR w.queueKey=@1)
      AND (@2 IS NULL OR CONVERT(varchar(36),w.id) LIKE @2 ESCAPE '!' OR CONVERT(varchar(36),w.instanceId) LIKE @2 ESCAPE '!')
      AND (@3 IS NULL OR ${availabilitySql}=@3)`;
    const params = [clock.observedAt, f.queue, f.search, f.availability];
    const [count] = await this.db.query('SELECT COUNT_BIG(*) total ' + from, params);
    const items = await this.db.query(`SELECT w.id,w.queueKey,w.instanceId,w.protocolVersion,w.enabled,w.localLimit,w.activeClaims,
      w.suspended,w.stopping,w.version,w.registeredAt,w.heartbeatAt,w.lastTickAt,${availabilitySql} availability ${from}
      ORDER BY w.heartbeatAt DESC,w.id OFFSET @4 ROWS FETCH NEXT @5 ROWS ONLY`, [...params, (f.page - 1) * f.pageSize, f.pageSize]);
    const queues: Array<{ key: DomainQueue; paused: boolean; concurrencyLimit: number | null; version: number; updatedAt: Date }> = await this.db.query('SELECT queueKey [key],paused,concurrencyLimit,version,updatedAt FROM domain_queue_controls ORDER BY queueKey');
    return { items, total: Number(count.total), page: f.page, pageSize: f.pageSize, observedAt: clock.observedAt,
      queues: queues.map(queue => ({ ...queue, managed: MANAGED_DOMAIN_QUEUES.includes(queue.key), concurrencyManaged: CONCURRENCY_MANAGED_QUEUES.includes(queue.key), appliesTo: 'new_claims_only' })),
      heartbeatDefinition: 'Heartbeat observed in SQL within 45 seconds; availability is not proof of job progress. Only protocol 1 cooperating workers are represented.',
      startupConfigurationRequired: true };
  }
  async history(actor: string, raw: unknown) {
    await this.authorize(actor); const f = filters(raw, true);
    const where = 'FROM domain_worker_commands WHERE (@0 IS NULL OR queueKey=@0)';
    const [count] = await this.db.query('SELECT COUNT_BIG(*) total ' + where, [f.queue]);
    const items: Array<Record<string, unknown> & { resultJson: string }> = await this.db.query(`SELECT requestId,actorId,queueKey,workerId,action,resultJson,createdAt ${where}
      ORDER BY createdAt DESC,requestId OFFSET @1 ROWS FETCH NEXT @2 ROWS ONLY`, [f.queue, (f.page - 1) * f.pageSize, f.pageSize]);
    return { items: items.map(item => ({ ...item, result: JSON.parse(item.resultJson), resultJson: undefined })), total: Number(count.total), page: f.page, pageSize: f.pageSize };
  }
  async command(actor: string, raw: unknown) {
    await this.authorize(actor); const input = parseWorkerCommand(raw), hash = workerCommandHash(actor, input);
    if (!MANAGED_DOMAIN_QUEUES.includes(input.queue)) throw new ConflictException('This queue does not yet implement operational controls.');
    if (input.action === 'concurrency' && !CONCURRENCY_MANAGED_QUEUES.includes(input.queue)) throw new ConflictException('This queue has no global domain lease concurrency control.');
    return this.db.transaction(async em => {
      await lockActiveAdmin(em,actor,'settings.update');
      const [prior] = await em.query('SELECT requestHash,resultJson FROM domain_worker_commands WITH(UPDLOCK,HOLDLOCK) WHERE requestId=@0', [input.requestId]);
      if (prior) {
        if (prior.requestHash !== hash) throw new ConflictException('Command ID already used for another actor or intent.');
        return JSON.parse(prior.resultJson) as Record<string, unknown>;
      }
      const [control] = await em.query('SELECT version,paused,concurrencyLimit FROM domain_queue_controls WITH(UPDLOCK,HOLDLOCK) WHERE queueKey=@0', [input.queue]);
      if (!control) throw new NotFoundException('Queue control not found.');
      let result: Record<string, unknown>;
      if ('workerId' in input) {
        const [worker] = await em.query('SELECT version FROM domain_workers WITH(UPDLOCK,HOLDLOCK) WHERE id=@0 AND queueKey=@1', [input.workerId, input.queue]);
        if (!worker) throw new NotFoundException('Worker not found in this queue.');
        if (worker.version !== input.version) throw new ConflictException('Worker state changed; refresh before acting.');
        const suspended = input.action === 'suspend_worker';
        await em.query('UPDATE domain_workers SET suspended=@0,version=version+1 WHERE id=@1', [suspended, input.workerId]);
        result = { queue: input.queue, workerId: input.workerId, version: worker.version + 1, suspended, appliesTo: 'new_claims_only' };
      } else {
        if (control.version !== input.version) throw new ConflictException('Queue state changed; refresh before acting.');
        const paused = input.action === 'pause' ? true : input.action === 'resume' ? false : control.paused;
        const limit = input.action === 'concurrency' ? input.limit : control.concurrencyLimit;
        await em.query('UPDATE domain_queue_controls SET paused=@0,concurrencyLimit=@1,version=version+1,updatedAt=SYSUTCDATETIME() WHERE queueKey=@2', [paused, limit, input.queue]);
        result = { queue: input.queue, version: control.version + 1, paused, concurrencyLimit: limit, appliesTo: 'new_claims_only' };
      }
      const detail = JSON.stringify({ requestId: input.requestId, action: input.action, expectedVersion: input.version, ...result });
      await em.query("INSERT INTO audit_logs(actorId,action,targetType,targetId,detail) VALUES(@0,'domain.worker.control','domain_queue',@1,@2)", [actor, input.queue, detail]);
      await em.query('INSERT INTO domain_worker_commands(requestId,actorId,queueKey,workerId,requestHash,action,resultJson) VALUES(@0,@1,@2,@3,@4,@5,@6)',
        [input.requestId, actor, input.queue, 'workerId' in input ? input.workerId : null, hash, input.action, JSON.stringify(result)]);
      return result;
    });
  }
}
