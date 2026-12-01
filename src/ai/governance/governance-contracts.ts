import { z } from 'zod';
import { DATA_CLASSES, type DataClass } from './data-lifecycle';

export const governanceReview = z.discriminatedUnion('decision', [
  z.object({ decision: z.literal('approve'), reasonCode: z.enum(['VERIFIED_SUBJECT_REQUEST', 'APPROVED_POLICY_EXPIRY', 'APPROVED_CORRECTION']) }).strict(),
  z.object({ decision: z.literal('reject'), reasonCode: z.enum(['INSUFFICIENT_AUTHORITY', 'PRESERVATION_REQUIRED']) }).strict(),
]);

const policy = z.object({
  version: z.string().regex(/^[a-zA-Z0-9._-]{1,100}$/),
  approvedBy: z.string().regex(/^[a-zA-Z0-9._-]{1,100}$/),
  // Null deliberately means that no automatic expiry has been authorized.
  retentionDays: z.number().int().min(1).max(36500).nullable(),
  redactionEnabled: z.boolean(),
}).strict();
export type GovernancePolicy = z.infer<typeof policy>;

export function approvedPolicies(raw: unknown): Partial<Record<DataClass, GovernancePolicy>> {
  if (raw === undefined || raw === '') return {};
  const parsed: unknown = typeof raw === 'string' ? JSON.parse(raw) : raw;
  const record = z.record(z.string(), policy).parse(parsed);
  if (Object.keys(record).some(key => !(DATA_CLASSES as readonly string[]).includes(key))) throw Error('Unknown governed data class.');
  return record;
}

export interface GovernanceRequestRow {
  id: string; subjectId: string; dataClass: DataClass; reasonCode: string; policyVersion: string;
  requestedBy: string; reviewedBy: string | null; status: 'review_required' | 'approved' | 'rejected' | 'redacted';
  legalHold: boolean; affectedCount: number | null;
}
export interface GovernanceCounts { activeCount: number; affectedCount: number; exportedCount: number }
