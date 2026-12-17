require('./project-storage.cjs')();
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { backup } = require('./backup-bundle.cjs');
const { exportBundle, digest } = require('./backup-envelope.cjs');
const { initializeBackupTarget, publishEncryptedBackup } = require('./backup-offhost.cjs');
const { initializeRetentionCache, planRetention, applyRetention } = require('./backup-retention.cjs');
const root = path.resolve(__dirname, '../..');
const day = 86400000;

async function fixture(count = 3) {
  const base = fs.mkdtempSync(path.join(root, '.runtime/retention-fixture-'));
  const uploads = path.join(base, 'uploads'), configuration = path.join(base, 'configuration');
  fs.mkdirSync(uploads); fs.mkdirSync(configuration);
  fs.writeFileSync(path.join(uploads, 'cv.txt'), 'SYNTHETIC_CV');
  fs.writeFileSync(path.join(configuration, 'release.json'), '{}');
  const keyFile = path.join(base, 'key.bin'); fs.writeFileSync(keyFile, crypto.randomBytes(32));
  const bundle = path.join(base, 'bundle');
  const source = backup({ root, output: bundle, uploads, configuration, keyFile, secrets: [] });
  const cache=initializeRetentionCache({root,directory:path.join(base,'exports'),cacheId:crypto.randomUUID()});
  const target = initializeBackupTarget({ root, directory: path.join(base, 'remote'), targetId: crypto.randomUUID(), mode: 'project-fixture' });
  const entries = [];
  for (let i = 0; i < count; i++) {
    const exportId = crypto.randomUUID();
    const exported = await exportBundle({ root, bundle, expectedManifestHash: source.manifestHash,
      encryptionKeyFile: keyFile, exportId, outputDirectory: path.join(base, 'exports'), maxPlaintextBytes: 1048576, maxCiphertextBytes: 2097152 });
    const transfer = { root, transferId: crypto.randomUUID(), mode: 'project-fixture',
      exportReceipt: path.join(base, 'exports', exportId + '.export.json'),
      expectedExportReceiptHash: digest(path.join(base, 'exports', exportId + '.export.json')),
      receiptDirectory: path.join(base, 'transfers'), maxCiphertextBytes: 2097152,
      target: { directory: path.join(base, 'remote'), markerSha256: target.markerSha256 } };
    const published = await publishEncryptedBackup(transfer);
    entries.push({ transfer, transferReceiptHash: digest(published.receiptFile ?? path.join(base, 'transfers', transfer.transferId + '.transfer.json')) });
    assert.equal(exported.status, 'VERIFIED');
  }
  return { base, entries, keyFile, bundle, config: { root, seriesId: cache.cacheId,
    planId: crypto.randomUUID(), entries, keepNewest: 1, minimumAgeMs: 30 * day,
    cacheDirectory:path.join(base,'exports'),expectedCacheMarkerHash:cache.markerSha256,
    powerShell:{path:process.env.VINTERN_TEST_PWSH_PATH??process.env.VINTERN_TEST_PWSH,sha256:digest(process.env.VINTERN_TEST_PWSH_PATH??process.env.VINTERN_TEST_PWSH)},
    planDirectory: path.join(base, 'plans'), receiptDirectory: path.join(base, 'retention') },
    now: Date.now() + 31 * day };
}
function command(f, plan) { return { root, plan: plan.planFile, expectedPlanHash: digest(plan.planFile), commandId: crypto.randomUUID() }; }
const deps = f => ({ now: () => f.now, allowProjectFixture:true });

test('plans without deleting and expires only old encrypted exports after fresh remote readback', async () => {
  const f = await fixture(), plan = await planRetention(f.config, deps(f));
  assert.equal(plan.candidates.length, 2); assert.equal(plan.retained.length, 1);
  for (const row of [...plan.candidates, ...plan.retained]) assert.ok(fs.existsSync(row.envelope));
  const result = await applyRetention(command(f, plan), deps(f));
  assert.equal(result.status, 'MOCK VERIFIED'); assert.equal(result.deleted.length, 2);
  for (const row of plan.candidates) { assert.equal(fs.existsSync(row.envelope), false); assert.ok(fs.existsSync(row.remoteEnvelope)); }
  assert.ok(fs.existsSync(plan.retained[0].envelope));
  assert.ok(fs.existsSync(f.keyFile)); assert.ok(fs.existsSync(path.join(f.bundle, 'manifest.json')));
  for(const entry of f.entries)assert.equal(digest(path.join(entry.transfer.receiptDirectory,entry.transfer.transferId+'.transfer.json')),entry.transferReceiptHash);
  assert.equal(result.auditEvents, 6);
});
test('keeps recent exports and always preserves the newest successful generation', async () => {
  const f = await fixture(1); f.now = Date.now();
  const p = await planRetention(f.config, deps(f));
  assert.equal(p.candidates.length, 0); assert.equal(p.retained.length, 1);
  const r = await applyRetention(command(f, p), deps(f)); assert.deepEqual(r.deleted, []);
});
test('rejects unpinned, duplicate or unknown transfer authority before creating a plan', async () => {
  const f = await fixture();
  await assert.rejects(planRetention({ ...f.config, entries: [f.entries[0], f.entries[0]] }, deps(f)), /DUPLICATE/);
  const entry = f.entries[0]; entry.transferReceiptHash = '0'.repeat(64);
  await assert.rejects(planRetention(f.config, deps(f)), /CHANGED/);
  assert.equal(fs.existsSync(f.config.planDirectory), false);
});
test('rechecks every remote copy before the first unlink, including the retained newest', async () => {
  const f = await fixture(), p = await planRetention(f.config, deps(f));
  fs.appendFileSync(p.retained[0].remoteEnvelope, 'changed');
  await assert.rejects(applyRetention(command(f, p), deps(f)), /REMOTE|OFFHOST/);
  for (const row of p.candidates) assert.ok(fs.existsSync(row.envelope));
});
test('rejects changed local content and hard links before deleting any export', async () => {
  const f = await fixture(), p = await planRetention(f.config, deps(f));
  fs.appendFileSync(p.candidates[0].envelope, 'tamper');
  await assert.rejects(applyRetention(command(f, p), deps(f)), /CHANGED/);
  for (const row of p.candidates) assert.ok(fs.existsSync(row.envelope));
  const g = await fixture(), q = await planRetention(g.config, deps(g));
  fs.linkSync(q.candidates[0].envelope, path.join(g.base, 'preserved-copy'));
  await assert.rejects(applyRetention(command(g, q), deps(g)), /HARDLINK/);
});
test('bounds deletion bytes, age, catalog size and strict policy fields', async () => {
  const f = await fixture();
  await assert.rejects(planRetention({ ...f.config, maxDeletionBytes: 1 }, deps(f)), /BUDGET/);
  for (const patch of [{ keepNewest: 0 }, { minimumAgeMs: day - 1 }, { unknown: true }, { entries: [] }])
    await assert.rejects(planRetention({ ...f.config, ...patch }, deps(f)), /CONFIGURATION/);
});
test('pins plan contents and refuses expired plans or production fixture claims', async () => {
  const f = await fixture(), p = await planRetention(f.config, deps(f));
  const c = command(f, p); c.expectedPlanHash = '0'.repeat(64);
  await assert.rejects(applyRetention(c, deps(f)), /CHANGED/);
  await assert.rejects(applyRetention(command(f, p), { ...deps(f),now: () => f.now + day }), /EXPIRED/);
  const previous = process.env.NODE_ENV; process.env.NODE_ENV = 'production';
  try { await assert.rejects(applyRetention(command(f, p), deps(f)), /PRODUCTION/); }
  finally { if (previous === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = previous; }
});
test('returns exact terminal command without repeating deletion and rejects changed intent', async () => {
  const f = await fixture(), p = await planRetention(f.config, deps(f)), c = command(f, p);
  const first = await applyRetention(c, deps(f));
  assert.deepEqual(await applyRetention(c, deps(f)), first);
  await assert.rejects(applyRetention({ ...c, expectedPlanHash: '0'.repeat(64) }, deps(f)), /INTENT_CONFLICT|CHANGED/);
});
test('retains uncertain deletion checkpoints and never automatically resumes them', async () => {
  const f = await fixture(), p = await planRetention(f.config, deps(f)), c = command(f, p);
  await assert.rejects(applyRetention(c, { ...deps(f), beforeUnlink: async () => { throw Error('INJECTED_PROCESS_FAILURE'); } }), /INJECTED/);
  for (const row of p.candidates) assert.ok(fs.existsSync(row.envelope));
  await assert.rejects(applyRetention(c, deps(f)), /OUTCOME_UNKNOWN/);
});
test('serializes a plan across competing commands and honors cancellation before unlink', async () => {
  const f = await fixture(), p = await planRetention(f.config, deps(f));
  let release, entered; const gate = new Promise(resolve => release = resolve), ready = new Promise(resolve => entered = resolve);
  const a = applyRetention(command(f, p), { ...deps(f), beforeUnlink: async () => { entered(); await gate; } });
  await ready;
  await assert.rejects(applyRetention(command(f, p), deps(f)), /LOCKED/); release(); await a;
  const g = await fixture(), q = await planRetention(g.config, deps(g)), controller = new AbortController(); controller.abort();
  await assert.rejects(applyRetention(command(g, q), { ...deps(g), signal: controller.signal }), /abort/i);
  for (const row of q.candidates) assert.ok(fs.existsSync(row.envelope));
});
test('refuses an omitted live generation and accepts a later catalog after recorded deletion', async () => {
  const f=await fixture();
  await assert.rejects(planRetention({...f.config,entries:f.entries.slice(0,2)},deps(f)),/CATALOG_CHANGED/);
  const p=await planRetention(f.config,deps(f));await applyRetention(command(f,p),deps(f));
  const ids=new Set(p.retained.map(row=>row.exportId));
  const entries=f.entries.filter(row=>ids.has(JSON.parse(fs.readFileSync(row.transfer.exportReceipt)).exportId));
  const q=await planRetention({...f.config,planId:crypto.randomUUID(),entries},deps(f));assert.equal(q.candidates.length,0);
});
test('does not delete a replacement file even when its ciphertext is byte-identical', async () => {
  const f=await fixture(),p=await planRetention(f.config,deps(f));
  let replacement;
  await assert.rejects(applyRetention(command(f,p),{...deps(f),beforeUnlink:async row=>{
    const saved=path.join(f.base,'original-preserved.vix');fs.renameSync(row.envelope,saved);
    fs.copyFileSync(saved,row.envelope);replacement=row.envelope;
  }}),error=>String(error.stderr).includes('RETENTION_IDENTITY_CHANGED'));
  assert.ok(fs.existsSync(replacement));assert.ok(fs.existsSync(path.join(f.base,'original-preserved.vix')));
});
test('rejects unmarked caches and keeps readback completely read-only when a ready marker is missing',async()=>{
  const f=await fixture();
  await assert.rejects(planRetention({...f.config,expectedCacheMarkerHash:'0'.repeat(64)},deps(f)),/CHANGED/);
  const entry=f.entries[0],receiptFile=path.join(entry.transfer.receiptDirectory,entry.transfer.transferId+'.transfer.json');
  const receipt=JSON.parse(fs.readFileSync(receiptFile)),before=fs.readFileSync(receiptFile);
  fs.unlinkSync(receipt.completionMarker);
  await assert.rejects(planRetention(f.config,deps(f)));
  assert.equal(fs.existsSync(receipt.completionMarker),false);assert.deepEqual(fs.readFileSync(receiptFile),before);
});
test('rejects overlapping partitions, weakened budgets and arbitrary executable paths in pinned plans',async()=>{
  const f=await fixture(),p=await planRetention(f.config,deps(f)),original=fs.readFileSync(p.planFile);
  for(const mutate of [q=>q.candidates.push(q.retained[0]),q=>q.maxDeletionBytes=1,q=>q.minimumAgeMs=1,q=>q.native.script.path=path.join(f.base,'arbitrary.ps1')]){
    const q=JSON.parse(original);mutate(q);fs.writeFileSync(p.planFile,JSON.stringify(q));
    await assert.rejects(applyRetention(command(f,q),deps(f)),/PLAN_INVALID|NATIVE_PATH_INVALID/);
    for(const row of p.candidates)assert.ok(fs.existsSync(row.envelope));
  }
});
test('rejects unknown processing artifacts and expiry reached after verification',async()=>{
  const f=await fixture(),p=await planRetention(f.config,deps(f));
  const orphan=path.join(f.config.cacheDirectory,crypto.randomUUID()+'.export.json');fs.writeFileSync(orphan,'{"status":"PROCESSING"}');
  await assert.rejects(applyRetention(command(f,p),deps(f)),/CATALOG_CHANGED/);fs.unlinkSync(orphan);
  let advanced=false;
  await assert.rejects(applyRetention(command(f,p),{...deps(f),now:()=>advanced?f.now+3600001:f.now,beforeUnlink:async()=>{advanced=true;}}),/EXPIRED/);
  for(const row of p.candidates)assert.ok(fs.existsSync(row.envelope));
});
test('requires explicit fixture authority and rejects remote hard-link aliases without repairing them',async()=>{
  const f=await fixture();
  await assert.rejects(planRetention(f.config,{now:()=>f.now}),/PRODUCTION_OFFHOST_PROOF_REQUIRED/);
  const entry=f.entries[0],receipt=JSON.parse(fs.readFileSync(path.join(entry.transfer.receiptDirectory,entry.transfer.transferId+'.transfer.json')));
  fs.linkSync(receipt.remoteEnvelope,path.join(f.base,'remote-alias'));
  await assert.rejects(planRetention(f.config,deps(f)),/HARDLINK/);
});
test('refuses an in-use export and never reports delete-pending as completed',async()=>{
  const f=await fixture(),p=await planRetention(f.config,deps(f));let fd;
  try {
    await assert.rejects(applyRetention(command(f,p),{...deps(f),beforeUnlink:async row=>{fd=fs.openSync(row.envelope,'r');}}));
    for(const row of p.candidates)assert.ok(fs.existsSync(row.envelope));
  }finally {if(fd!==undefined)fs.closeSync(fd);}
});
test('cannot upgrade fixture evidence by changing the declared proof status',async()=>{
  const f=await fixture(),p=await planRetention(f.config,deps(f));
  p.candidates.forEach(row=>row.status='VERIFIED');p.retained.forEach(row=>row.status='VERIFIED');
  fs.writeFileSync(p.planFile,JSON.stringify(p));
  await assert.rejects(applyRetention(command(f,p),deps(f)),/AUTHORITY_CHANGED/);
  for(const row of p.candidates)assert.ok(fs.existsSync(row.envelope));
});
test('returns terminal history after a legitimate helper revision without requiring deleted artifacts',async()=>{
  const f=await fixture(),p=await planRetention(f.config,deps(f)),c=command(f,p),result=await applyRetention(c,deps(f));
  const stat=fs.statSync,d=fs.lstatSync;fs.lstatSync=function(file,...args){if(String(file)===p.native.script.path)throw Error('HISTORY_MUST_NOT_REVALIDATE_RUNTIME');return d.call(this,file,...args);};
  try{assert.deepEqual(await applyRetention(c,deps(f)),result);}finally{fs.lstatSync=d;fs.statSync=stat;}
});
test('native storage preflight rejects a runtime junction before creating anything in its target',()=>{
  const base=fs.mkdtempSync(path.join(root,'.runtime/retention-storage-fixture-')),project=path.join(base,'project'),target=path.join(base,'protected-target');
  fs.mkdirSync(project);fs.mkdirSync(target);fs.symlinkSync(target,path.join(project,'.runtime'),'junction');
  const ps=process.env.VINTERN_TEST_PWSH_PATH??process.env.VINTERN_TEST_PWSH;
  assert.throws(()=>require('node:child_process').execFileSync(ps,['-NoLogo','-NoProfile','-NonInteractive','-File',path.resolve(__dirname,'../deploy/windows/Use-ReleaseStorage.ps1'),'-ProjectRoot',project],{windowsHide:true,timeout:10000,stdio:'pipe'}));
  assert.deepEqual(fs.readdirSync(target),[]);
});
