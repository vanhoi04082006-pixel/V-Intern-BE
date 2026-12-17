type CheckState = 'firing' | 'clear' | 'unknown' | 'not_applicable';
type CheckCode = 'HOST_RAM_LOW' | 'PROJECT_DISK_LOW' | 'SQL_POOL_WAITERS' | 'HTTP_SERVER_FAILURES' | 'LOCAL_AI_UNAVAILABLE';
type AlertCheck = {
  code: CheckCode; state: CheckState; severity: 'warning' | 'critical';
  observedValue: number | null; threshold: number | null;
  unit: 'bytes' | 'acquisitions' | 'fraction' | 'availability';
  window: 'point_in_time' | 'since_process_start' | 'runtime_probe';
};
const object = (value: unknown): Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const count = (value: unknown): number | null => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;

/** Read-only snapshot policy. No delivery/history, payloads, identities, mutation or inference. */
export function operationsAlerts(raw: unknown, observedAt: string) {
  const input = object(raw), disk = object(input.disk), pool = object(input.sqlPool), http = object(input.http);
  const ram = count(input.ramFreeBytes), available = disk.status === 'available' ? count(disk.availableBytes) : null;
  const pending = pool.status === 'available' ? count(pool.pendingAcquires) : null;
  const completed = count(http.completedRequests), errors = count(http.serverErrors);
  const rate = completed !== null && completed >= 100 && errors !== null && errors <= completed ? errors / completed : null;
  const measured = (value: number | null, predicate: (n: number) => boolean): CheckState => value === null ? 'unknown' : predicate(value) ? 'firing' : 'clear';
  let ai: CheckState = 'unknown';
  if (input.enabled === false || input.enabled === true && input.runtime === 'simulation') ai = 'not_applicable';
  else if (input.enabled === true && input.runtime === 'online') ai = 'clear';
  else if (input.enabled === true && ['offline', 'configuration_error', 'model_unconfigured', 'invalid_response'].includes(String(input.runtime))) ai = 'firing';
  const checks: AlertCheck[] = [
    { code: 'HOST_RAM_LOW', state: measured(ram, n => n < 1073741824), severity: 'warning', observedValue: ram, threshold: 1073741824, unit: 'bytes', window: 'point_in_time' },
    { code: 'PROJECT_DISK_LOW', state: measured(available, n => n < 2147483648), severity: 'warning', observedValue: available, threshold: 2147483648, unit: 'bytes', window: 'point_in_time' },
    { code: 'SQL_POOL_WAITERS', state: measured(pending, n => n > 0), severity: 'warning', observedValue: pending, threshold: 0, unit: 'acquisitions', window: 'point_in_time' },
    { code: 'HTTP_SERVER_FAILURES', state: measured(rate, n => n >= .05), severity: 'warning', observedValue: rate, threshold: .05, unit: 'fraction', window: 'since_process_start' },
    { code: 'LOCAL_AI_UNAVAILABLE', state: ai, severity: 'critical', observedValue: ai === 'clear' ? 1 : ai === 'firing' ? 0 : null, threshold: 1, unit: 'availability', window: 'runtime_probe' },
  ];
  return { policyVersion: 'local-operations-v1' as const, scope: 'api_process_snapshot' as const, observedAt, checks };
}
