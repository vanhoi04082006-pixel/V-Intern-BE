import { randomUUID, createHmac } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import source from '../src/database/data-source';
import { AiGovernanceService } from '../src/ai/governance/ai-governance.service';
import { PermissionsService } from '../src/rbac/permissions.service';

/** Only a disposable SQL fixture and synthetic rows; this suite has no provider or HTTP client. */
describe('SQL2019 authorized redaction and restore tombstones', () => {
  let db: DataSource;
  let service: AiGovernanceService;
  const subject = randomUUID(), other = randomUUID(), requester = randomUUID(), reviewer = randomUUID();
  const key = 'synthetic-fixture-only-key-with-more-than-32-characters';
  const classes = ['mentor_conversations', 'agent_checkpoints', 'tool_receipts', 'ai_outputs', 'telemetry'];
  const config = new ConfigService({
    AI_GOVERNANCE_ENABLED: 'true', AI_GOVERNANCE_MAINTENANCE_ACK: 'true', AI_GOVERNANCE_SUBJECT_HMAC_KEY: key, AI_GOVERNANCE_SUBJECT_HMAC_KEY_ID: 'fixture-v1',
    AI_GOVERNANCE_POLICIES_JSON: JSON.stringify(Object.fromEntries(classes.map(dataClass => [dataClass, { version: 'synthetic-policy-v1', approvedBy: 'fixture-owner', retentionDays: null, redactionEnabled: true }]))),
  });
  const administrators = new Set<string>([requester, reviewer]);
  const permissions = { hasRole: async (actor: string, role: string) => role === 'admin' && administrators.has(actor) } as unknown as PermissionsService;
  async function approved(dataClass: string) {
    const request = await service.request(requester, { subjectId: subject, dataClass, reasonCode: 'SUBJECT_REQUEST', policyVersion: 'synthetic-policy-v1' });
    await service.review(reviewer, request.id, { decision: 'approve', reasonCode: 'VERIFIED_SUBJECT_REQUEST' });
    return request.id;
  }
  beforeAll(async () => {
    const name = process.env.E2E_DB_NAME ?? '';
    if (!/^VIntern_E2E_CI_\d+_\d+$/.test(name) || process.env.DB_HOST !== '127.0.0.1' || source.options.type !== 'mssql') throw Error('Isolated SQL fixture required.');
    db = new DataSource({ ...source.options, database: name, synchronize: false, logging: false });
    await db.initialize(); await db.runMigrations({ transaction: 'all' });
    for (const id of [subject, other]) await db.query("INSERT INTO users(id,email,username,displayName,passwordHash,status) VALUES(@0,@1,@2,N'Synthetic governance user',N'not-authenticatable','active')", [id, `governance-${id}@example.invalid`, `governance-${id}`]);
    service = new AiGovernanceService(db, permissions, config);
  }, 120000);
  afterAll(async () => { if (db?.isInitialized) await db.destroy(); });

  it('requires an independent review, preserves legal holds and redacts only the approved owner', async () => {
    const target = randomUUID(), untouched = randomUUID();
    for (const [id, actor] of [[target, subject], [untouched, other]]) {
      await db.query("INSERT INTO ai_mentor_conversations(id,userId,title,status) VALUES(@0,@1,N'SYNTHETIC-PRIVATE-TITLE','archived')", [id, actor]);
      await db.query("INSERT INTO ai_mentor_messages(id,conversationId,role,content) VALUES(@0,@1,'user',N'SYNTHETIC-PRIVATE-MESSAGE')", [randomUUID(), id]);
    }
    const request = await service.request(requester, { subjectId: subject, dataClass: 'mentor_conversations', reasonCode: 'SUBJECT_REQUEST', policyVersion: 'synthetic-policy-v1' });
    await expect(service.review(requester, request.id, { decision: 'approve', reasonCode: 'VERIFIED_SUBJECT_REQUEST' })).rejects.toMatchObject({ status: 409 });
    await service.review(reviewer, request.id, { decision: 'approve', reasonCode: 'VERIFIED_SUBJECT_REQUEST' });
    await service.hold(reviewer, request.id, true);
    await expect(service.redact(reviewer, request.id)).rejects.toMatchObject({ status: 409 });
    expect((await db.query('SELECT content FROM ai_mentor_messages WHERE conversationId=@0', [target]))[0].content).toBe('SYNTHETIC-PRIVATE-MESSAGE');
    await service.hold(reviewer, request.id, false);
    expect(await service.preview(reviewer, request.id)).toMatchObject({ affectedCount: 2, activeCount: 0 });
    expect(await service.redact(reviewer, request.id)).toMatchObject({ status: 'redacted', affectedCount: 2 });
    expect((await db.query('SELECT content FROM ai_mentor_messages WHERE conversationId=@0', [target]))[0].content).toBe('[redacted]');
    expect((await db.query('SELECT title FROM ai_mentor_conversations WHERE id=@0', [target]))[0].title).toBeNull();
    expect((await db.query('SELECT content FROM ai_mentor_messages WHERE conversationId=@0', [untouched]))[0].content).toBe('SYNTHETIC-PRIVATE-MESSAGE');
    const tombstones = await db.query('SELECT subjectHash,subjectHashKeyId FROM ai_restore_tombstones WHERE requestId=@0', [request.id]);
    expect(tombstones).toHaveLength(1);
    expect(tombstones[0].subjectHash).toBe(createHmac('sha256', key).update(subject.toLowerCase()).digest('hex'));
    expect(tombstones[0].subjectHashKeyId).toBe('fixture-v1');
    expect((await service.restoreTombstones(reviewer, subject)).items).toHaveLength(1);
    expect(await service.redact(reviewer, request.id)).toMatchObject({ replayed: true });
    expect((await db.query('SELECT COUNT(*) n FROM ai_restore_tombstones WHERE requestId=@0', [request.id]))[0].n).toBe(1);
    expect((await service.history(reviewer, request.id)).items.map(row => row.eventType)).toEqual(expect.arrayContaining(['requested', 'approved', 'legal_hold', 'redacted']));
  });

  it('refuses active mentor context and rolls back without leaving a tombstone', async () => {
    const id = randomUUID();
    await db.query("INSERT INTO ai_mentor_conversations(id,userId,status) VALUES(@0,@1,'active')", [id, subject]);
    const request = await approved('mentor_conversations');
    await expect(service.redact(reviewer, request)).rejects.toMatchObject({ status: 409 });
    expect((await db.query('SELECT COUNT(*) n FROM ai_restore_tombstones WHERE requestId=@0', [request]))[0].n).toBe(0);
    await db.query("UPDATE ai_mentor_conversations SET status='archived' WHERE id=@0", [id]);
  });

  it('erases terminal checkpoint payloads, receipts, outputs and pending local traces while preserving accounting rows', async () => {
    const run = randomUUID(), event = randomUUID();
    await db.query("INSERT INTO agent_runs(id,actorId,requestId,requestHash,agentId,agentVersion,promptVersion,policyVersion,status,inputJson,outputJson) VALUES(@0,@1,@2,@3,'knowledge-assistant','fixture-v1','fixture-v1','fixture-v1','succeeded',N'{\"private\":\"SYNTHETIC\"}',N'{\"answer\":\"SYNTHETIC\"}')", [run, subject, randomUUID(), 'a'.repeat(64)]);
    await db.query("INSERT INTO agent_checkpoints(runId,namespace,checkpointId,checkpointJson,metadataJson,payloadHash) VALUES(@0,'fixture','fixture',N'{\"private\":\"SYNTHETIC\"}',N'{}',@1)", [run, 'b'.repeat(64)]);
    await db.query("INSERT INTO agent_checkpoint_writes(runId,namespace,checkpointId,taskId,writeIndex,taskPath,channel,valueJson,valueHash) VALUES(@0,'fixture','fixture','fixture',0,'fixture','fixture',N'{\"private\":\"SYNTHETIC\"}',@1)", [run, 'c'.repeat(64)]);
    await db.query("INSERT INTO agent_tool_receipts(runId,callKey,toolName,argsHash,resultJson,resultHash) VALUES(@0,'fixture','fixture',@1,N'{\"private\":\"SYNTHETIC\"}',@1)", [run, 'd'.repeat(64)]);
    await db.query("INSERT INTO agent_events(id,runId,eventType,metadataJson,exportPayload,exportStatus) VALUES(@0,@1,'fixture',N'{\"private\":\"SYNTHETIC\"}',N'{}','pending')", [event, run]);
    for (const dataClass of ['agent_checkpoints', 'tool_receipts', 'ai_outputs', 'telemetry']) await service.redact(reviewer, await approved(dataClass));
    expect((await db.query('SELECT COUNT(*) n FROM agent_checkpoints WHERE runId=@0', [run]))[0].n).toBe(0);
    expect((await db.query('SELECT COUNT(*) n FROM agent_checkpoint_writes WHERE runId=@0', [run]))[0].n).toBe(0);
    expect(JSON.parse((await db.query('SELECT resultJson FROM agent_tool_receipts WHERE runId=@0', [run]))[0].resultJson)).toEqual({ redacted: true });
    expect((await db.query('SELECT inputJson,outputJson,status FROM agent_runs WHERE id=@0', [run]))[0]).toMatchObject({ inputJson: '{}', outputJson: null, status: 'cancelled' });
    expect((await db.query('SELECT metadataJson,exportPayload,exportStatus FROM agent_events WHERE id=@0', [event]))[0]).toMatchObject({ metadataJson: '{}', exportPayload: null, exportStatus: 'redacted' });
    expect((await db.query('SELECT COUNT(*) n FROM ai_restore_tombstones WHERE subjectHash=@0', [createHmac('sha256', key).update(subject.toLowerCase()).digest('hex')]))[0].n).toBe(5);
    // Accounting tables are neither read nor mutated by a redaction adapter.
    expect((await db.query('SELECT COUNT(*) n FROM agent_runs WHERE id=@0', [run]))[0].n).toBe(1);
  });
  it('qualifies versioned restore lookup and refuses a lost historic key after rotation', async () => {
    const rotated = (previous?: string) => new AiGovernanceService(db, permissions, new ConfigService({
      AI_GOVERNANCE_ENABLED: 'true', AI_GOVERNANCE_SUBJECT_HMAC_KEY_ID: 'fixture-v2',
      AI_GOVERNANCE_SUBJECT_HMAC_KEY: 'synthetic-rotated-key-with-more-than-32-characters',
      AI_GOVERNANCE_SUBJECT_HMAC_PREVIOUS_KEYS_JSON: previous,
    }));
    expect((await rotated(JSON.stringify({ 'fixture-v1': key })).restoreTombstones(reviewer, subject))).toMatchObject({ complete: true, keyVersionsVerified: true, items: expect.any(Array) });
    expect((await rotated(JSON.stringify({ 'fixture-v1': key })).restoreTombstones(reviewer, subject)).items).toHaveLength(5);
    await expect(rotated().restoreTombstones(reviewer, subject)).rejects.toMatchObject({ status: 409 });
  });
  it('reports incomplete audit and restore windows above their bounded limit', async () => {
    const request = await approved('telemetry');
    await db.query("INSERT INTO ai_data_request_events(id,requestId,actorId,eventType,reasonCode,affectedCount) SELECT TOP (101) NEWID(),@0,@1,'fixture','SYNTHETIC_FIXTURE',0 FROM sys.all_objects", [request, reviewer]);
    expect(await service.history(reviewer, request)).toMatchObject({ complete: false, truncated: true, limit: 100, items: expect.any(Array) });
    expect((await service.history(reviewer, request)).items).toHaveLength(100);
    const many = randomUUID(), hash = createHmac('sha256', key).update(many.toLowerCase()).digest('hex');
    const check = createHmac('sha256', key).update('V-INTERN-governance-key-check-v1').digest('hex');
    await db.query(`DECLARE @fixtures TABLE(id uniqueidentifier NOT NULL);
      INSERT INTO @fixtures SELECT TOP (101) NEWID() FROM sys.all_objects;
      INSERT INTO ai_data_requests(id,subjectId,dataClass,reasonCode,policyVersion,requestedBy,reviewedBy,status,redactedBy,redactedAt,affectedCount)
      SELECT id,@0,'telemetry','SUBJECT_REQUEST','synthetic-policy-v1',@1,@2,'redacted',@2,SYSUTCDATETIME(),0 FROM @fixtures;
      INSERT INTO ai_restore_tombstones(id,subjectHash,subjectHashKeyId,keyCheck,dataClass,policyVersion,requestId)
      SELECT NEWID(),@3,'fixture-v1',@4,'telemetry','synthetic-policy-v1',id FROM @fixtures;`, [many, requester, reviewer, hash, check]);
    const manifest = await service.restoreTombstones(reviewer, many);
    expect(manifest).toMatchObject({ complete: false, truncated: true, restoreAllowed: false, manualRestoreReviewRequired: true });
    expect(manifest.items).toHaveLength(100);
  });
});
