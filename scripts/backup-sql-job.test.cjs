require('./project-storage.cjs')();
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {planSqlBackupJob,runSqlBackupJob}=require('./backup-sql-job.cjs'),{verify}=require('./backup-bundle.cjs');
const root=path.resolve(__dirname,'../..'),hash=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
function fixture(){const directory=fs.mkdtempSync(path.join(root,'.runtime/sql-job-fixture-')),put=(name,bytes)=>{const file=path.join(directory,name);fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,bytes);return file;},pin=file=>({path:file,sha256:hash(file)});fs.mkdirSync(path.join(directory,'uploads'));fs.mkdirSync(path.join(directory,'config'));put('uploads/cv','synthetic CV');put('config/release.json','{}');const keyFile=put('key',crypto.randomBytes(32));return {directory,config:{root,jobId:crypto.randomUUID(),uploads:path.join(directory,'uploads'),configuration:path.join(directory,'config'),secrets:[],keyFile,outputDirectory:path.join(directory,'bundles'),receiptDirectory:path.join(directory,'receipts'),maxBytes:1048576,sql:{serverInstance:'.\\SYNTHETIC',database:'VIntern_Synthetic',directory:path.join(directory,'sql'),trustServerCertificate:false,minimumRemainingBytes:1073741824,maximumSourceBytes:1048576,powerShell:pin(put('native/pwsh.exe','not executed: injected test driver only')),script:pin(path.resolve(__dirname,'../deploy/windows/Backup-VInternSql.ps1')),budget:pin(path.resolve(__dirname,'../deploy/windows/SqlBackupBudget.psm1'))}}};}
const successful=async({directory,sql})=>{fs.mkdirSync(directory,{recursive:true});const backup=path.join(directory,sql.database+'-fixture.bak');fs.writeFileSync(backup,'synthetic SQL artifact; no real SQL validation');return {status:'VERIFIED',sourceDatabase:sql.database,backup,backupBytes:fs.statSync(backup).size,sha256:hash(backup),verifyOnly:'VERIFIED'};};
test('persists phase history and verifies the correlated SQL/files bundle without claiming atomic consistency',async()=>{
 const f=fixture(),plan=planSqlBackupJob(f.config);assert.equal(fs.existsSync(f.config.receiptDirectory),false);
 const receipt=await runSqlBackupJob(f.config,{sqlBackup:successful});assert.equal(receipt.status,'VERIFIED');assert.equal(receipt.crossStoreConsistency,'NOT VERIFIED');assert.equal(receipt.sqlRestore,'NOT VERIFIED');assert.equal(receipt.offHostCopy,'NOT VERIFIED');assert.deepEqual(receipt.history.map(row=>row.phase),['SQL_BACKUP','SQL_VERIFIED','ARTIFACT_BACKUP','VERIFIED']);assert.equal(verify({root,bundle:receipt.bundle,expectedManifestHash:receipt.manifestHash}).sqlIncluded,true);assert.equal(JSON.parse(fs.readFileSync(plan.receiptFile)).jobId,f.config.jobId);
 let calls=0;assert.deepEqual(await runSqlBackupJob(f.config,{sqlBackup:async()=>calls++}),receipt);assert.equal(calls,0);
 await assert.rejects(runSqlBackupJob({...f.config,maxBytes:1024},{sqlBackup:successful}),/INTENT_CONFLICT/);
});
test('same concurrent job dispatches SQL once and interrupted intent never automatically replays',async()=>{
 const f=fixture();let release,entered,calls=0;const started=new Promise(resolve=>entered=resolve),block=new Promise(resolve=>release=resolve);
 const first=runSqlBackupJob(f.config,{sqlBackup:async input=>{calls++;entered();await block;return successful(input);}});await started;
 await assert.rejects(runSqlBackupJob(f.config,{sqlBackup:successful}),/OUTCOME_UNKNOWN/);assert.equal(calls,1);release();assert.equal((await first).status,'VERIFIED');
 const other=fixture(),plan=planSqlBackupJob(other.config);fs.mkdirSync(other.config.receiptDirectory);fs.writeFileSync(plan.receiptFile,JSON.stringify({schemaVersion:1,jobId:other.config.jobId,requestHash:plan.requestHash,status:'PROCESSING'}));await assert.rejects(runSqlBackupJob(other.config,{sqlBackup:successful}),/OUTCOME_UNKNOWN/);
});
test('failed or mismatched SQL results cannot enter the artifact step or expose private errors',async()=>{
 for(const driver of [async()=>{throw Error('PRIVATE_PASSWORD');},async input=>({...await successful(input),sourceDatabase:'OtherDatabase'}),async input=>({...await successful(input),sha256:'a'.repeat(64)})]){
  const f=fixture(),receipt=await runSqlBackupJob(f.config,{sqlBackup:driver});assert.equal(receipt.status,'FAILED');assert.equal(receipt.manifestHash,null);assert.equal(fs.existsSync(path.join(f.config.outputDirectory,f.config.jobId)),false);assert.doesNotMatch(JSON.stringify(receipt),/PRIVATE_PASSWORD/);let calls=0;assert.equal((await runSqlBackupJob(f.config,{sqlBackup:async()=>calls++})).status,'FAILED');assert.equal(calls,0);
 }
});
test('rejects changed pins, invalid names, overlapping SQL paths and ambiguous pre-existing SQL input before writes',()=>{
 const f=fixture();for(const config of [{...f.config,sqlBackup:'old.bak'},{...f.config,sql:{...f.config.sql,database:'master'}},{...f.config,sql:{...f.config.sql,serverInstance:'remote.invalid'}},{...f.config,sql:{...f.config.sql,directory:f.config.uploads}},{...f.config,sql:{...f.config.sql,script:{...f.config.sql.script,sha256:'a'.repeat(64)}}}])assert.throws(()=>planSqlBackupJob(config));assert.equal(fs.existsSync(f.config.receiptDirectory),false);
});
test('honors cancellation before SQL and keeps unknown dispatched outcome explicit',async()=>{
 const f=fixture(),controller=new AbortController();controller.abort();let calls=0;const cancelled=await runSqlBackupJob(f.config,{signal:controller.signal,sqlBackup:async()=>calls++});assert.equal(cancelled.status,'CANCELLED');assert.equal(calls,0);
 const other=fixture(),unknown=await runSqlBackupJob(other.config,{sqlBackup:async()=>{const error=Error('private timeout');error.code='SQL_BACKUP_OUTCOME_UNKNOWN';throw error;}});assert.equal(unknown.status,'RECONCILIATION_REQUIRED');await assert.rejects(runSqlBackupJob(other.config,{sqlBackup:successful}),/OUTCOME_UNKNOWN/);
});
test('bounds SQL command/process timeouts and rejects a process deadline shorter than its SQL stages',()=>{
 const f=fixture();for(const patch of [{commandTimeoutSeconds:0},{commandTimeoutSeconds:1801},{commandTimeoutSeconds:180,processTimeoutSeconds:100},{processTimeoutSeconds:7201}])assert.throws(()=>planSqlBackupJob({...f.config,sql:{...f.config.sql,...patch}}));
 const plan=planSqlBackupJob({...f.config,sql:{...f.config.sql,commandTimeoutSeconds:300,processTimeoutSeconds:900}});assert.equal(plan.sql.commandTimeoutSeconds,300);assert.equal(plan.sql.processTimeoutSeconds,900);
});
test('a superseded worker cannot overwrite externally reconciled receipt state or start artifact mutation',async()=>{
 const f=fixture(),plan=planSqlBackupJob(f.config);let release,entered;const started=new Promise(resolve=>entered=resolve),blocked=new Promise(resolve=>release=resolve);
 const execution=runSqlBackupJob(f.config,{sqlBackup:async input=>{entered();await blocked;return successful(input);}});await started;
 const prior=JSON.parse(fs.readFileSync(plan.receiptFile)),resolved={...prior,status:'FAILED',errorCode:'ADMIN_RECONCILED',completedAt:new Date().toISOString()};fs.writeFileSync(plan.receiptFile,JSON.stringify(resolved));release();await assert.rejects(execution,error=>error.code==='BACKUP_STATE_FENCED');assert.deepEqual(JSON.parse(fs.readFileSync(plan.receiptFile)),resolved);assert.equal(fs.existsSync(plan.artifact.bundle),false);
});
test('shared PowerShell must be drive-local and cannot authenticate to a UNC executable',()=>{
 const f=fixture();let remote=0;const original=fs.lstatSync;fs.lstatSync=(file,...args)=>{if(String(file).startsWith('\\\\')){remote++;throw Error('No remote filesystem access');}return original(file,...args);};try{assert.throws(()=>planSqlBackupJob({...f.config,sql:{...f.config.sql,powerShell:{path:'\\\\uncontacted.invalid\\tools\\pwsh.exe',sha256:'a'.repeat(64)}}}),/LOCAL_DRIVE_EXECUTABLE_REQUIRED/);assert.equal(remote,0);}finally{fs.lstatSync=original;}
});
