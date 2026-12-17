require('./project-storage.cjs')();
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {backup}=require('./backup-bundle.cjs'),{exportBundle,digest}=require('./backup-envelope.cjs');
const {planRestoreJob,runRestoreJob,readRestoreJob,abandonRestoreJob}=require('./backup-restore-job.cjs');
const root=path.resolve(__dirname,'../..'),sid='S-1-5-21-100-200-300-1001';
async function fixture(){
 const base=fs.mkdtempSync(path.join(root,'.runtime/restore-job-'));
 const uploads=path.join(base,'uploads'),configuration=path.join(base,'configuration'),keyFile=path.join(base,'bundle-key'),transportKeyFile=path.join(base,'transport-key'),sqlBackup=path.join(base,'synthetic.bak');
 fs.mkdirSync(uploads);fs.mkdirSync(configuration);fs.writeFileSync(path.join(uploads,'synthetic-cv'),'SYNTHETIC_CV_BYTES');fs.writeFileSync(path.join(configuration,'release.json'),'{}');fs.writeFileSync(keyFile,crypto.randomBytes(32));fs.writeFileSync(transportKeyFile,crypto.randomBytes(32));fs.writeFileSync(sqlBackup,'SYNTHETIC_SQL_NOT_REAL_DB');
 const bundle=path.join(base,'bundle'),saved=backup({root,uploads,configuration,keyFile,secrets:[],sqlBackup,output:bundle});
 const encrypted=await exportBundle({root,bundle,expectedManifestHash:saved.manifestHash,encryptionKeyFile:transportKeyFile,exportId:crypto.randomUUID(),outputDirectory:path.join(base,'exports'),maxPlaintextBytes:1048576,maxCiphertextBytes:1048576,timeoutMs:10000});
 const pin=file=>({path:file,sha256:digest(file)});
 const options={root,jobId:crypto.randomUUID(),envelope:encrypted.envelope,expectedEnvelopeSha256:encrypted.sha256,expectedManifestSha256:saved.manifestHash,encryptionKeyFile:transportKeyFile,bundleKeyFile:keyFile,outputDirectory:path.join(base,'isolated-jobs'),receiptDirectory:path.join(base,'receipts'),expectedBackupSha256:digest(sqlBackup),expectedSourceDatabase:'VIntern_Synthetic_Source',maxPlaintextBytes:1048576,maxCiphertextBytes:1048576,timeoutMs:60000,sql:{serverInstance:'.\\SYNTHETIC',database:'VIntern_RestoreTest_'+Date.now()+'_1',powerShell:pin(process.env.VINTERN_TEST_PWSH),script:pin(path.resolve(__dirname,'../deploy/windows/Backup-VInternSql.ps1')),budget:pin(path.resolve(__dirname,'../deploy/windows/SqlBackupBudget.psm1')),storage:pin(path.resolve(__dirname,'../deploy/windows/Use-ReleaseStorage.ps1')),trustServerCertificate:false},cv:{relativeDirectory:'uploads',readerScriptSha256:digest(path.resolve(__dirname,'../deploy/windows/Read-VInternRestoreCvReferences.ps1'))}};
 const calls={native:0,cv:0};
 const dependencies={readiness:async()=>({authoritative:true,actorSid:sid,processesIdle:true,sqlIdle:true}),nativeRestore:async input=>{calls.native++;assert.equal(path.dirname(input.logFile),input.directory);assert.equal(digest(input.backupFile),options.expectedBackupSha256);return {status:'VERIFIED',restoreDatabase:input.sql.database,sourceDatabase:input.expectedSourceDatabase,sha256:input.expectedBackupSha256,checkDbMode:'FULL',restoreCheckDb:'VERIFIED',restoreReadOnly:'VERIFIED',nativeOutputDirectory:input.directory};},checkCv:async()=>{calls.cv++;return {status:'VERIFIED',complete:true,references:1,uniqueFiles:1,failures:0,presentHistoricalReferencesWithoutSqlHash:0};}};
 return {base,options,dependencies,calls};
}
test('persists a correlated isolated restore, readonly/CV checks and ordered audit before publication',async()=>{
 const f=await fixture(),result=await runRestoreJob(f.options,f.dependencies),plan=planRestoreJob(f.options);
 assert.equal(result.status,'VERIFIED');assert.equal(result.phase,'COMPLETED');assert.equal(f.calls.native,1);assert.equal(f.calls.cv,1);
 assert.equal(fs.readFileSync(path.join(result.filesDirectory,'uploads/synthetic-cv'),'utf8'),'SYNTHETIC_CV_BYTES');
 const saved=readRestoreJob(f.options);assert.equal(saved.requestHash,plan.requestHash);assert.equal(saved.actorSid,sid);assert.equal(saved.sql.restoreReadOnly,'VERIFIED');
 const audit=fs.readdirSync(plan.auditDirectory).filter(name=>/\.json$/.test(name));assert.ok(audit.length>=7);assert.equal(new Set(audit).size,audit.length);assert.equal(saved.history.at(-1).phase,'COMPLETED');
});
test('duplicate terminal requests return durable state without a duplicate SQL restore',async()=>{
 const f=await fixture(),one=await runRestoreJob(f.options,f.dependencies),two=await runRestoreJob(f.options,f.dependencies);
 assert.equal(one.completedAt,two.completedAt);assert.equal(f.calls.native,1);
});
test('a reused job ID with changed SQL/source intent is rejected before any second dispatch',async()=>{
 const f=await fixture();await runRestoreJob(f.options,f.dependencies);
 await assert.rejects(runRestoreJob({...f.options,expectedSourceDatabase:'VIntern_Different'},f.dependencies),/RESTORE_INTENT_CONFLICT/);assert.equal(f.calls.native,1);
});
test('primary SQL targets and path overlaps are rejected before job artifacts exist',async()=>{
 const f=await fixture();for(const options of [{...f.options,sql:{...f.options.sql,database:'VIntern_M2_BROWSER'}},{...f.options,receiptDirectory:f.options.outputDirectory},{...f.options,outputDirectory:path.dirname(f.options.envelope)}])assert.throws(()=>planRestoreJob(options),/RESTORE_CONFIGURATION|RESTORE_PATH_OVERLAP/);
 assert.equal(fs.existsSync(f.options.receiptDirectory),false);assert.equal(f.calls.native,0);
});
test('unavailable or unauthorized readiness never creates a restore receipt or dispatches SQL',async()=>{
 const f=await fixture();for(const readiness of [async()=>({authoritative:false,actorSid:sid}),async()=>({authoritative:true,actorSid:'S-1-5-7',processesIdle:true,sqlIdle:true})])await assert.rejects(runRestoreJob(f.options,{...f.dependencies,readiness}),/RESTORE_NOT_AUTHORIZED_OR_ACTIVE/);
 assert.equal(fs.existsSync(f.options.receiptDirectory),false);assert.equal(f.calls.native,0);
});
test('tampered ciphertext fails durably before any SQL mutation or file publication',async()=>{
 const f=await fixture();fs.appendFileSync(f.options.envelope,'tampered');const result=await runRestoreJob(f.options,f.dependencies);
 assert.equal(result.status,'FAILED');assert.equal(f.calls.native,0);assert.equal(fs.existsSync(planRestoreJob(f.options).filesDirectory),false);
});
test('a dispatched SQL failure is uncertain and is never automatically replayed',async()=>{
 const f=await fixture(),error=Object.assign(Error('synthetic private SQL error'),{code:'SQL_RESTORE_OUTCOME_UNKNOWN',ownedPid:2147483000,ownedChildClosed:true});
 const dependencies={...f.dependencies,nativeRestore:async()=>{f.calls.native++;throw error;}};
 const one=await runRestoreJob(f.options,dependencies);assert.equal(one.status,'OUTCOME_UNKNOWN');assert.equal(one.errorCode,'SQL_RESTORE_OUTCOME_UNKNOWN');assert.equal(JSON.stringify(one).includes('synthetic private SQL error'),false);
 const two=await runRestoreJob(f.options,dependencies);assert.equal(two.status,'OUTCOME_UNKNOWN');assert.equal(f.calls.native,1);
});
test('partial legacy provenance remains partial with no verified file publication',async()=>{
 const f=await fixture(),result=await runRestoreJob(f.options,{...f.dependencies,checkCv:async()=>({status:'PARTIAL IMPLEMENTATION',complete:true,references:2,failures:0,presentHistoricalReferencesWithoutSqlHash:1})});
 assert.equal(result.status,'PARTIAL IMPLEMENTATION');assert.equal(fs.existsSync(planRestoreJob(f.options).filesDirectory),false);assert.equal(f.calls.native,1);
});
test('a CV consistency failure preserves private output and cannot publish VERIFIED',async()=>{
 const f=await fixture(),result=await runRestoreJob(f.options,{...f.dependencies,checkCv:async()=>({status:'FAILED',complete:true,references:1,failures:1})});
 assert.equal(result.status,'FAILED');assert.equal(result.errorCode,'RESTORE_CV_CONSISTENCY_FAILED');assert.equal(fs.existsSync(planRestoreJob(f.options).privateFilesDirectory),true);assert.equal(fs.existsSync(planRestoreJob(f.options).filesDirectory),false);
});
test('cancellation before dispatch is known and starts no native restore',async()=>{
 const f=await fixture(),controller=new AbortController();controller.abort();await assert.rejects(runRestoreJob(f.options,{...f.dependencies,signal:controller.signal}),/RESTORE_CANCELLED_BEFORE_START/);assert.equal(f.calls.native,0);assert.equal(fs.existsSync(f.options.receiptDirectory),false);
});
test('concurrent duplicate requests cannot claim the same durable restore',async()=>{
 const f=await fixture();let release,started;const waiting=new Promise(resolve=>{release=resolve;}),ready=new Promise(resolve=>{started=resolve;});
 const first=runRestoreJob(f.options,{...f.dependencies,nativeRestore:async input=>{started();await waiting;return f.dependencies.nativeRestore(input);}});await ready;
 try{await assert.rejects(runRestoreJob(f.options,f.dependencies),/RESTORE_JOB_BUSY/);}finally{release();}await first;assert.equal(f.calls.native,1);
});
test('interrupted persistent SQL phase requires review and does not replay RESTORE',async()=>{
 const f=await fixture(),result=await runRestoreJob(f.options,f.dependencies),plan=planRestoreJob(f.options);
 const interrupted={...result,status:'PROCESSING',phase:'SQL_RESTORING',completedAt:null};fs.writeFileSync(plan.receiptFile,JSON.stringify(interrupted));
 await assert.rejects(runRestoreJob(f.options,f.dependencies),/RESTORE_REQUIRES_RECONCILIATION/);assert.equal(f.calls.native,1);assert.equal(readRestoreJob(f.options).phase,'SQL_RESTORING');
});
test('manual abandon is authorized, hash-fenced, idempotent and never drops or replays SQL',async()=>{
 const f=await fixture();await runRestoreJob(f.options,{...f.dependencies,nativeRestore:async()=>{throw Object.assign(Error(),{code:'SQL_RESTORE_OUTCOME_UNKNOWN',ownedPid:2147483000,ownedChildClosed:true});}});
 const plan=planRestoreJob(f.options),request={commandId:crypto.randomUUID(),expectedReceiptSha256:digest(plan.receiptFile),resolution:'abandon'};
 const one=await abandonRestoreJob(f.options,request,f.dependencies),two=await abandonRestoreJob(f.options,request,f.dependencies);assert.equal(one.status,'FAILED');assert.equal(one.errorCode,'RESTORE_ABANDONED_AFTER_REVIEW');assert.equal(one.completedAt,two.completedAt);assert.equal(one.reconciliation.actorSid,sid);assert.equal(f.calls.native,0);
});
test('stale or unprivileged reconciliation cannot alter the durable job',async()=>{
 const f=await fixture();await runRestoreJob(f.options,{...f.dependencies,nativeRestore:async()=>{throw Object.assign(Error(),{code:'SQL_RESTORE_OUTCOME_UNKNOWN'});}});
 const plan=planRestoreJob(f.options),before=digest(plan.receiptFile),request={commandId:crypto.randomUUID(),expectedReceiptSha256:'0'.repeat(64),resolution:'abandon'};
 await assert.rejects(abandonRestoreJob(f.options,request,f.dependencies),/RESTORE_RECONCILIATION_STALE/);
 await assert.rejects(abandonRestoreJob(f.options,{...request,expectedReceiptSha256:before},{...f.dependencies,readiness:async()=>({authoritative:false})}),/RESTORE_NOT_AUTHORIZED_OR_ACTIVE/);assert.equal(digest(plan.receiptFile),before);
});
test('post-checkpoint receipt corruption is detected rather than silently restarting a job',async()=>{
 const f=await fixture();await runRestoreJob(f.options,f.dependencies);const plan=planRestoreJob(f.options);fs.writeFileSync(plan.receiptFile,'{');
 await assert.rejects(runRestoreJob(f.options,f.dependencies),/RESTORE_RECEIPT_INVALID/);assert.equal(f.calls.native,1);
});
test('supervisor carries an immutable pinned config and keeps uncertain durable state separate',async()=>{
 const f=await fixture(),{superviseRestoreJob}=require('./backup-restore-process.cjs');
 const result=await superviseRestoreJob(f.options,{runWorker:async input=>{const config=input.args.at(-1);assert.equal(digest(config),input.env.VINTERN_RESTORE_CONFIG_SHA256);assert.equal(input.env.PROJECT_STORAGE_ROOT,root);assert.equal(input.minimumAvailableDiskBytes,1073741824);assert.equal(input.minimumAvailableRamBytes,805306368);return {safeStop:'TEST_BUDGET_EXHAUSTED',ownedPid:2147483000,ownedMainProcessClosed:true,ownedProcessTreeClosed:true,exitCode:null};}});
 assert.equal(result.status,'SAFE_STOP');assert.equal(result.automaticReplay,false);assert.equal(result.durableStatus,null);assert.equal(f.calls.native,0);
});
test('worker rejects a substituted config before SQL readiness or mutation',async()=>{
 const f=await fixture(),file=path.join(f.base,'worker.json');fs.writeFileSync(file,JSON.stringify(f.options));
 assert.throws(()=>require('node:child_process').execFileSync(process.execPath,[path.resolve(__dirname,'backup-restore-job.cjs'),'worker',file],{encoding:'utf8',windowsHide:true,timeout:10000,env:{...process.env,VINTERN_RESTORE_CONFIG_SHA256:'0'.repeat(64)},stdio:['ignore','pipe','pipe']}),error=>String(error.stderr).includes('RESTORE_CONFIG_CHANGED'));
 assert.equal(fs.existsSync(f.options.receiptDirectory),false);assert.equal(f.calls.native,0);
});
test('a hard worker deadline closes the owned tree and never retries a partially recorded job',async()=>{
 const f=await fixture(),{superviseRestoreJob}=require('./backup-restore-process.cjs'),options={...f.options,timeoutMs:1000};
 const workerFile=path.join(f.base,'synthetic-worker.cjs');fs.writeFileSync(workerFile,"const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process');const config=JSON.parse(fs.readFileSync(process.argv[3],'utf8'));const child=cp.spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{windowsHide:true,stdio:'ignore'});fs.writeFileSync(path.join(path.dirname(process.argv[3]),'owned-child.pid'),String(child.pid));setInterval(()=>{},1000);");
 const result=await superviseRestoreJob(options,{workerFile});assert.equal(result.status,'SAFE_STOP');assert.equal(result.guard.safeStop,'TEST_BUDGET_EXHAUSTED');assert.equal(result.guard.ownedMainProcessClosed,true);assert.equal(result.guard.ownedProcessTreeClosed,true);const child=Number(fs.readFileSync(path.join(f.options.receiptDirectory,'owned-child.pid'),'utf8'));assert.throws(()=>process.kill(child,0));assert.equal(result.automaticReplay,false);assert.equal(f.calls.native,0);
});
test('native output at its body limit still permits bounded PID read-back for manual review',async()=>{
 const f=await fixture(),pid=2147483000;await runRestoreJob(f.options,{...f.dependencies,nativeRestore:async()=>{throw Object.assign(Error(),{code:'SQL_RESTORE_OUTCOME_UNKNOWN',ownedPid:pid,ownedChildClosed:true});}});
 const plan=planRestoreJob(f.options);fs.mkdirSync(path.dirname(plan.nativeLog),{recursive:true});fs.writeFileSync(plan.nativeLog,JSON.stringify({event:'sql_restore_process_started',pid,at:new Date().toISOString()})+'\n'+'x'.repeat(65536));
 const result=await abandonRestoreJob(f.options,{commandId:crypto.randomUUID(),expectedReceiptSha256:digest(plan.receiptFile),resolution:'abandon'},{...f.dependencies,readiness:async input=>{assert.deepEqual(input.pids,[pid]);return f.dependencies.readiness();}});
 assert.equal(result.status,'FAILED');assert.equal(result.errorCode,'RESTORE_ABANDONED_AFTER_REVIEW');
});
test('reconciliation resumes the same audit intent after receipt rename fails without replay',async()=>{
 const f=await fixture();await runRestoreJob(f.options,{...f.dependencies,nativeRestore:async()=>{throw Object.assign(Error(),{code:'SQL_RESTORE_OUTCOME_UNKNOWN'});}});
 const plan=planRestoreJob(f.options),request={commandId:crypto.randomUUID(),expectedReceiptSha256:digest(plan.receiptFile),resolution:'abandon'},rename=fs.renameSync;let injected=false;
 fs.renameSync=function(source,target){if(path.resolve(target)===plan.receiptFile&&!injected){injected=true;throw Object.assign(Error('synthetic commit interruption'),{code:'EACCES'});}return rename.call(this,source,target);};
 try{await assert.rejects(abandonRestoreJob(f.options,request,f.dependencies),/synthetic commit interruption/);}finally{fs.renameSync=rename;}
 assert.equal(digest(plan.receiptFile),request.expectedReceiptSha256);const result=await abandonRestoreJob(f.options,request,f.dependencies);assert.equal(result.status,'FAILED');assert.equal(result.reconciliation.commandId,request.commandId);assert.equal(f.calls.native,0);
 assert.equal(fs.readdirSync(plan.auditDirectory).filter(name=>name.endsWith('-ABANDONED.json')).length,1);
});
test('immutable abandon audit identifies the authenticated command actor and hash fence',async()=>{
 const f=await fixture();await runRestoreJob(f.options,{...f.dependencies,nativeRestore:async()=>{throw Object.assign(Error(),{code:'SQL_RESTORE_OUTCOME_UNKNOWN'});}});
 const plan=planRestoreJob(f.options),request={commandId:crypto.randomUUID(),expectedReceiptSha256:digest(plan.receiptFile),resolution:'abandon'},reviewerSid='S-1-5-21-100-200-300-1002';
 const result=await abandonRestoreJob(f.options,request,{...f.dependencies,readiness:async()=>({authoritative:true,actorSid:reviewerSid,processesIdle:true,sqlIdle:true})});
 const name=fs.readdirSync(plan.auditDirectory).find(name=>name.endsWith('-ABANDONED.json')),event=JSON.parse(fs.readFileSync(path.join(plan.auditDirectory,name),'utf8'));
 assert.equal(result.actorSid,sid);assert.equal(event.createdByActorSid,sid);assert.equal(event.actorSid,reviewerSid);assert.equal(event.commandId,request.commandId);assert.equal(event.expectedReceiptSha256,request.expectedReceiptSha256);
});
test('a crash at first lease publication leaves a complete reconcilable receipt, never an orphan claim',async()=>{
 const f=await fixture(),plan=planRestoreJob(f.options),link=fs.linkSync;let injected=false;
 fs.linkSync=function(source,target){if(path.resolve(target)===plan.lockFile&&!injected){injected=true;throw Object.assign(Error('synthetic lease publication failure'),{code:'EIO'});}return link.call(this,source,target);};
 try{await assert.rejects(runRestoreJob(f.options,f.dependencies),/synthetic lease publication failure/);}finally{fs.linkSync=link;}
 const saved=readRestoreJob(f.options);assert.equal(saved.phase,'CREATED');assert.equal(saved.status,'PROCESSING');assert.equal(fs.existsSync(plan.lockFile),false);assert.equal(f.calls.native,0);
 const result=await abandonRestoreJob(f.options,{commandId:crypto.randomUUID(),expectedReceiptSha256:digest(plan.receiptFile),resolution:'abandon'},f.dependencies);assert.equal(result.status,'FAILED');assert.equal(f.calls.native,0);
});
test('failed worker exit cannot turn an earlier completed receipt into a successful invocation',async()=>{
 const f=await fixture();await runRestoreJob(f.options,f.dependencies);const {superviseRestoreJob}=require('./backup-restore-process.cjs');
 const result=await superviseRestoreJob(f.options,{runWorker:async()=>({exitCode:1,safeStop:null,ownedMainProcessClosed:true})});assert.equal(result.status,'FAILED');assert.equal(result.durableStatus,'VERIFIED');assert.equal(result.automaticReplay,false);assert.equal(f.calls.native,1);
});
test('supervisor refuses a pre-cancelled request before creating a config or worker',async()=>{
 const f=await fixture(),controller=new AbortController();controller.abort();const {superviseRestoreJob}=require('./backup-restore-process.cjs');let called=false;
 await assert.rejects(superviseRestoreJob(f.options,{signal:controller.signal,runWorker:async()=>{called=true;}}),/RESTORE_CANCELLED_BEFORE_START/);assert.equal(called,false);assert.equal(fs.existsSync(f.options.receiptDirectory),false);
});
test('a dead reconciliation lease after audit write is included in native liveness proof',async()=>{
 const f=await fixture(),nativePid=2147483000,reconcilerPid=2147483001;await runRestoreJob(f.options,{...f.dependencies,nativeRestore:async()=>{throw Object.assign(Error(),{code:'SQL_RESTORE_OUTCOME_UNKNOWN',ownedPid:nativePid,ownedChildClosed:true});}});
 const plan=planRestoreJob(f.options),request={commandId:crypto.randomUUID(),expectedReceiptSha256:digest(plan.receiptFile),resolution:'abandon'},rename=fs.renameSync;let interrupted=false;
 fs.renameSync=function(source,target){if(path.resolve(target)===plan.receiptFile&&!interrupted){interrupted=true;throw Error('synthetic interrupted reconciliation');}return rename.call(this,source,target);};
 try{await assert.rejects(abandonRestoreJob(f.options,request,f.dependencies),/synthetic interrupted reconciliation/);}finally{fs.renameSync=rename;}
 fs.writeFileSync(plan.lockFile,JSON.stringify({schemaVersion:1,jobId:plan.jobId,requestHash:plan.requestHash,ownerPid:reconcilerPid,at:new Date().toISOString()}),{flag:'wx'});
 let observed=[];const result=await abandonRestoreJob(f.options,request,{...f.dependencies,readiness:async input=>{observed.push(...input.pids);return f.dependencies.readiness();}});
 assert.equal(result.status,'FAILED');assert.ok(observed.includes(reconcilerPid));assert.ok(observed.includes(nativePid));assert.equal(fs.existsSync(plan.lockFile),false);assert.equal(f.calls.native,0);
});
