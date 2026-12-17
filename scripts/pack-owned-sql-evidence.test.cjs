require('./project-storage.cjs')();
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {pack,restore,candidates}=require('./pack-owned-sql-evidence.cjs'),root=path.resolve(__dirname,'../..'),database='VIntern_E2E_CI_1234567890987_1';
const sha=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
function fixture(){const directory=fs.mkdtempSync(path.join(root,'.runtime/owned-sql-archives/pack-unit-')),backup=path.join(directory,database+'.bak'),index=path.join(directory,'archive-index.json'),bytes=Buffer.from('Synthetic retention fixture. Not an SQL backup.\n'.repeat(1000));fs.writeFileSync(backup,bytes);const row={database,status:'VERIFIED',disposition:'archived_owned_synthetic_only',backup:{path:path.relative(root,backup),bytes:bytes.length,sha256:sha(bytes)}};fs.writeFileSync(index,JSON.stringify({scope:'Owned disposable failed SQL fixtures only; synthetic policy test',status:'VERIFIED',completedAt:new Date().toISOString(),targets:[row]}));return {directory,backup,index,bytes,row};}
test('keeps every original until gzip round-trip and manifest verification and restores exact bytes into isolated staging',()=>{
 const f=fixture(),result=pack(root,{indices:[f.index],output:path.join(f.directory,'packed'),removeOriginals:true});assert.equal(result.status,'VERIFIED');assert.equal(fs.existsSync(f.backup),false);assert.ok(result.compressedBytes<f.bytes.length);
 const target=path.join(f.directory,'rehydrated','fixture.bak'),restored=restore(root,{manifest:result.manifest,expectedManifestHash:result.manifestSha256,database,target});assert.equal(restored.sha256,sha(f.bytes));assert.deepEqual(fs.readFileSync(target),f.bytes);assert.throws(()=>restore(root,{manifest:result.manifest,expectedManifestHash:result.manifestSha256,database,target}),/Fresh isolated/);
});
test('refuses unknown/primary provenance and changed source without removing evidence',()=>{
 const f=fixture();fs.appendFileSync(f.backup,'changed');assert.throws(()=>candidates(root,[f.index]),/changed/);assert.ok(fs.existsSync(f.backup));
 fs.writeFileSync(f.backup,f.bytes);const report=JSON.parse(fs.readFileSync(f.index));report.targets[0].database='VIntern_PRIMARY';fs.writeFileSync(f.index,JSON.stringify(report));assert.throws(()=>candidates(root,[f.index]),/Primary\/unknown/);assert.ok(fs.existsSync(f.backup));
});
test('keeps original backups when configured for retention and rejects corruption during rehydration',()=>{
 const f=fixture(),result=pack(root,{indices:[f.index],output:path.join(f.directory,'packed'),removeOriginals:false});assert.deepEqual(fs.readFileSync(f.backup),f.bytes);
 const row=JSON.parse(fs.readFileSync(result.manifest)).backups[0];fs.appendFileSync(path.join(root,row.compressed),'corrupt');assert.throws(()=>restore(root,{manifest:result.manifest,expectedManifestHash:result.manifestSha256,database,target:path.join(f.directory,'corrupt.bak')}),/Compressed backup changed/);
});
