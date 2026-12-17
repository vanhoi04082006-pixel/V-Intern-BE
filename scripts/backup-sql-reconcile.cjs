const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {planSqlBackupJob,replaceSqlReceipt,digest}=require('./backup-sql-job.cjs'),{verify}=require('./backup-bundle.cjs'),{resolveProjectPath:local}=require('./project-storage.cjs');
const uuid=value=>typeof value==='string'&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(value);
function read(file){if(!fs.statSync(file).isFile()||fs.statSync(file).size>65536)throw Error('BOUNDED_BACKUP_RECEIPT_REQUIRED');return JSON.parse(fs.readFileSync(file,'utf8'));}
function record(file,value){const fd=fs.openSync(file,'wx',0o600);try{fs.writeFileSync(fd,JSON.stringify(value,null,2));fs.fsyncSync(fd);}finally{fs.closeSync(fd);}}
const actorAllowed=proof=>proof?.authoritative===true&&typeof proof.actorSid==='string'&&/^S-\d-(?:\d+-){1,14}\d+$/.test(proof.actorSid)&&!['S-1-5-7','S-1-0-0'].includes(proof.actorSid);
function preserve(source,destination,expected){if(!fs.existsSync(destination))fs.copyFileSync(source,destination,fs.constants.COPYFILE_EXCL);if(digest(destination)!==expected)throw Error('BACKUP_PRIOR_EVIDENCE_CHANGED');return {path:destination,sha256:expected};}
function applyScheduleState(plan,update){
 if(!update)return;const file=local(plan.root,path.join(plan.receiptDirectory,'scheduled-active.json'));
 if(update.file!==file||update.replacement?.requestId!==plan.jobId||update.replacement?.schemaVersion!==1||!['VERIFIED','FAILED'].includes(update.replacement.status)||crypto.createHash('sha256').update(JSON.stringify(update.replacement,null,2)).digest('hex')!==update.replacementHash)throw Error('BACKUP_SCHEDULE_RECONCILIATION_INVALID');
 const current=digest(file);if(current===update.replacementHash)return;if(current!==update.expectedHash)throw Error('BACKUP_SCHEDULE_STATE_FENCED');
 const temporary=local(plan.root,file+'.reconcile-'+crypto.randomUUID());record(temporary,update.replacement);fs.renameSync(temporary,file);
}
async function reconcileSqlBackupJob(config,request,dependencies={}){
 const plan=planSqlBackupJob(config);
 if(!request||Object.keys(request).some(key=>!['commandId','expectedReceiptHash','expectedScheduleHash','resolution'].includes(key))||!uuid(request.commandId)||!/^[a-f0-9]{64}$/.test(request.expectedReceiptHash??'')||request.expectedScheduleHash!==undefined&&!/^[a-f0-9]{64}$/.test(request.expectedScheduleHash)||!['accept_verified_bundle','abandon_failed_attempt'].includes(request.resolution))throw Error('INVALID_BACKUP_RECONCILIATION');
 const directory=local(plan.root,path.join(plan.receiptDirectory,'reconciliation')),intentFile=path.join(directory,request.commandId.toLowerCase()+'.intent.json'),resultFile=path.join(directory,request.commandId.toLowerCase()+'.json');
 const requestHash=crypto.createHash('sha256').update(JSON.stringify({jobId:plan.jobId,...request,commandId:request.commandId.toLowerCase()})).digest('hex');
 if(fs.existsSync(resultFile)){const proof=await (dependencies.readiness??require('./backup-sql-readiness.cjs').readSqlBackupReadiness)({plan,pids:[]});if(!actorAllowed(proof))throw Error('BACKUP_RECONCILIATION_NOT_AUTHORIZED_OR_ACTIVE');const prior=read(resultFile);if(prior.requestHash!==requestHash)throw Error('BACKUP_RECONCILIATION_INTENT_CONFLICT');if(prior.status!=='VERIFIED')throw Error('BACKUP_RECONCILIATION_OUTCOME_UNKNOWN');return prior;}
 const receipt=read(plan.receiptFile);let lock=null,lockHash=null;if(fs.existsSync(plan.lockFile)){lock=read(plan.lockFile);lockHash=digest(plan.lockFile);if(lock.schemaVersion!==1||lock.jobId!==plan.jobId||lock.receiptFile!==plan.receiptFile)throw Error('BACKUP_LOCK_OWNERSHIP_MISMATCH');}
 if(receipt.status==='PROCESSING'&&(!lock||!Number.isSafeInteger(lock.ownerPid)||lock.ownerPid<1))throw Error('BACKUP_PROCESS_PROOF_UNAVAILABLE');
 const releaseLock=()=>{if(!lock)return;if(digest(plan.lockFile)!==lockHash)throw Error('BACKUP_LOCK_OWNERSHIP_MISMATCH');const current=read(plan.lockFile);if(current.jobId!==plan.jobId||current.receiptFile!==plan.receiptFile)throw Error('BACKUP_LOCK_OWNERSHIP_MISMATCH');fs.unlinkSync(plan.lockFile);lock=null;};
 const pids=[];if(receipt.status==='PROCESSING'&&Number.isSafeInteger(lock?.ownerPid))pids.push(lock.ownerPid);
 if(Number.isSafeInteger(receipt.nativeProcess?.pid))pids.push(receipt.nativeProcess.pid);
 else{const log=path.join(plan.receiptDirectory,plan.jobId+'.sql.log');if(fs.existsSync(log)){if(fs.statSync(log).size>65536)throw Error('BOUNDED_NATIVE_LOG_REQUIRED');try{const first=JSON.parse(fs.readFileSync(log,'utf8').split(/\r?\n/)[0]);if(first.event==='sql_backup_process_started'&&Number.isSafeInteger(first.pid))pids.push(first.pid);}catch{throw Error('BACKUP_PROCESS_PROOF_UNAVAILABLE');}}}
 const proof=await (dependencies.readiness??require('./backup-sql-readiness.cjs').readSqlBackupReadiness)({plan,pids:[...new Set(pids)]});
 if(!actorAllowed(proof)||proof.processesIdle!==true||proof.sqlIdle!==true)throw Error('BACKUP_RECONCILIATION_NOT_AUTHORIZED_OR_ACTIVE');
 if(lock&&digest(plan.lockFile)!==lockHash)throw Error('BACKUP_LOCK_OWNERSHIP_MISMATCH');
 let scheduleFd=null;
 try{
 if(fs.existsSync(intentFile)){
  const intent=read(intentFile);if(intent.requestHash!==requestHash)throw Error('BACKUP_RECONCILIATION_INTENT_CONFLICT');
  if(digest(plan.receiptFile)!==intent.replacementHash)throw Error('BACKUP_RECONCILIATION_OUTCOME_UNKNOWN');
  if(!intent.priorReceipt||intent.priorReceipt.path!==path.join(directory,request.commandId.toLowerCase()+'.before-job.json')||digest(local(plan.root,intent.priorReceipt.path))!==intent.priorReceipt.sha256)throw Error('BACKUP_PRIOR_EVIDENCE_CHANGED');
  if(intent.scheduleUpdate){const prior=intent.scheduleUpdate.priorState;if(!prior||prior.path!==path.join(directory,request.commandId.toLowerCase()+'.before-schedule.json')||prior.sha256!==intent.scheduleUpdate.expectedHash||digest(local(plan.root,prior.path))!==prior.sha256)throw Error('BACKUP_PRIOR_EVIDENCE_CHANGED');scheduleFd=fs.openSync(local(plan.root,path.join(plan.receiptDirectory,'scheduled-run.lock')),'a+');applyScheduleState(plan,intent.scheduleUpdate);}
  releaseLock();const completed={...intent,status:'VERIFIED',completedAt:new Date().toISOString(),recoveredAfterInterruptedReceiptWrite:true};record(resultFile,completed);return completed;
 }
 if(digest(plan.receiptFile)!==request.expectedReceiptHash||receipt.schemaVersion!==1||receipt.jobId!==plan.jobId||receipt.receiptFile!==plan.receiptFile||receipt.bundle!==plan.artifact.bundle||receipt.requestHash!==plan.requestHash||!['PROCESSING','RECONCILIATION_REQUIRED'].includes(receipt.status))throw Error('BACKUP_RECONCILIATION_STALE_OR_INVALID_STATE');
 const resolved={...receipt,completedAt:new Date().toISOString(),reconciliation:{commandId:request.commandId.toLowerCase(),resolution:request.resolution,actorSid:proof.actorSid,at:new Date().toISOString()},history:[...(Array.isArray(receipt.history)?receipt.history:[]),{phase:'RECONCILED',at:new Date().toISOString()}]};if(resolved.history.length>16)throw Error('BACKUP_HISTORY_BOUNDARY');
 if(request.resolution==='accept_verified_bundle'){
  const artifact=read(plan.artifact.receiptFile),sqlFile=receipt.sqlBackup&&local(plan.root,receipt.sqlBackup.path);
  if(artifact.schemaVersion!==1||artifact.receiptFile!==plan.artifact.receiptFile||artifact.status!=='VERIFIED'||artifact.jobId!==plan.jobId||artifact.bundle!==plan.artifact.bundle||!receipt.sqlBackup||path.dirname(sqlFile)!==plan.directory||!path.basename(sqlFile).startsWith(plan.sql.database+'-')||!sqlFile.endsWith('.bak')||!/^[a-f0-9]{64}$/.test(receipt.sqlBackup.sha256??'')||digest(sqlFile)!==receipt.sqlBackup.sha256)throw Error('VERIFIED_SQL_ARTIFACT_EVIDENCE_REQUIRED');
  const manifest=verify({root:plan.root,bundle:artifact.bundle,expectedManifestHash:artifact.manifestHash}),entry=manifest.entries.find(row=>row.name==='database/database.bak');if(!entry||entry.sha256!==receipt.sqlBackup.sha256)throw Error('SQL_BUNDLE_CORRELATION_MISMATCH');
  Object.assign(resolved,{status:'VERIFIED',manifestHash:artifact.manifestHash,bundle:artifact.bundle,artifactReceipt:artifact.receiptFile,errorCode:null});
 }else Object.assign(resolved,{status:'FAILED',errorCode:'SQL_BACKUP_ABANDONED_AFTER_RECONCILIATION'});
 const replacementHash=crypto.createHash('sha256').update(JSON.stringify(resolved,null,2)).digest('hex'),intent={schemaVersion:1,commandId:request.commandId.toLowerCase(),jobId:plan.jobId,requestHash,expectedReceiptHash:request.expectedReceiptHash,replacementHash,resolution:request.resolution,actorSid:proof.actorSid,status:'PROCESSING',startedAt:new Date().toISOString(),scope:'Local OS/SQL-authorized file-state reconciliation only; no SQL backup, restore, business or external mutation replay'};
 fs.mkdirSync(directory,{recursive:true});intent.priorReceipt=preserve(plan.receiptFile,path.join(directory,request.commandId.toLowerCase()+'.before-job.json'),request.expectedReceiptHash);
 const scheduledFile=local(plan.root,path.join(plan.receiptDirectory,'scheduled-active.json')),scheduled=fs.existsSync(scheduledFile)?read(scheduledFile):null;
 if(scheduled?.requestId===plan.jobId&&['PROCESSING','RECONCILIATION_REQUIRED'].includes(scheduled.status)){
  if(scheduled.schemaVersion!==1||request.expectedScheduleHash!==digest(scheduledFile))throw Error('BACKUP_SCHEDULE_STATE_FENCED');
  scheduleFd=fs.openSync(local(plan.root,path.join(plan.receiptDirectory,'scheduled-run.lock')),'a+');
  const replacement={...scheduled,status:resolved.status,completedAt:resolved.completedAt,reconciliation:{commandId:request.commandId.toLowerCase(),actorSid:proof.actorSid,jobReceiptHash:replacementHash}};
  intent.scheduleUpdate={file:scheduledFile,expectedHash:request.expectedScheduleHash,replacementHash:crypto.createHash('sha256').update(JSON.stringify(replacement,null,2)).digest('hex'),replacement,priorState:preserve(scheduledFile,path.join(directory,request.commandId.toLowerCase()+'.before-schedule.json'),request.expectedScheduleHash)};
 }else if(request.expectedScheduleHash!==undefined)throw Error('BACKUP_SCHEDULE_STATE_FENCED');
 record(intentFile,intent);
 const mutex=plan.receiptFile+'.state.lock';if(fs.existsSync(mutex)){if(!lock||fs.statSync(mutex).size!==0)throw Error('BACKUP_STATE_LOCK_REQUIRES_INSPECTION');fs.renameSync(mutex,local(plan.root,mutex+'.stale-'+request.commandId.toLowerCase()));}
 replaceSqlReceipt(plan,resolved,request.expectedReceiptHash);
 applyScheduleState(plan,intent.scheduleUpdate);
 releaseLock();
 const result={...intent,status:'VERIFIED',completedAt:new Date().toISOString()};record(resultFile,result);return result;
 }finally{if(scheduleFd!==null)fs.closeSync(scheduleFd);}
}
module.exports={reconcileSqlBackupJob};
if(require.main===module){require('./project-storage.cjs')();(async()=>{const root=fs.realpathSync(process.env.PROJECT_STORAGE_ROOT??path.resolve(__dirname,'../..')),config=read(local(root,process.argv[2]??'')),request=read(local(root,process.argv[3]??''));if(process.argv.length!==4)throw Error('CONFIG_AND_REQUEST_REQUIRED');if(config.root&&fs.realpathSync(config.root)!==root)throw Error('ROOT_MISMATCH');const result=await reconcileSqlBackupJob({...config,root},request);console.log(JSON.stringify(result));})().catch(()=>{console.error('BACKUP_RECONCILIATION_REJECTED_OR_REQUIRES_INSPECTION');process.exitCode=1;});}
