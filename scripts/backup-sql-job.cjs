/* Durable SQL -> artifact orchestration. Never claims an online atomic DB/files snapshot. */
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {resolveProjectPath:local}=require('./project-storage.cjs'),{planBackupJob,runBackupJob}=require('./backup-job.cjs'),{verify}=require('./backup-bundle.cjs');
function digest(file){const sha=crypto.createHash('sha256'),fd=fs.openSync(file,'r'),buffer=Buffer.alloc(65536);try{for(;;){const n=fs.readSync(fd,buffer,0,buffer.length,null);if(!n)break;sha.update(buffer.subarray(0,n));}return sha.digest('hex');}finally{fs.closeSync(fd);}}
const inside=(base,file)=>{const relative=path.relative(base,file);return !relative||!relative.startsWith('..')&&!path.isAbsolute(relative);};
function replaceSqlReceipt(plan,receipt,expectedHash){
 const mutex=local(plan.root,plan.receiptFile+'.state.lock');let held;
 try{held=fs.openSync(mutex,'wx',0o600);}catch{const error=Error('Backup state authority changed or busy');error.code='BACKUP_STATE_FENCED';throw error;}
 try{if(digest(plan.receiptFile)!==expectedHash){const error=Error('Backup state authority changed');error.code='BACKUP_STATE_FENCED';throw error;}const replacement=local(plan.root,plan.receiptFile+'.state-'+crypto.randomUUID()),output=fs.openSync(replacement,'wx',0o600);try{fs.writeFileSync(output,JSON.stringify(receipt,null,2));fs.fsyncSync(output);}finally{fs.closeSync(output);}fs.renameSync(replacement,plan.receiptFile);return digest(plan.receiptFile);}finally{fs.closeSync(held);fs.unlinkSync(mutex);}
}
function pinned(root,entry,name,shared=false){
 if(!entry||Object.keys(entry).sort().join(',')!=='path,sha256'||typeof entry.path!=='string'||!path.isAbsolute(entry.path)||/["\x00-\x1f]/.test(entry.path)||!/^([a-f0-9]{64})$/.test(entry.sha256??''))throw Error('SQL_BACKUP_PIN_INVALID');
 if(shared&&!/^[A-Za-z]:[\\/]/.test(entry.path))throw Error('LOCAL_DRIVE_EXECUTABLE_REQUIRED');
 const file=shared?path.resolve(entry.path):local(root,entry.path);let cursor=file;
 for(;;){if(fs.lstatSync(cursor).isSymbolicLink())throw Error('SQL_BACKUP_REPARSE_PATH');const parent=path.dirname(cursor);if(parent===cursor)break;cursor=parent;}
 if(path.basename(file).toLowerCase()!==name.toLowerCase()||!fs.statSync(file).isFile()||digest(file)!==entry.sha256)throw Error('SQL_BACKUP_PIN_CHANGED');return {path:file,sha256:entry.sha256};
}
function planSqlBackupJob(options){
 if(!options||typeof options!=='object'||Array.isArray(options)||Object.hasOwn(options,'sqlBackup'))throw Error('INVALID_SQL_BACKUP_JOB');
 const {sql:raw,...base}=options;if(!raw||typeof raw!=='object'||Array.isArray(raw)||Object.keys(raw).some(key=>!['serverInstance','database','directory','trustServerCertificate','minimumRemainingBytes','maximumSourceBytes','commandTimeoutSeconds','processTimeoutSeconds','powerShell','script','budget'].includes(key)))throw Error('INVALID_SQL_BACKUP_CONFIGURATION');
 if(!/^(\.|localhost)(\\[A-Za-z0-9_]+)?$/.test(raw.serverInstance??'')||!/^[A-Za-z][A-Za-z0-9_]{1,100}$/.test(raw.database??'')||/^(master|model|msdb|tempdb)$/i.test(raw.database)||raw.trustServerCertificate!==undefined&&typeof raw.trustServerCertificate!=='boolean')throw Error('INVALID_SQL_BACKUP_SOURCE');
 const artifact=planBackupJob({...base,receiptDirectory:path.join(base.receiptDirectory??'','artifact-jobs')}),root=artifact.root;
 if(typeof raw.directory!=='string'||!path.isAbsolute(raw.directory))throw Error('ABSOLUTE_SQL_BACKUP_DIRECTORY_REQUIRED');
 const directory=local(root,raw.directory),receiptDirectory=local(root,base.receiptDirectory),minimumRemainingBytes=raw.minimumRemainingBytes??1073741824,maximumSourceBytes=raw.maximumSourceBytes??1099511627776;
 if(!Number.isSafeInteger(minimumRemainingBytes)||minimumRemainingBytes<536870912||!Number.isSafeInteger(maximumSourceBytes)||maximumSourceBytes<1||maximumSourceBytes>1099511627776)throw Error('INVALID_SQL_BACKUP_BUDGET');
 for(const other of [artifact.intent.uploads,artifact.intent.configuration,artifact.intent.keyFile,...artifact.intent.secrets,artifact.outputDirectory,receiptDirectory])if(inside(directory,other)||inside(other,directory))throw Error('SQL_BACKUP_PATH_OVERLAP');
 const commandTimeoutSeconds=raw.commandTimeoutSeconds??180,processTimeoutSeconds=raw.processTimeoutSeconds??600;
 if(!Number.isSafeInteger(commandTimeoutSeconds)||commandTimeoutSeconds<1||commandTimeoutSeconds>1800||!Number.isSafeInteger(processTimeoutSeconds)||processTimeoutSeconds<2*commandTimeoutSeconds+30||processTimeoutSeconds>7200)throw Error('INVALID_SQL_BACKUP_TIMEOUT');
 const sql={serverInstance:raw.serverInstance,database:raw.database,directory,trustServerCertificate:raw.trustServerCertificate??false,minimumRemainingBytes,maximumSourceBytes,commandTimeoutSeconds,processTimeoutSeconds,powerShell:pinned(root,raw.powerShell,'pwsh.exe',true),script:pinned(root,raw.script,'Backup-VInternSql.ps1'),budget:pinned(root,raw.budget,'SqlBackupBudget.psm1')};
 if(path.dirname(sql.script.path)!==path.dirname(sql.budget.path))throw Error('PAIRED_SQL_BACKUP_RUNTIME_REQUIRED');
 const requestHash=crypto.createHash('sha256').update(JSON.stringify({artifact:artifact.intent,receiptDirectory,sql})).digest('hex');
 return {root,jobId:artifact.jobId,receiptFile:local(root,path.join(receiptDirectory,artifact.jobId+'.json')),receiptDirectory,requestHash,sql,artifact,artifactOptions:{...base,root,jobId:artifact.jobId,receiptDirectory:artifact.receiptDirectory},directory:local(root,path.join(directory,artifact.jobId)),lockFile:local(root,path.join(directory,'sql-backup.lock'))};
}
async function runSqlBackupJob(options,dependencies={}){
 const plan=planSqlBackupJob(options),{root,jobId,receiptFile,receiptDirectory,requestHash,sql,directory}=plan;
 fs.mkdirSync(receiptDirectory,{recursive:true});let fd;
 try{fd=fs.openSync(receiptFile,'wx',0o600);}catch(error){
  if(error.code!=='EEXIST')throw error;let prior;try{if(fs.statSync(receiptFile).size>65536)throw Error();prior=JSON.parse(fs.readFileSync(receiptFile,'utf8'));}catch{throw Error('BACKUP_OUTCOME_UNKNOWN');}
  if(prior.requestHash!==requestHash)throw Error('BACKUP_INTENT_CONFLICT');
  if(prior.schemaVersion!==1||prior.jobId!==jobId||prior.receiptFile!==receiptFile||!['VERIFIED','FAILED','CANCELLED'].includes(prior.status)||!Number.isFinite(Date.parse(prior.completedAt)))throw Error('BACKUP_OUTCOME_UNKNOWN');
  if(prior.status==='VERIFIED'){if(prior.bundle!==plan.artifact.bundle||!/^[a-f0-9]{64}$/.test(prior.manifestHash??''))throw Error('BACKUP_OUTCOME_UNKNOWN');verify({root,bundle:prior.bundle,expectedManifestHash:prior.manifestHash});}return prior;
 }
 const receipt={schemaVersion:1,jobId,requestHash,status:'PROCESSING',startedAt:new Date().toISOString(),completedAt:null,receiptFile,bundle:plan.artifact.bundle,manifestHash:null,errorCode:null,sqlBackup:null,history:[],crossStoreConsistency:'NOT VERIFIED',sqlRestore:'NOT VERIFIED',offHostCopy:'NOT VERIFIED',scope:'Verified SQL backup followed by file/config/encrypted-secret bundle. No atomic cross-store, restore, off-host or production DR claim.'};
 try{fs.writeFileSync(fd,JSON.stringify(receipt,null,2));fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
 let stateHash=digest(receiptFile),fenced=false;
 const save=()=>{stateHash=replaceSqlReceipt(plan,receipt,stateHash);};
 const phase=name=>{receipt.history.push({phase:name,at:new Date().toISOString()});save();};let locked=false,unknown=false;
 try{
  if(dependencies.signal?.aborted){receipt.status='CANCELLED';receipt.errorCode='BACKUP_CANCELLED_BEFORE_SQL';return receipt;}
  fs.mkdirSync(sql.directory,{recursive:true});let lock;
  try{lock=fs.openSync(plan.lockFile,'wx',0o600);}catch(error){if(error.code==='EEXIST'){const blocked=Error('Busy or unreconciled SQL backup');blocked.code='SQL_BACKUP_BUSY';throw blocked;}throw error;}
  try{fs.writeFileSync(lock,JSON.stringify({schemaVersion:1,jobId,receiptFile,startedAt:receipt.startedAt,ownerPid:process.pid,ownerStartedAt:new Date(Date.now()-process.uptime()*1000).toISOString()}));fs.fsyncSync(lock);}finally{fs.closeSync(lock);}locked=true;
  if(fs.existsSync(directory)){const error=Error('Existing SQL outcome');error.code='SQL_BACKUP_OUTCOME_UNKNOWN';throw error;}
  fs.mkdirSync(directory);phase('SQL_BACKUP');
  const driver=dependencies.sqlBackup??require('./backup-sql-process.cjs').runWindowsSqlBackup;
  const result=await driver({root,sql,jobId,directory,logFile:local(root,path.join(receiptDirectory,jobId+'.sql.log')),signal:dependencies.signal});
  if(dependencies.signal?.aborted){const error=Error('Cancelled after SQL dispatch');error.code='SQL_BACKUP_OUTCOME_UNKNOWN';throw error;}
  const file=local(root,result?.backup??''),stat=fs.statSync(file);
  if(result?.status!=='VERIFIED'||result.sourceDatabase!==sql.database||result.verifyOnly!=='VERIFIED'||path.dirname(file)!==directory||!path.basename(file).startsWith(sql.database+'-')||!file.endsWith('.bak')||!stat.isFile()||stat.size<1||result.backupBytes!==stat.size||digest(file)!==result.sha256)throw Error('SQL_BACKUP_RESULT_INVALID');
  // Recheck pinned executable/module bytes after the native stage before trusting its output.
  for(const entry of [sql.powerShell,sql.script,sql.budget])if(digest(entry.path)!==entry.sha256)throw Error('SQL_BACKUP_RUNTIME_CHANGED');
  receipt.sqlBackup={path:file,bytes:stat.size,sha256:result.sha256,verifyOnly:'VERIFIED'};phase('SQL_VERIFIED');
  const disk=fs.statfsSync(root);if(disk.bavail*disk.bsize<plan.artifact.intent.maxBytes+sql.minimumRemainingBytes+65536){const error=Error('Bundle reserve');error.code='BACKUP_BUNDLE_DISK_BUDGET';throw error;}
  phase('ARTIFACT_BACKUP');const bundled=runBackupJob({...plan.artifactOptions,sqlBackup:file});
  if(bundled.status!=='VERIFIED')throw Error('ARTIFACT_BACKUP_FAILED');
  receipt.status='VERIFIED';receipt.manifestHash=bundled.manifestHash;receipt.artifactReceipt=bundled.receiptFile;receipt.bytes=bundled.bytes;phase('VERIFIED');
 }catch(error){
  if(error.code==='BACKUP_STATE_FENCED'){fenced=true;throw error;}
  unknown=error.code==='SQL_BACKUP_OUTCOME_UNKNOWN';receipt.status=unknown?'RECONCILIATION_REQUIRED':'FAILED';
  if(unknown)receipt.nativeProcess={pid:Number.isSafeInteger(error.ownedPid)?error.ownedPid:null,closed:error.ownedChildClosed===true};
  receipt.errorCode=unknown?'SQL_BACKUP_OUTCOME_UNKNOWN':['SQL_BACKUP_BUSY','BACKUP_BUNDLE_DISK_BUDGET'].includes(error.code)?error.code:receipt.sqlBackup?'ARTIFACT_BACKUP_FAILED':'SQL_BACKUP_FAILED';
 }finally{
  if(!fenced){receipt.completedAt=new Date().toISOString();save();}
  if(locked&&!unknown&&!fenced){const current=JSON.parse(fs.readFileSync(plan.lockFile,'utf8'));if(current.jobId!==jobId||current.receiptFile!==receiptFile)throw Error('SQL_BACKUP_LOCK_OWNERSHIP_CHANGED');fs.unlinkSync(plan.lockFile);}
 }
 return receipt;
}
module.exports={planSqlBackupJob,runSqlBackupJob,replaceSqlReceipt,digest};
if(require.main===module){
 require('./project-storage.cjs')();const controller=new AbortController(),abort=()=>controller.abort();process.once('SIGINT',abort);process.once('SIGTERM',abort);
 (async()=>{const root=fs.realpathSync(process.env.PROJECT_STORAGE_ROOT??path.resolve(__dirname,'../..')),file=local(root,process.argv[2]??'');if(fs.statSync(file).size>65536)throw Error('CONFIGURATION_BUDGET');const config=JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''));if(config.root&&fs.realpathSync(config.root)!==root)throw Error('ROOT_MISMATCH');if(process.argv.length!==3&&(process.argv.length!==5||process.argv[3]!=='--job-id'||!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(process.argv[4])))throw Error('JOB_ID_OVERRIDE');if(config.jobId&&process.argv[4]&&config.jobId.toLowerCase()!==process.argv[4].toLowerCase())throw Error('JOB_ID_CONFLICT');const receipt=await runSqlBackupJob({...config,root,jobId:process.argv[4]??config.jobId??crypto.randomUUID()},{signal:controller.signal});console.log(JSON.stringify(receipt));if(receipt.status!=='VERIFIED')process.exitCode=1;})().catch(error=>{console.error(['BACKUP_INTENT_CONFLICT','BACKUP_OUTCOME_UNKNOWN'].includes(error.message)?error.message:'SQL_BACKUP_JOB_CONFIGURATION_OR_STORAGE_ERROR');process.exitCode=2;}).finally(()=>{process.removeListener('SIGINT',abort);process.removeListener('SIGTERM',abort);});
}
