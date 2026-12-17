require('./project-storage.cjs')();
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {candidates,validateFiles,verifiedBackup}=require('./archive-owned-sql-fixtures.cjs');
const root=path.resolve(__dirname,'../..'),fixture=fs.mkdtempSync(path.join(root,'.runtime','fixture-archive-policy-unit-')),database='VIntern_E2E_CI_1234567890123_1';
test('refuses primary names, unfinished reports and unknown report provenance before SQL is called',()=>{
 const report=path.join(fixture,'report.json'),write=value=>fs.writeFileSync(report,JSON.stringify(value));
 write({scope:'Other project',completedAt:'2026-12-04T00:00:00Z',suites:[]});assert.throws(()=>candidates(root,[report]),/Completed owned/);
 write({scope:'Fresh real SQL database per selected suite',suites:[]});assert.throws(()=>candidates(root,[report]),/Completed owned/);
 write({scope:'Fresh real SQL database per selected suite',completedAt:'2026-12-04T00:00:00Z',suites:[{database:'VIntern_PRIMARY',success:false,fixtureDisposition:'retained'}]});assert.throws(()=>candidates(root,[report]),/Primary/);
});
test('accepts only exact owned SQL directories and rejects another database or drive',()=>{
 const files=[{physical_name:path.join(root,'.runtime','sql',database,'data.mdf'),type:0,bytes:8192},{physical_name:path.join(root,'.runtime','sql',database,'log.ldf'),type:1,bytes:8192}];
 assert.equal(validateFiles(root,database,files),path.join(root,'.runtime','sql',database)+path.sep);
 assert.throws(()=>validateFiles(root,database,[{...files[0],physical_name:path.join(root,'.runtime','sql','another','data.mdf')},files[1]]),/exact owned/);
 assert.throws(()=>validateFiles(root,database,[{...files[0],physical_name:'C:\\not-owned.mdf'},files[1]]),/inside/);
});
test('retains source unless backup provenance, checksum verification and exact byte hash agree',()=>{
 const file=path.join(fixture,'synthetic-policy-fixture.bak');fs.writeFileSync(file,'Policy unit fixture, not a real SQL backup');const sha256=crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
 const report={sourceDatabase:database,status:'VERIFIED',verifyOnly:'VERIFIED',backup:file,sha256};
 assert.equal(verifiedBackup(root,fixture,database,report).sha256,sha256);
 assert.throws(()=>verifiedBackup(root,fixture,database,{...report,verifyOnly:'FAILED'}),/Verified/);
 assert.throws(()=>verifiedBackup(root,fixture,database,{...report,sourceDatabase:'VIntern_PRIMARY'}),/Verified/);
 fs.appendFileSync(file,'tampered');assert.throws(()=>verifiedBackup(root,fixture,database,report),/Verified/);
});
