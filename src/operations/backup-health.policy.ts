import { BadRequestException } from '@nestjs/common';

export const BACKUP_HEALTH = ['healthy', 'stale', 'failed', 'unknown'] as const;
export type BackupHealth = typeof BACKUP_HEALTH[number];
const object = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new BadRequestException('Invalid backup monitoring input.');
  return value as Record<string, unknown>;
};
const invalid = (): never => { throw new BadRequestException('Invalid backup monitoring input.'); };
const integer = (value: unknown, min: number, max: number): number => typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max ? value : invalid();
const text = (value: unknown, max: number): string => typeof value === 'string' && value.length > 0 && value.length <= max && !/[\x00-\x1f\x7f]/.test(value) ? value : invalid();
export const backupUuid = (value: unknown): string => typeof value === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(value) ? value.toLowerCase() : invalid();
const sha256 = (value: unknown): string => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value) ? value : invalid();
const codes = ['BACKUP_STALE', 'BACKUP_LAST_ATTEMPT_FAILED', 'BACKUP_ATTEMPT_UNAVAILABLE', 'BACKUP_VERIFICATION_BUDGET', 'BACKUP_MISSING', 'BACKUP_INTEGRITY_FAILED', 'BACKUP_INSPECTOR_UNAVAILABLE'] as const;

export function backupObservation(raw: unknown) {
  const r = object(raw);
  if (!(BACKUP_HEALTH as readonly unknown[]).includes(r.health) || !['VERIFIED', 'FAILED', 'NOT VERIFIED'].includes(String(r.bundleIntegrity)) || !Array.isArray(r.alerts) || r.alerts.length > codes.length) invalid();
  const alerts = (r.alerts as unknown[]).map(value => {
    const a = object(value);
    if (!(codes as readonly unknown[]).includes(a.code) || !['warning', 'error'].includes(String(a.severity))) invalid();
    return { code: a.code as typeof codes[number], severity: a.severity as 'warning' | 'error' };
  });
  if (new Set(alerts.map(a => a.code)).size !== alerts.length) invalid();
  const nullableCount = (value: unknown) => value === null ? null : integer(value, 0, Number.MAX_SAFE_INTEGER);
  const health = r.health as BackupHealth, integrity = r.bundleIntegrity as 'VERIFIED' | 'FAILED' | 'NOT VERIFIED';
  const bundleCreatedAt = r.bundleCreatedAt === null ? null : text(r.bundleCreatedAt, 32);
  if (bundleCreatedAt !== null && (!/^\d{4}-\d{2}-\d{2}T.*Z$/.test(bundleCreatedAt) || !Number.isFinite(Date.parse(bundleCreatedAt)))) invalid();
  const ageMs = nullableCount(r.ageMs), maxAgeMs = integer(r.maxAgeMs, 1, 2678400000), verifiedBytes = nullableCount(r.verifiedBytes);
  if (r.sqlArtifactIncluded !== null && typeof r.sqlArtifactIncluded !== 'boolean') invalid();
  if (['healthy', 'stale'].includes(health) && (integrity !== 'VERIFIED' || ageMs === null || verifiedBytes === null || bundleCreatedAt === null || r.sqlArtifactIncluded === null)) invalid();
  if (health === 'healthy' && (ageMs! > maxAgeMs || alerts.length > 0) || health === 'stale' && (ageMs! <= maxAgeMs || !alerts.some(a => a.code === 'BACKUP_STALE')) || health === 'unknown' && integrity === 'VERIFIED' && !alerts.some(a=>a.code==='BACKUP_ATTEMPT_UNAVAILABLE') || integrity === 'FAILED' && health !== 'failed') invalid();
  return { health, integrity, bundleCreatedAt, ageMs, maxAgeMs, verifiedBytes, sqlArtifactIncluded: r.sqlArtifactIncluded as boolean | null, alerts };
}
export type BackupObservation = ReturnType<typeof backupObservation>;

export function backupSources(raw: unknown) {
  const config = object(raw);
  if (Object.keys(config).some(key => !['schemaVersion', 'sources'].includes(key)) || config.schemaVersion !== 1 || !Array.isArray(config.sources) || !config.sources.length || config.sources.length > 16) invalid();
  let bytes = 0;
  const sources = (config.sources as unknown[]).map(value => {
    const s = object(value), a = object(s.artifact);
    if (Object.keys(s).some(key => !['id', 'label', 'artifact'].includes(key)) || Object.keys(a).some(key => !['bundle', 'expectedManifestHash', 'lastAttemptReceipt', 'maxAgeMs', 'maxVerificationBytes', 'maxEntries'].includes(key))) invalid();
    const maxVerificationBytes = a.maxVerificationBytes === undefined ? 16777216 : integer(a.maxVerificationBytes, 1, 134217728);
    bytes += maxVerificationBytes;
    return { id: backupUuid(s.id), label: text(s.label, 80), artifact: { bundle: text(a.bundle, 1024), expectedManifestHash: sha256(a.expectedManifestHash),
      ...(a.lastAttemptReceipt === undefined ? {} : { lastAttemptReceipt: text(a.lastAttemptReceipt, 1024) }),
      maxAgeMs: a.maxAgeMs === undefined ? 86400000 : integer(a.maxAgeMs, 1, 2678400000), maxVerificationBytes,
      maxEntries: a.maxEntries === undefined ? 10000 : integer(a.maxEntries, 1, 10000) } };
  });
  if (new Set(sources.map(s => s.id)).size !== sources.length || bytes > 268435456) invalid();
  return { schemaVersion: 1 as const, sources };
}

export function backupHealthFilters(raw: unknown) {
  const r = object(raw);
  if (Object.keys(r).some(key => !['page', 'pageSize', 'sourceId', 'health', 'search'].includes(key)) || Object.values(r).some(value => value !== undefined && typeof value !== 'string')) invalid();
  const page = r.page ?? '1', pageSize = r.pageSize ?? '25';
  if (!/^[1-9]\d{0,6}$/.test(String(page)) || !['10', '25', '50', '100'].includes(String(pageSize)) || r.health && !(BACKUP_HEALTH as readonly unknown[]).includes(r.health)) invalid();
  const search = r.search ? text(r.search, 80).trim() : null;
  return { page: Number(page), pageSize: Number(pageSize), sourceId: r.sourceId ? backupUuid(r.sourceId) : null,
    health: r.health ? r.health as BackupHealth : null, search: search ? '%' + search.replace(/[!%_\[]/g, c => '!' + c) + '%' : null };
}
