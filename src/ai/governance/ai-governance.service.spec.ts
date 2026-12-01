import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { AiGovernanceService } from './ai-governance.service';
import { PermissionsService } from '../../rbac/permissions.service';
import { createHmac } from 'node:crypto';

const ids = {
  subject: '00000000-0000-4000-8000-000000000001',
  requester: '00000000-0000-4000-8000-000000000002',
  reviewer: '00000000-0000-4000-8000-000000000003',
  request: '00000000-0000-4000-8000-000000000004',
};
const input = { dataClass: 'mentor_conversations', subjectId: ids.subject, reasonCode: 'SUBJECT_REQUEST', policyVersion: 'synthetic-approved-v1' };
const row = { id: ids.request, ...input, requestedBy: ids.requester, reviewedBy: ids.reviewer, status: 'approved', legalHold: false };

function fixture(overrides: Record<string, unknown> = {}, admin = true) {
  let record = { ...row };
  const mutations: string[] = [];
  const query = jest.fn(async (sql: string, params: unknown[] = []): Promise<unknown[]> => {
    if (sql.includes('sp_getapplock')) return [{ result: 0 }];
    if (sql.includes('SELECT * FROM ai_data_requests')) return [{ ...record }];
    if (sql.includes('SELECT COUNT(*) n FROM ai_data_requests')) return [{ n: record.legalHold ? 1 : 0 }];
    if (sql.includes('AS activeCount')) return [{ activeCount: 0, affectedCount: 2, exportedCount: 0 }];
    if (sql.includes('SELECT COUNT(*) n FROM ai_restore_tombstones')) return [{ n: 0 }];
    if (sql.includes('UPDATE ai_data_requests SET status=@1')) { record = { ...record, status: String(params[1]) }; }
    if (/^(UPDATE|DELETE|INSERT)/.test(sql.trim())) mutations.push(sql);
    return [];
  });
  const db = { query, transaction: async (work: (em: { query: typeof query }) => Promise<unknown>) => work({ query }) };
  const config = new ConfigService({
    AI_GOVERNANCE_ENABLED: 'true',
    AI_GOVERNANCE_MAINTENANCE_ACK: 'true',
    AI_GOVERNANCE_POLICIES_JSON: JSON.stringify({ mentor_conversations: { version: input.policyVersion, approvedBy: 'synthetic-owner', retentionDays: null, redactionEnabled: true } }),
    AI_GOVERNANCE_SUBJECT_HMAC_KEY: 'synthetic-only-key-with-at-least-32-characters',
    AI_GOVERNANCE_SUBJECT_HMAC_KEY_ID: 'fixture-v1',
    ...overrides,
  });
  return { service: new AiGovernanceService(db as unknown as DataSource, { hasRole: async () => admin } as unknown as PermissionsService, config), query, mutations, setRecord: (value: typeof record) => { record = value; } };
}

describe('Authorized AI data governance candidate', () => {
  it('is disabled by default and forbids non-administrators before any database action', async () => {
    for (const f of [fixture({ AI_GOVERNANCE_ENABLED: undefined }), fixture({}, false)]) {
      await expect(f.service.request(ids.requester, input)).rejects.toThrow();
      expect(f.query).not.toHaveBeenCalled();
    }
  });
  it('requires an exact owner-approved policy and rejects arbitrary request fields', async () => {
    const f = fixture();
    await expect(f.service.request(ids.requester, { ...input, policyVersion: 'unapproved' })).rejects.toThrow();
    await expect(f.service.request(ids.requester, { ...input, sql: 'DELETE users' })).rejects.toThrow();
    expect(f.query).not.toHaveBeenCalled();
  });
  it('rejects redaction without a maintenance acknowledgement before touching any records', async () => {
    const f = fixture({ AI_GOVERNANCE_MAINTENANCE_ACK: undefined });
    await expect(f.service.redact(ids.reviewer, ids.request)).rejects.toThrow('quiesce');
    expect(f.query).not.toHaveBeenCalled();
  });
  it('requires an independent reviewer and does not allow self approval', async () => {
    const f = fixture(); f.setRecord({ ...row, status: 'review_required' });
    await expect(f.service.review(ids.requester, ids.request, { decision: 'approve', reasonCode: 'VERIFIED_SUBJECT_REQUEST' })).rejects.toThrow();
    expect(f.mutations).toHaveLength(0);
  });
  it('requires durable pseudonymous tombstone key management before changing content', async () => {
    const f = fixture({ AI_GOVERNANCE_SUBJECT_HMAC_KEY: undefined });
    await expect(f.service.redact(ids.reviewer, ids.request)).rejects.toThrow('pseudonym');
    expect(f.mutations).toHaveLength(0);
  });
  it('requires an explicit current key identity and rejects incompatible review reasons', async () => {
    const missing = fixture({ AI_GOVERNANCE_SUBJECT_HMAC_KEY_ID: undefined });
    await expect(missing.service.redact(ids.reviewer, ids.request)).rejects.toThrow('key identity');
    expect(missing.mutations).toHaveLength(0);
    for (const decision of [{ decision: 'approve', reasonCode: 'PRESERVATION_REQUIRED' }, { decision: 'reject', reasonCode: 'VERIFIED_SUBJECT_REQUEST' }]) {
      const f = fixture(); f.setRecord({ ...row, status: 'review_required' });
      await expect(f.service.review(ids.reviewer, ids.request, decision)).rejects.toThrow('Invalid governance review');
      expect(f.query).not.toHaveBeenCalled();
    }
  });
  it('signals incomplete bounded history and restore manifests rather than silently truncating', async () => {
    const f = fixture();
    const original = f.query.getMockImplementation()!;
    f.query.mockImplementation(async (sql, params) => {
      if (sql.includes('FROM ai_data_request_events')) return Array.from({ length: 101 }, (_, n) => ({ eventType: `fixture-${n}` }));
      if (sql.includes('FROM ai_restore_tombstones') && !sql.includes('DISTINCT')) return Array.from({ length: 101 }, () => ({ dataClass: 'telemetry', subjectHashKeyId: 'fixture-v1' }));
      return original(sql, params);
    });
    const history = await f.service.history(ids.reviewer, ids.request);
    expect(history).toMatchObject({ complete: false, truncated: true, limit: 100 });
    expect(history.items).toHaveLength(100);
    const manifest = await f.service.restoreTombstones(ids.reviewer, ids.subject);
    expect(manifest).toMatchObject({ complete: false, truncated: true, restoreAllowed: false });
    expect(manifest.items).toHaveLength(100);
  });
  it('finds historic tombstones with bounded retained keys and fails closed for missing or changed versions', async () => {
    const oldKey = 'synthetic-only-key-with-at-least-32-characters';
    const newKey = 'synthetic-rotated-key-with-at-least-32-characters';
    const historic = { subjectHashKeyId: 'fixture-v1', keyCheck: createHmac('sha256', oldKey).update('V-INTERN-governance-key-check-v1').digest('hex') };
    const cases = [
      fixture({ AI_GOVERNANCE_SUBJECT_HMAC_KEY_ID: 'fixture-v2', AI_GOVERNANCE_SUBJECT_HMAC_KEY: newKey, AI_GOVERNANCE_SUBJECT_HMAC_PREVIOUS_KEYS_JSON: JSON.stringify({ 'fixture-v1': oldKey }) }),
      fixture({ AI_GOVERNANCE_SUBJECT_HMAC_KEY_ID: 'fixture-v2', AI_GOVERNANCE_SUBJECT_HMAC_KEY: newKey }),
      fixture({ AI_GOVERNANCE_SUBJECT_HMAC_KEY: newKey }),
    ];
    for (const f of cases) {
      const original = f.query.getMockImplementation()!;
      f.query.mockImplementation(async (sql, params) => sql.includes('SELECT DISTINCT') ? [historic] : sql.includes('SELECT TOP (101)') ? [{ dataClass: 'telemetry', subjectHashKeyId: historic.subjectHashKeyId }] : original(sql, params));
    }
    expect(await cases[0].service.restoreTombstones(ids.reviewer, ids.subject)).toMatchObject({ complete: true, keyVersionsVerified: true, items: [{ dataClass: 'telemetry', subjectHashKeyId: 'fixture-v1' }] });
    const lookup = cases[0].query.mock.calls.find(call => call[0].includes('SELECT TOP (101)'));
    expect(lookup?.[1]).toContain(createHmac('sha256', oldKey).update(ids.subject.toLowerCase()).digest('hex'));
    for (const f of cases.slice(1)) await expect(f.service.restoreTombstones(ids.reviewer, ids.subject)).rejects.toThrow('historic pseudonym key is missing or changed');
  });
  it('does not turn a retention configuration into an automatic expiry permission', async () => {
    const f = fixture(); f.setRecord({ ...row, reasonCode: 'POLICY_EXPIRY' });
    await expect(f.service.redact(ids.reviewer, ids.request)).rejects.toThrow('age-scoped');
    expect(f.mutations).toHaveLength(0);
  });
  it('a dry run exposes only counts and never modifies messages or writes a tombstone', async () => {
    const f = fixture();
    expect(await f.service.preview(ids.reviewer, ids.request)).toMatchObject({ affectedCount: 2, activeCount: 0, automaticDeletion: false });
    expect(f.mutations).toHaveLength(0);
  });
  it('blocks redaction for a legal hold and for active records', async () => {
    const f = fixture(); f.setRecord({ ...row, legalHold: true });
    await expect(f.service.redact(ids.reviewer, ids.request)).rejects.toThrow();
    expect(f.mutations).toHaveLength(0);
    const active = fixture();
    const original = active.query.getMockImplementation()!;
    active.query.mockImplementation(async (sql, params) => sql.includes('AS activeCount') ? [{ activeCount: 1, affectedCount: 2, exportedCount: 0 }] : original(sql, params));
    await expect(active.service.redact(ids.reviewer, ids.request)).rejects.toThrow();
    expect(active.mutations).toHaveLength(0);
  });
  it('redacts allowlisted terminal content, appends audit and a pseudonymous restore tombstone atomically', async () => {
    const f = fixture();
    const result = await f.service.redact(ids.reviewer, ids.request);
    expect(result).toMatchObject({ status: 'redacted', affectedCount: 2, automaticDeletion: false });
    expect(f.mutations.some(x => x.startsWith('UPDATE ai_mentor_messages'))).toBe(true);
    expect(f.mutations.some(x => x.startsWith('INSERT INTO ai_restore_tombstones'))).toBe(true);
    expect(f.mutations.some(x => x.startsWith('INSERT INTO ai_data_request_events'))).toBe(true);
    expect(JSON.stringify(result)).not.toContain(ids.subject);
  });
  it('returns a bounded manual workflow for unsupported stores without implying remote or backup erasure', async () => {
    const f = fixture({ AI_GOVERNANCE_POLICIES_JSON: JSON.stringify({ backups: { version: input.policyVersion, approvedBy: 'synthetic-owner', retentionDays: null, redactionEnabled: true } }) });
    f.setRecord({ ...row, dataClass: 'backups' });
    expect(await f.service.preview(ids.reviewer, ids.request)).toMatchObject({ capability: 'MANUAL_EXTERNAL_ACTION_REQUIRED', automaticDeletion: false });
    await expect(f.service.redact(ids.reviewer, ids.request)).rejects.toThrow();
    expect(f.mutations).toHaveLength(0);
  });
});
