require('./project-storage.cjs')();
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {runBackupJob}=require('./backup-job.cjs'),{inspectBackup}=require('./backup-monitor.cjs');
const root=path.resolve(__dirname,'../..'),fixture=fs.mkdtempSync(path.join(root,'.runtime/backup-job-fixture-'));
const uploads=path.join(fixture,'uploads'),configuration=path.join(fixture,'configuration'),keyFile=path.join(fixture,'key.bin'),outputDirectory=path.join(fixture,'bundles'),receiptDirectory=path.join(fixture,'receipts');
fs.mkdirSync(uploads);fs.mkdirSync(configuration);fs.writeFileSync(path.join(uploads,'cv'),'synthetic CV');fs.writeFileSync(path.join(configuration,'release.json'),'{}');fs.writeFileSync(keyFile,crypto.randomBytes(32));
const config={root,uploads,configuration,keyFile,secrets:[],outputDirectory,receiptDirectory};
let successful;
test('persists a real verified bundle receipt and connects it to health monitoring',()=>{
 successful=runBackupJob({...config,jobId:crypto.randomUUID()});assert.equal(successful.status,'VERIFIED');
 assert.equal(successful.sqlRestore,'NOT VERIFIED');assert.equal(successful.offHostCopy,'NOT VERIFIED');
 assert.equal(inspectBackup({root,bundle:successful.bundle,expectedManifestHash:successful.manifestHash,lastAttemptReceipt:successful.receiptFile}).health,'healthy');
});
test('exact completed replay returns the same receipt without copying again',()=>{
 const receiptBytes=fs.readFileSync(successful.receiptFile),before=fs.statSync(path.join(successful.bundle,'manifest.json')).mtimeMs;
 assert.deepEqual(runBackupJob({...config,jobId:successful.jobId}),successful);
 assert.deepEqual(fs.readFileSync(successful.receiptFile),receiptBytes);assert.equal(fs.statSync(path.join(successful.bundle,'manifest.json')).mtimeMs,before);
 assert.throws(()=>runBackupJob({...config,jobId:successful.jobId,maxBytes:1}),/INTENT_CONFLICT/);
});
test('a failed fresh run is recorded, sanitized, monitored and never automatically retried',()=>{
 const jobId=crypto.randomUUID(),failed=runBackupJob({...config,jobId,maxBytes:1});assert.equal(failed.status,'FAILED');assert.equal(failed.errorCode,'BACKUP_FAILED');
 assert.equal(JSON.stringify(failed).includes(keyFile),false);assert.deepEqual(runBackupJob({...config,jobId,maxBytes:1}),failed);
 const health=inspectBackup({root,bundle:successful.bundle,expectedManifestHash:successful.manifestHash,lastAttemptReceipt:failed.receiptFile});
 assert.equal(health.health,'failed');assert.ok(health.alerts.some(a=>a.code==='BACKUP_LAST_ATTEMPT_FAILED'));
});
test('interrupted or corrupt receipts require reconciliation and never replay dispatch',()=>{
 const interrupted={...successful,status:'PROCESSING'};fs.writeFileSync(successful.receiptFile,JSON.stringify(interrupted));
 assert.throws(()=>runBackupJob({...config,jobId:successful.jobId}),/OUTCOME_UNKNOWN/);
 fs.writeFileSync(successful.receiptFile,'{"unfinished":');assert.throws(()=>runBackupJob({...config,jobId:successful.jobId}),/OUTCOME_UNKNOWN/);
});
test('rejects path escape and receipt directories inside backup sources before writing',()=>{
 const jobId=crypto.randomUUID();
 assert.throws(()=>runBackupJob({...config,jobId,receiptDirectory:uploads}));
 assert.throws(()=>runBackupJob({...config,jobId,outputDirectory:path.parse(root).root}));
 assert.throws(()=>runBackupJob({...config,jobId:'../../escape'}));
 for(const sqlBackup of [0,false,'',null])assert.throws(()=>runBackupJob({...config,jobId,sqlBackup}));
 assert.equal(fs.existsSync(path.join(receiptDirectory,jobId+'.json')),false);
});
