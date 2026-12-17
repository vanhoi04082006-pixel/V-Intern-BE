import { BadRequestException } from '@nestjs/common';
import { createHash } from 'node:crypto';

export const DOMAIN_QUEUES = ['cv', 'mail', 'repository_access', 'participation', 'repository_sync', 'learning_alerts', 'admission_no_show', 'knowledge_recovery', 'telemetry_export', 'planning', 'code_review', 'interview_speech', 'interview_evaluation'] as const;
export type DomainQueue = typeof DOMAIN_QUEUES[number];
export const WORKER_HEARTBEAT_MAX_AGE_MS = 45_000;
type BaseCommand = { queue: DomainQueue; requestId: string; version: number };
export type WorkerCommand = BaseCommand & (
  { action: 'pause' | 'resume' } |
  { action: 'concurrency'; limit: number | null } |
  { action: 'suspend_worker' | 'resume_worker'; workerId: string }
);
const uuid = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value);
export function parseWorkerCommand(raw: unknown): WorkerCommand {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new BadRequestException('Invalid worker command.');
  const input = raw as Record<string, unknown>;
  const fields = ['action', 'queue', 'requestId', 'version'];
  if (input.action === 'concurrency') fields.push('limit');
  if (input.action === 'suspend_worker' || input.action === 'resume_worker') fields.push('workerId');
  if (Object.keys(input).some(key => !fields.includes(key)) ||
    !['pause', 'resume', 'concurrency', 'suspend_worker', 'resume_worker'].includes(String(input.action)) ||
    !(DOMAIN_QUEUES as readonly unknown[]).includes(input.queue) || !uuid(input.requestId) ||
    !Number.isSafeInteger(input.version) || Number(input.version) < 0 || Number(input.version) >= 2147483647 ||
    input.action === 'concurrency' && input.limit !== null && (!Number.isSafeInteger(input.limit) || Number(input.limit) < 1 || Number(input.limit) > 64) ||
    (input.action === 'suspend_worker' || input.action === 'resume_worker') && !uuid(input.workerId)) {
    throw new BadRequestException('Use a known queue, current version, command UUID and bounded operational settings.');
  }
  const command = { ...input, requestId: input.requestId.toLowerCase() } as WorkerCommand;
  if ('workerId' in command) command.workerId = command.workerId.toLowerCase();
  return command;
}
export function workerCommandHash(actor: string, raw: WorkerCommand): string {
  if (!uuid(actor)) throw new BadRequestException('Invalid worker command actor.');
  const command = parseWorkerCommand(raw);
  return createHash('sha256').update(JSON.stringify([
    actor.toLowerCase(), command.requestId, command.queue, command.action, command.version,
    'limit' in command ? command.limit : null, 'workerId' in command ? command.workerId : null,
  ])).digest('hex');
}
/** Boot-scoped identity; never encodes a hostname, credential or business payload. */
export function workerIdentity(instance: string, queue: DomainQueue): string {
  if (!uuid(instance) || !(DOMAIN_QUEUES as readonly string[]).includes(queue)) throw new BadRequestException('Invalid worker identity.');
  const bytes = createHash('sha256').update(instance.toLowerCase() + ':' + queue).digest().subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
export interface WorkerObservation {
  enabled: boolean; heartbeatAt: Date | null; suspended: boolean; stopping: boolean; activeClaims: number | null;
}
export function workerAvailability(worker: WorkerObservation, now = new Date()) {
  const age = worker.heartbeatAt ? now.getTime() - worker.heartbeatAt.getTime() : NaN;
  if (!Number.isFinite(age) || age < -5000) return 'unknown';
  if (age > WORKER_HEARTBEAT_MAX_AGE_MS) return 'offline';
  if (!worker.enabled) return 'disabled';
  if (worker.stopping) return 'stopping';
  if (worker.suspended) return 'suspended';
  if (worker.activeClaims === null || !Number.isSafeInteger(worker.activeClaims) || worker.activeClaims < 0) return 'unknown';
  return worker.activeClaims > 0 ? 'busy' : 'idle';
}
