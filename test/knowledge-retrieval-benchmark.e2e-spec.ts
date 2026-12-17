import { writeCliLine } from '../src/scripts/cli-output';
import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import source from '../src/database/data-source';
import { ensureRbac } from '../src/bootstrap/ensure-rbac';
import { PermissionsService } from '../src/rbac/permissions.service';
import { UserRole } from '../src/rbac/entities/user-role.entity';
import { GroupMember } from '../src/groups/entities/group-member.entity';
import { GroupRole } from '../src/groups/entities/group-role.entity';
import { Role } from '../src/rbac/entities/role.entity';
import { RolePermission } from '../src/rbac/entities/role-permission.entity';
import { Permission } from '../src/rbac/entities/permission.entity';
import { User } from '../src/users/entities/user.entity';
import { RecruitmentProfile } from '../src/recruitment/entities/recruitment-profile.entity';
import { CareerRolesService } from '../src/career-roles/career-roles.service';
import { KnowledgeStore } from '../src/knowledge/knowledge.store';
import { KnowledgeRetrievalService } from '../src/knowledge/knowledge-retrieval.service';
import { normalizeKnowledgeDraft, serializeKnowledgeSnapshot } from '../src/knowledge/knowledge.policy';
import { validateKnowledgePublication } from '../src/knowledge/knowledge-publication.policy';
import type { KnowledgeDraft, KnowledgeStatus } from '../src/knowledge/knowledge.contracts';

/** Deterministic lexical/provenance benchmark, NOT a semantic quality score.
 * Synthetic SQL records only; no embedding/model/provider or URL is called.
 * The corpus uses the production snapshot serializer/hash and publication
 * validator. Bulk insertion is fixture setup, not an authoring API bypass.
 */
describe('SQL knowledge retrieval synthetic benchmark', () => {
  let db: DataSource, retrieval: KnowledgeRetrievalService, store: KnowledgeStore;
  let admin: string, student: string;
  const prefix = `v2kb-${randomUUID().slice(0, 8)}`;
  const provenance = new Map<string, string>();
  const code = (suffix: string) => `${prefix}-${suffix}`;
  const draft = (patch: Partial<KnowledgeDraft> = {}): KnowledgeDraft => normalizeKnowledgeDraft({
    kind: 'guide', title: 'Synthetic reference guide', summary: 'Evidence from a generated reference fixture.',
    language: 'en', difficulty: 'easy', audience: 'student_safe', purposes: ['mentoring'], roleCodes: [], tags: [],
    sources: [{ title: 'Synthetic source', reference: 'Generated local fixture; no external source content.' }],
    body: { markdown: 'Inspect the stated behavior, test an example and record observed evidence before drawing a conclusion.' },
    ...patch,
  });
  const samples: Array<{ id: string; queryClass: string; elapsedMs: number; itemCount: number; contextCharacters: number }> = [];
  async function measure(id: string, query: string, queryClass = 'lexical') {
    const start = performance.now();
    const result = await retrieval.search(student, 'mentor', {}, query);
    samples.push({ id, queryClass, elapsedMs: Number((performance.now() - start).toFixed(3)),
      itemCount: result.items.length, contextCharacters: result.contextCharacters });
    expect(result.items.length).toBeLessThanOrEqual(5);
    expect(result.contextCharacters).toBeLessThanOrEqual(24000);
    expect(result.contextCharacters).toBe(JSON.stringify(result.items).length);
    for (const item of result.items) {
      if (item.code.startsWith(prefix)) expect(item.sha256).toBe(provenance.get(item.code));
      expect(item).toMatchObject({ trust: 'reference_data', version: expect.any(Number) });
      expect(item.sha256).toMatch(/^[a-f0-9]{64}$/);
    }
    return result;
  }

  beforeAll(async () => {
    const database = process.env.E2E_DB_NAME ?? '';
    if (!/^VIntern_E2E_CI_\d+_\d+$/.test(database) || process.env.DB_HOST !== '127.0.0.1' || source.options.type !== 'mssql') {
      throw new Error('Disposable loopback SQL fixture required.');
    }
    db = new DataSource({ ...source.options, database, synchronize: false, logging: false });
    await db.initialize(); await db.runMigrations({ transaction: 'all' }); await ensureRbac(db);
    const permissions = new PermissionsService(db.getRepository(UserRole), db.getRepository(GroupMember), db.getRepository(GroupRole),
      db.getRepository(Role), db.getRepository(RolePermission), db.getRepository(Permission));
    retrieval = new KnowledgeRetrievalService(db, permissions);
    store = new KnowledgeStore(db, permissions, new CareerRolesService(db, permissions));
    for (const roleCode of ['admin', 'intern']) {
      const id = randomUUID(), role = await db.getRepository(Role).findOneByOrFail({ code: roleCode });
      await db.getRepository(User).insert({ id, email: `${id}@example.invalid`, username: id, displayName: 'Synthetic retrieval benchmark',
        passwordHash: 'not-a-login-fixture', status: 'active' });
      await db.getRepository(UserRole).insert({ userId: id, roleId: role.id });
      if (roleCode === 'admin') admin = id; else student = id;
    }
    await db.getRepository(RecruitmentProfile).insert({ id: randomUUID(), userId: student, selectedRole: 'frontend', status: 'not_started', attemptCount: 0 });
    const fixtures: Array<{ suffix: string; content: KnowledgeDraft; status?: KnowledgeStatus }> = [
      { suffix: 'vi', content: draft({ title: 'Đồng bộ hóa bất đồng bộ zxvietnamguide', language: 'vi' }) },
      { suffix: 'en', content: draft({ title: 'English iterator semantics zxenglishguide' }) },
      { suffix: 'technical', content: draft({ title: 'AbortController cancellation zxtechnicalguide' }) },
      { suffix: 'frontend', content: draft({ title: 'zxscopeguide frontend', roleCodes: ['frontend'] }) },
      { suffix: 'backend', content: draft({ title: 'zxscopeguide backend', roleCodes: ['backend'] }) },
      { suffix: 'staff', content: draft({ title: 'zxscopeguide staff', audience: 'staff_only' }) },
      { suffix: 'private', content: draft({ title: 'zxscopeguide private', audience: 'grading_only' }) },
      { suffix: 'draft', content: draft({ title: 'zxscopeguide unpublished' }), status: 'draft' },
      { suffix: 'archived', content: draft({ title: 'zxscopeguide archived' }), status: 'archived' },
      { suffix: 'paraphrase', content: draft({ title: 'Resolve conflicting transactions under contention' }) },
      { suffix: 'large', content: draft({ title: 'zxlargecontextguide', body: { markdown: 'A large synthetic passage. '.repeat(1200) } }) },
    ];
    for (let i = 0; i < 1000; i++) fixtures.push({ suffix: `filler-${String(i).padStart(4, '0')}`,
      content: draft({ title: `Noise record ${i}`, body: { markdown: `zxfillercorpus ${i}. ` + 'Observe deterministic example behavior and verify the resulting state. '.repeat(2) } }) });
    const rows = fixtures.map(({ suffix, content, status = 'published' }) => {
      validateKnowledgePublication(content);
      const snapshot = serializeKnowledgeSnapshot(code(suffix), 1, status, content);
      provenance.set(code(suffix), snapshot.sha256);
      return { id: randomUUID(), code: code(suffix), status, ...snapshot };
    });
    // Batches keep payload/transaction sizes small while retaining the actual
    // SQL relation, JSON filtering and scoring used by production retrieval.
    for (let offset = 0; offset < rows.length; offset += 100) {
      const batch = JSON.stringify(rows.slice(offset, offset + 100));
      await db.transaction(async (em) => {
        await em.query(`INSERT INTO knowledge_entries(id,code,version,status)
          SELECT id,code,1,status FROM OPENJSON(@0) WITH(id uniqueidentifier,code nvarchar(80),status nvarchar(16))`, [batch]);
        await em.query(`INSERT INTO knowledge_revisions(entryId,version,snapshotJson,sha256,createdBy)
          SELECT id,1,snapshotJson,sha256,@1 FROM OPENJSON(@0)
          WITH(id uniqueidentifier,snapshotJson nvarchar(max),sha256 varchar(64))`, [batch, admin]);
      });
    }
    expect((await db.query('SELECT COUNT(*) n FROM knowledge_entries WHERE code LIKE @0', [`${prefix}-%`]))[0].n).toBe(1011);
  }, 120000);
  afterAll(async () => {
    const elapsed = samples.map((sample) => sample.elapsedMs).sort((a, b) => a - b);
    const percentile = (fraction: number) => elapsed.length ? elapsed[Math.max(0, Math.ceil(elapsed.length * fraction) - 1)] : null;
    writeCliLine('AI_RETRIEVAL_BENCHMARK', JSON.stringify({ datasetVersion: 'synthetic-lexical-v1', corpusRows: 1011,
      modelCalls: 0, semanticQuality: 'NOT_EVALUATED', pricing: 'NOT_APPLICABLE', measurements: samples,
      latencyMs: { p50: percentile(0.5), p95: percentile(0.95), p99: percentile(0.99) },
      scope: 'One disposable SQL instance; request latency includes authorization. No load/scale SLA asserted.' }));
    if (db?.isInitialized) await db.destroy();
  });

  it('retrieves deterministic Vietnamese, accent-insensitive, English and technical lexical fixtures', async () => {
    const cases = [
      ['vietnamese', 'đồng bộ hóa zxvietnamguide', 'vi'],
      ['accent-insensitive', 'dong bo hoa zxvietnamguide', 'vi'],
      ['english', 'iterator zxenglishguide', 'en'],
      ['technical-identifier', 'AbortController zxtechnicalguide', 'technical'],
    ];
    for (const [id, query, expected] of cases) {
      expect((await measure(id, query)).items.map((item) => item.code)).toContain(code(expected));
    }
  });
  it('keeps role, publication and audience eligibility ahead of ranking', async () => {
    const result = await measure('scope', 'zxscopeguide', 'authorization');
    expect(result.items.map((item) => item.code)).toEqual([code('frontend')]);
    await expect(retrieval.search(student, 'mentor', { roleCode: 'backend' }, 'zxscopeguide')).rejects.toBeInstanceOf(BadRequestException);
    await expect(retrieval.search(randomUUID(), 'mentor', {}, 'zxscopeguide')).rejects.toBeInstanceOf(ForbiddenException);
  });
  it('records the lexical paraphrase gap and a negative query without claiming semantic recall', async () => {
    expect((await measure('semantic-paraphrase', 'simultaneous writers collision prevention', 'known-lexical-gap')).items).toHaveLength(0);
    expect((await measure('negative', 'qzxvnonexistentword', 'negative')).items).toHaveLength(0);
  });
  it('enforces top-k and context character bounds with a large corpus and large excerpt', async () => {
    expect((await measure('large-corpus', 'zxfillercorpus', 'top-k')).items).toHaveLength(5);
    const large = await measure('large-excerpt', 'zxlargecontextguide', 'context-bound');
    expect(large.items).toHaveLength(1); expect(large.items[0].truncated).toBe(true);
    expect(Array.from(large.items[0].content).length).toBeLessThanOrEqual(8000);
  });
  it('excludes old versions through actual draft, archive, restore and publication transitions', async () => {
    const saved = await store.saveDraft(admin, code('lifecycle'), null, draft({ title: 'zxlifecycleguide' }));
    const published = await store.publish(admin, saved.code, saved.version); provenance.set(saved.code, published.sha256);
    expect((await measure('published', 'zxlifecycleguide', 'lifecycle')).items).toHaveLength(1);
    const next = await store.saveDraft(admin, saved.code, published.version, draft({ title: 'zxlifecycleguide revised' }));
    expect((await measure('redraft', 'zxlifecycleguide', 'lifecycle')).items).toHaveLength(0);
    const again = await store.publish(admin, next.code, next.version);
    const archived = await store.archive(admin, again.code, again.version);
    expect((await measure('archive', 'zxlifecycleguide', 'lifecycle')).items).toHaveLength(0);
    const restored = await store.restore(admin, archived.code, archived.version, published.version);
    expect((await measure('restore-draft', 'zxlifecycleguide', 'lifecycle')).items).toHaveLength(0);
    const latest = await store.publish(admin, restored.code, restored.version); provenance.set(saved.code, latest.sha256);
    const result = await measure('latest', 'zxlifecycleguide', 'lifecycle');
    expect(result.items[0]).toMatchObject({ code: saved.code, version: latest.version, sha256: latest.sha256 });
  });
});
