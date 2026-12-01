import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource, EntityManager } from 'typeorm';
import { randomUUID, createHmac, timingSafeEqual } from 'node:crypto';
import { PermissionsService } from '../../rbac/permissions.service';
import { safeGovernanceRequest } from './data-lifecycle';
import { approvedPolicies, governanceReview, type GovernanceRequestRow, type GovernancePolicy } from './governance-contracts';
import { governedCounts, locallyRedactable, redactGovernedStore } from './governed-ai-store';

const uuid = (value: string) => typeof value === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(value);
const keyId = (value: unknown): value is string => typeof value === 'string' && /^[a-z0-9][a-z0-9._-]{0,31}$/.test(value);
const keyCheck = (key: string) => createHmac('sha256', key).update('V-INTERN-governance-key-check-v1').digest('hex');
interface GovernanceKey { id: string; key: string; check: string }
/** Disabled candidate. No timer, cron, startup purge or domain-decision mutation is registered. */
@Injectable()
export class AiGovernanceService {
  constructor(private readonly db: DataSource, private readonly permissions: PermissionsService, private readonly config: ConfigService) {}

  private async authorize(actor: string): Promise<void> {
    if (!uuid(actor) || !await this.permissions.hasRole(actor, 'admin')) throw new ForbiddenException('Data governance requires an administrator.');
    if (this.config.get<string>('AI_GOVERNANCE_ENABLED') !== 'true') throw new ForbiddenException('Data governance workflow is disabled pending approved policy and migration.');
  }
  private policy(input: Pick<GovernanceRequestRow, 'dataClass' | 'policyVersion'>): GovernancePolicy {
    let selected: GovernancePolicy | undefined;
    try { selected = approvedPolicies(this.config.get<unknown>('AI_GOVERNANCE_POLICIES_JSON'))[input.dataClass]; }
    catch { throw new ForbiddenException('The approved governance policy configuration is invalid.'); }
    if (!selected || selected.version !== input.policyVersion) throw new ForbiddenException('An exact owner-approved policy is required.');
    return selected;
  }
  private keyRing(): { current: GovernanceKey; keys: GovernanceKey[] } {
    const id = this.config.get<unknown>('AI_GOVERNANCE_SUBJECT_HMAC_KEY_ID');
    if (!keyId(id)) throw new ForbiddenException('An explicit subject pseudonym key identity is required.');
    const key = this.config.get<string>('AI_GOVERNANCE_SUBJECT_HMAC_KEY', '');
    if (typeof key !== 'string' || Buffer.byteLength(key) < 32 || Buffer.byteLength(key) > 4096) throw new ForbiddenException('A separately managed subject pseudonym key is required.');
    const current = { id, key, check: keyCheck(key) };
    let previous: Record<string, unknown>;
    try {
      const raw = this.config.get<string>('AI_GOVERNANCE_SUBJECT_HMAC_PREVIOUS_KEYS_JSON', '{}');
      if (typeof raw !== 'string' || Buffer.byteLength(raw) > 32768) throw Error();
      const parsed: unknown = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || Object.keys(parsed).length > 8) throw Error();
      previous = parsed as Record<string, unknown>;
    } catch { throw new ForbiddenException('The bounded previous pseudonym key ring is invalid.'); }
    const keys = [current];
    for (const [oldId, oldKey] of Object.entries(previous)) {
      if (!keyId(oldId) || oldId === id || typeof oldKey !== 'string' || Buffer.byteLength(oldKey) < 32 || Buffer.byteLength(oldKey) > 4096) throw new ForbiddenException('The bounded previous pseudonym key ring is invalid.');
      keys.push({ id: oldId, key: oldKey, check: keyCheck(oldKey) });
    }
    return { current, keys };
  }
  private async verifyKeyRing(em: Pick<EntityManager, 'query'>, ring: ReturnType<AiGovernanceService['keyRing']>): Promise<void> {
    const rows: Array<{ subjectHashKeyId: string; keyCheck: string }> = await em.query('SELECT DISTINCT TOP (10) subjectHashKeyId,keyCheck FROM ai_restore_tombstones');
    if (rows.length > 9) throw new ConflictException('A separately reviewed tombstone key migration is required.');
    for (const row of rows) {
      const configured = ring.keys.find(key => key.id === row.subjectHashKeyId);
      if (!configured || !/^[a-f0-9]{64}$/.test(row.keyCheck) || !timingSafeEqual(Buffer.from(configured.check, 'hex'), Buffer.from(row.keyCheck, 'hex'))) throw new ConflictException('A required historic pseudonym key is missing or changed; restore and redaction are blocked.');
    }
  }
  private subjectHash(subjectId: string, key: GovernanceKey): string {
    return createHmac('sha256', key.key).update(subjectId.toLowerCase()).digest('hex');
  }
  private maximumRows(): number {
    const maximum = Number(this.config.get('AI_GOVERNANCE_MAX_ROWS', 1000));
    if (!Number.isSafeInteger(maximum) || maximum < 1 || maximum > 10000) throw new ForbiddenException('Invalid bounded redaction configuration.');
    return maximum;
  }
  private async subjectLock(em: EntityManager, subjectId: string, dataClass: string): Promise<void> {
    const [lock]: Array<{ result: number }> = await em.query("DECLARE @r int;EXEC @r=sys.sp_getapplock @Resource=@0,@LockMode='Exclusive',@LockOwner='Transaction',@LockTimeout=5000;SELECT @r result", [`ai-governance:${subjectId.toLowerCase()}:${dataClass}`]);
    if (!lock || lock.result < 0) throw new ConflictException('A governance operation is already in progress.');
  }
  private async lockedRequest(em: EntityManager, id: string): Promise<GovernanceRequestRow> {
    if (!uuid(id)) throw new NotFoundException('Governance request not found.');
    const [observed]: GovernanceRequestRow[] = await em.query('SELECT * FROM ai_data_requests WHERE id=@0', [id]);
    if (!observed) throw new NotFoundException('Governance request not found.');
    await this.subjectLock(em, observed.subjectId, observed.dataClass);
    const [row]: GovernanceRequestRow[] = await em.query('SELECT * FROM ai_data_requests WITH(UPDLOCK,HOLDLOCK) WHERE id=@0', [id]);
    if (!row) throw new NotFoundException('Governance request not found.');
    this.policy(row);
    return row;
  }
  private async audit(em: EntityManager, requestId: string, actor: string, event: string, reason: string, affected: number | null = null): Promise<void> {
    await em.query('INSERT INTO ai_data_request_events(id,requestId,actorId,eventType,reasonCode,affectedCount) VALUES(@0,@1,@2,@3,@4,@5)', [randomUUID(), requestId, actor, event, reason, affected]);
  }
  async request(actor: string, raw: unknown) {
    await this.authorize(actor);
    let input: ReturnType<typeof safeGovernanceRequest>;
    try { input = safeGovernanceRequest(raw); } catch { throw new BadRequestException('Invalid governance request.'); }
    this.policy(input);
    const id = randomUUID();
    await this.db.transaction(async em => {
      await this.subjectLock(em, input.subjectId, input.dataClass);
      await em.query("INSERT INTO ai_data_requests(id,subjectId,dataClass,reasonCode,policyVersion,requestedBy,status) VALUES(@0,@1,@2,@3,@4,@5,'review_required')", [id, input.subjectId, input.dataClass, input.reasonCode, input.policyVersion, actor]);
      await this.audit(em, id, actor, 'requested', input.reasonCode);
    });
    return { id, status: 'review_required', automaticDeletion: false };
  }
  async review(actor: string, requestId: string, raw: unknown) {
    await this.authorize(actor);
    const result = governanceReview.safeParse(raw);
    if (!result.success) throw new BadRequestException('Invalid governance review.');
    return this.db.transaction(async em => {
      const row = await this.lockedRequest(em, requestId);
      if (row.status !== 'review_required' || row.requestedBy.toLowerCase() === actor.toLowerCase()) throw new ConflictException('An independent reviewer is required for a pending request.');
      if (result.data.decision === 'approve' && row.legalHold) throw new ConflictException('A legal hold prevents approval.');
      const status = result.data.decision === 'approve' ? 'approved' : 'rejected';
      await em.query('UPDATE ai_data_requests SET status=@1,reviewedBy=@2,reviewReasonCode=@3,updatedAt=SYSUTCDATETIME() WHERE id=@0', [requestId, status, actor, result.data.reasonCode]);
      await this.audit(em, requestId, actor, status, result.data.reasonCode);
      return { id: requestId, status, automaticDeletion: false };
    });
  }
  async hold(actor: string, requestId: string, active: boolean) {
    await this.authorize(actor);
    if (typeof active !== 'boolean') throw new BadRequestException('A boolean legal hold is required.');
    await this.db.transaction(async em => {
      const row = await this.lockedRequest(em, requestId);
      if (row.status === 'redacted') throw new ConflictException('A hold cannot recover already redacted content.');
      await em.query('UPDATE ai_data_requests SET legalHold=@1,updatedAt=SYSUTCDATETIME() WHERE id=@0', [requestId, active]);
      await this.audit(em, requestId, actor, 'legal_hold', active ? 'LEGAL_HOLD_SET' : 'LEGAL_HOLD_RELEASED');
    });
    return { id: requestId, legalHold: active };
  }
  async preview(actor: string, requestId: string) {
    await this.authorize(actor);
    return this.db.transaction(async em => {
      const row = await this.lockedRequest(em, requestId);
      if (!locallyRedactable.has(row.dataClass)) return { id: requestId, capability: 'MANUAL_EXTERNAL_ACTION_REQUIRED', automaticDeletion: false };
      const counts = await governedCounts(em, row.subjectId, row.dataClass);
      const maximum = this.maximumRows();
      return { id: requestId, dataClass: row.dataClass, capability: 'LOCAL_REDACTION_CANDIDATE', ...counts, countsOnly: true, truncated: false, rowLimit: maximum, exceedsRowLimit: counts.affectedCount > maximum, legalHold: row.legalHold, automaticDeletion: false, externalErasure: counts.exportedCount ? 'REVIEW_REQUIRED' : 'NOT_VERIFIED', backupErasure: 'RESTORE_TOMBSTONE_REQUIRED' };
    });
  }
  async redact(actor: string, requestId: string) {
    await this.authorize(actor);
    if (this.config.get<string>('AI_GOVERNANCE_MAINTENANCE_ACK') !== 'true') throw new ForbiddenException('Redaction requires operators to quiesce application writers and exporters first.');
    const maximum = this.maximumRows();
    return this.db.transaction(async em => {
      const row = await this.lockedRequest(em, requestId);
      if (row.status === 'redacted') return { id: requestId, status: 'redacted', affectedCount: row.affectedCount, automaticDeletion: false, replayed: true };
      if (row.status !== 'approved' || !row.reviewedBy || row.requestedBy.toLowerCase() === row.reviewedBy.toLowerCase()) throw new ConflictException('Independent approval is required before redaction.');
      if (!this.policy(row).redactionEnabled || !locallyRedactable.has(row.dataClass)) throw new ConflictException('This store requires a separately authorized domain or external workflow.');
      if (row.reasonCode === 'POLICY_EXPIRY') throw new ConflictException('Expiry-driven redaction requires a separately qualified age-scoped workflow.');
      const [holds]: Array<{ n: number }> = await em.query('SELECT COUNT(*) n FROM ai_data_requests WITH(UPDLOCK,HOLDLOCK) WHERE subjectId=@0 AND dataClass=@1 AND legalHold=1', [row.subjectId, row.dataClass]);
      if (row.legalHold || holds.n > 0) throw new ConflictException('A subject legal hold prevents redaction.');
      const counts = await governedCounts(em, row.subjectId, row.dataClass);
      if (!Number.isSafeInteger(counts.affectedCount) || counts.affectedCount > maximum || counts.activeCount !== 0) throw new ConflictException('Active records or the bounded row limit prevent redaction.');
      // Serialize key registration/checking across subjects before any content mutation.
      await this.subjectLock(em, 'keyring', 'v1');
      const ring = this.keyRing();
      await this.verifyKeyRing(em, ring);
      const hash = this.subjectHash(row.subjectId, ring.current);
      await redactGovernedStore(em, row.subjectId, row.dataClass);
      await em.query('INSERT INTO ai_restore_tombstones(id,subjectHash,subjectHashKeyId,keyCheck,dataClass,policyVersion,requestId) VALUES(@0,@1,@2,@3,@4,@5,@6)', [randomUUID(), hash, ring.current.id, ring.current.check, row.dataClass, row.policyVersion, requestId]);
      await em.query('UPDATE ai_data_requests SET status=@1,redactedBy=@2,redactedAt=SYSUTCDATETIME(),affectedCount=@3,updatedAt=SYSUTCDATETIME() WHERE id=@0', [requestId, 'redacted', actor, counts.affectedCount]);
      await this.audit(em, requestId, actor, 'redacted', row.reasonCode, counts.affectedCount);
      return { id: requestId, status: 'redacted', affectedCount: counts.affectedCount, automaticDeletion: false, externalErasure: counts.exportedCount ? 'REVIEW_REQUIRED' : 'NOT_VERIFIED', backupErasure: 'RESTORE_TOMBSTONE_REQUIRED' };
    });
  }
  async restoreTombstones(actor: string, subjectId: string) {
    await this.authorize(actor);
    if (!uuid(subjectId)) throw new BadRequestException('Invalid subject identifier.');
    const ring = this.keyRing();
    await this.verifyKeyRing(this.db, ring);
    const clauses = ring.keys.map((_, i) => `(subjectHashKeyId=@${i * 2} AND subjectHash=@${i * 2 + 1})`).join(' OR ');
    const parameters = ring.keys.flatMap(key => [key.id, this.subjectHash(subjectId, key)]);
    const rows: Array<{ dataClass: string; policyVersion: string; subjectHashKeyId: string; createdAt: Date }> = await this.db.query(`SELECT TOP (101) dataClass,policyVersion,subjectHashKeyId,createdAt FROM ai_restore_tombstones WHERE ${clauses} ORDER BY createdAt,id`, parameters);
    return { items: rows.slice(0, 100), limit: 100, complete: rows.length <= 100, truncated: rows.length > 100, restoreAllowed: false, manualRestoreReviewRequired: true, keyVersionsVerified: true };
  }
  async history(actor: string, requestId: string) {
    await this.authorize(actor);
    if (!uuid(requestId)) throw new NotFoundException('Governance request not found.');
    const rows: Array<{ eventType: string; reasonCode: string; affectedCount: number | null; createdAt: Date }> = await this.db.query('SELECT TOP (101) eventType,reasonCode,affectedCount,createdAt FROM ai_data_request_events WHERE requestId=@0 ORDER BY createdAt DESC,id DESC', [requestId]);
    return { items: rows.slice(0, 100).reverse(), limit: 100, complete: rows.length <= 100, truncated: rows.length > 100, window: 'LATEST' };
  }
}
