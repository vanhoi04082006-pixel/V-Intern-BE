require('./project-storage.cjs')();
const test=require('node:test'),assert=require('node:assert/strict');
const {regressionScopeStatus}=require('./capture-development-evidence.cjs');
const qualification=()=>({sql:{status:'VERIFIED',currentSourceAffectedSuitesPending:[]},browser:{status:'VERIFIED'}});
test('complete SQL/browser evidence permits the aggregate gate only with no pending source',()=>{
 assert.equal(regressionScopeStatus(qualification(),{}),'VERIFIED');
});
test('pending native tooling cannot be hidden by historical SQL/browser passes',()=>{
 assert.equal(regressionScopeStatus(qualification(),{pendingToolQualification:['backupRestore']}),'NOT VERIFIED');
});
test('pending full application gates invalidate the aggregate',()=>{
 assert.equal(regressionScopeStatus(qualification(),{pendingSourceQualification:['backendUnit']}),'NOT VERIFIED');
});
test('affected SQL suites invalidate an otherwise green aggregate',()=>{
 const q=qualification();q.sql.currentSourceAffectedSuitesPending=['cv-monitor-browser.sql-spec.ts'];
 assert.equal(regressionScopeStatus(q,{}),'NOT VERIFIED');
});
test('SAFE_STOP and missing evidence cannot imply regression acceptance',()=>{
 const q=qualification();q.browser.status='SAFE_STOP';assert.equal(regressionScopeStatus(q,{}),'NOT VERIFIED');
 assert.equal(regressionScopeStatus({},{}),'NOT VERIFIED');
});
test('malformed pending-gate records fail closed',()=>{
 for(const value of [null,{},'',false,0]){
  for(const key of ['pendingSourceQualification','pendingToolQualification'])assert.equal(regressionScopeStatus(qualification(),{[key]:value}),'NOT VERIFIED');
  const q=qualification();q.sql.currentSourceAffectedSuitesPending=value;assert.equal(regressionScopeStatus(q,{}),'NOT VERIFIED');
 }
 assert.equal(regressionScopeStatus(qualification(),null),'NOT VERIFIED');
});
test('empty pending lists cannot hide a failed native tooling qualification',()=>{
 for(const tooling of [null,{status:'FAILED'},{status:'SAFE_STOP'},{status:'NOT VERIFIED'}])assert.equal(regressionScopeStatus({...qualification(),tooling},{pendingToolQualification:[]}), 'NOT VERIFIED');
 assert.equal(regressionScopeStatus({...qualification(),tooling:{status:'VERIFIED'}},{pendingToolQualification:[]}), 'VERIFIED');
});
test('native evidence requires exact current source/log pins and executed resource-qualified assertions',()=>{
 const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),{nativeToolStatus}=require('./capture-development-evidence.cjs');
 const directory=fs.mkdtempSync(path.join(path.resolve(__dirname,'../..'),'.runtime/native-proof-')),sha=value=>crypto.createHash('sha256').update(value).digest('hex');
 const names=['scripts/backup-restore-job.cjs','scripts/backup-restore-process.cjs','scripts/backup-restore-job.test.cjs','scripts/backup-sql-process.cjs','scripts/backup-sql-restore-process.test.cjs','scripts/backup-bundle.cjs','scripts/backup-restored-files.test.cjs','scripts/bounded-test-process.cjs','scripts/capture-development-evidence.cjs','scripts/project-storage.cjs','scripts/release-package.cjs','scripts/development-evidence-policy.test.cjs','scripts/requirements-traceability.cjs','scripts/requirements-traceability.test.cjs','deploy/windows/Backup-VInternSql.ps1','deploy/windows/Use-ReleaseStorage.ps1'];
 const source={};for(const name of names){const file=path.join(directory,'V-INTERN-BE',name);fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,'synthetic validator fixture, never executed');source[name]=sha(fs.readFileSync(file));}
 const log=path.join(directory,'native.log');fs.writeFileSync(log,'# pass 179\n# fail 0\n# skipped 0\n# cancelled 0\n# todo 0\n');
 const record={status:'VERIFIED',testsExecuted:true,sourceUnchanged:true,passed:179,expectedTests:179,failed:0,source,guard:{exitCode:0,safeStop:null,observedMinimumAvailableRamBytes:805306368,observedMinimumAvailableDiskBytes:1073741824},log,logSha256:sha(fs.readFileSync(log))};
 assert.equal(nativeToolStatus(record,directory),'VERIFIED');
 for(const name of ['scripts/requirements-traceability.cjs','scripts/requirements-traceability.test.cjs']){const unpinned={...source};delete unpinned[name];assert.equal(nativeToolStatus({...record,source:unpinned},directory),'NOT VERIFIED');}
 for(const patch of [{testsExecuted:false},{passed:178,expectedTests:178},{sourceUnchanged:false},{source:{}},{guard:{exitCode:0,safeStop:null}},{guard:{...record.guard,safeStop:'RAM'}},{guard:{...record.guard,observedMinimumAvailableDiskBytes:1073741823}}])assert.equal(nativeToolStatus({...record,...patch},directory),'NOT VERIFIED');
 fs.appendFileSync(path.join(directory,'V-INTERN-BE',names[0]),'changed');assert.equal(nativeToolStatus(record,directory),'NOT VERIFIED');
 fs.writeFileSync(path.join(directory,'V-INTERN-BE',names[0]),'synthetic validator fixture, never executed');fs.appendFileSync(log,'tampered');assert.equal(nativeToolStatus(record,directory),'NOT VERIFIED');
});
