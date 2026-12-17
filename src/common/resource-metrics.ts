import { statfsSync } from 'node:fs';
import { isAbsolute } from 'node:path';

type Counter = number | null;
const counter = (value: unknown): Counter => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
const object = (value: unknown): Record<string, unknown> => value !== null && typeof value === 'object' ? value as Record<string, unknown> : {};

/** Public mssql ConnectionPool getters through the existing TypeORM primary pool. No acquire/query. */
export function sqlPoolSnapshot(source: unknown) {
  const unavailable = { status: 'unavailable' as const, source: 'mssql-primary-pool', size: null, idle: null, borrowed: null, pendingAcquires: null };
  try {
    const db = object(source);
    if (db.isInitialized !== true || object(db.options).type !== 'mssql') return unavailable;
    const pool = object(object(db.driver).master);
    if (pool.connected !== true) return unavailable;
    const size = counter(pool.size), idle = counter(pool.available), borrowed = counter(pool.borrowed), pendingAcquires = counter(pool.pending);
    if (size === null || idle === null || borrowed === null || pendingAcquires === null || idle + borrowed > size) return unavailable;
    return { status: 'available' as const, source: 'mssql-primary-pool', size, idle, borrowed, pendingAcquires };
  } catch { return unavailable; }
}

type FilesystemCounters = { bsize: bigint; blocks: bigint; bfree: bigint; bavail: bigint };
/** Capacity of the filesystem containing project storage; not disk throughput or all mounted drives. */
export function projectDiskSnapshot(root: string, measure: (root: string) => FilesystemCounters = folder => statfsSync(folder, { bigint: true })) {
  const unavailable = { status: 'unavailable' as const, source: 'project-filesystem', totalBytes: null, freeBytes: null, availableBytes: null };
  try {
    if (typeof root !== 'string' || !isAbsolute(root) || root.startsWith('\\\\') || root.startsWith('//')) return unavailable;
    const raw = measure(root), fields = [raw.bsize, raw.blocks, raw.bfree, raw.bavail];
    if (fields.some(value => typeof value !== 'bigint' || value < 0n) || raw.bsize === 0n || raw.bavail > raw.bfree || raw.bfree > raw.blocks) return unavailable;
    const bytes = [raw.blocks, raw.bfree, raw.bavail].map(blocks => blocks * raw.bsize);
    if (bytes.some(value => value > BigInt(Number.MAX_SAFE_INTEGER))) return unavailable;
    return { status: 'available' as const, source: 'project-filesystem', totalBytes: Number(bytes[0]), freeBytes: Number(bytes[1]), availableBytes: Number(bytes[2]) };
  } catch { return unavailable; }
}
