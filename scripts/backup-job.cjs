/* Artifact backup job only. SQL backup/restore, off-host transport and service operations are separate. */
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {resolveProjectPath:local}=require('./project-storage.cjs'),{backup,verify}=require('./backup-bundle.cjs');
function within(base,file){const relative=path.relative(base,file);return !relative||!relative.startsWith('..')&&!path.isAbsolute(relative);}
function planBackupJob(options){
 const allowed=['root','jobId','uploads','configuration','keyFile','secrets','sqlBackup','outputDirectory','receiptDirectory','maxBytes'];
 if(!options||typeof options!=='object'||Array.isArray(options)||Object.keys(options).some(key=>!allowed.includes(key))||!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(options.jobId??'')||!Array.isArray(options.secrets)||options.secrets.length>64||options.maxBytes!==undefined&&(!Number.isSafeInteger(options.maxBytes)||options.maxBytes<1||options.maxBytes>1099511627776))throw Error('INVALID_BACKUP_JOB_CONFIGURATION');
 if(options.sqlBackup!==undefined&&(typeof options.sqlBackup!=='string'||!options.sqlBackup.trim()))throw Error('INVALID_BACKUP_JOB_SQL_PATH');
 const root=fs.realpathSync(options.root),jobId=options.jobId.toLowerCase(),outputDirectory=local(root,options.outputDirectory),receiptDirectory=local(root,options.receiptDirectory);
 const intent={uploads:local(root,options.uploads),configuration:local(root,options.configuration),keyFile:local(root,options.keyFile),secrets:options.secrets.map(file=>local(root,file)),sqlBackup:options.sqlBackup?local(root,options.sqlBackup):null,maxBytes:options.maxBytes??268435456,outputDirectory};
 if([intent.uploads,intent.configuration].some(source=>[outputDirectory,receiptDirectory].some(target=>within(source,target)||within(target,source)))||within(outputDirectory,receiptDirectory)||within(receiptDirectory,outputDirectory))throw Error('BACKUP_JOB_PATH_OVERLAP');
 const bundle=local(root,path.join(outputDirectory,jobId)),receiptFile=local(root,path.join(receiptDirectory,jobId+'.json'));
 const requestHash=crypto.createHash('sha256').update(JSON.stringify(intent)).digest('hex');
 return {root,jobId,outputDirectory,receiptDirectory,intent,bundle,receiptFile,requestHash};
}
function runBackupJob(options){
 const {root,jobId,receiptDirectory,intent,bundle,receiptFile,requestHash}=planBackupJob(options);
 fs.mkdirSync(receiptDirectory,{recursive:true});
 let fd;
 try{fd=fs.openSync(receiptFile,'wx',0o600);}catch(error){
  if(error.code!=='EEXIST')throw error;
  let prior;try{if(fs.statSync(receiptFile).size>65536)throw Error('LARGE_RECEIPT');prior=JSON.parse(fs.readFileSync(receiptFile,'utf8'));}catch{throw Error('BACKUP_OUTCOME_UNKNOWN');}
  if(prior.requestHash!==requestHash)throw Error('BACKUP_INTENT_CONFLICT');
  if(prior.schemaVersion!==1||prior.jobId!==jobId||prior.bundle!==bundle||prior.receiptFile!==receiptFile||!['VERIFIED','FAILED'].includes(prior.status)||!Number.isFinite(Date.parse(prior.completedAt))||prior.status==='VERIFIED'&&!/^[a-f0-9]{64}$/.test(prior.manifestHash??''))throw Error('BACKUP_OUTCOME_UNKNOWN');
  return prior;
 }
 const receipt={schemaVersion:1,jobId,requestHash,status:'PROCESSING',startedAt:new Date().toISOString(),completedAt:null,receiptFile,bundle,manifestHash:null,errorCode:null,sqlRestore:'NOT VERIFIED',offHostCopy:'NOT VERIFIED',scope:'Artifact bundle creation and integrity only; no cross-store, SQL restore, off-host or production DR acceptance'};
 try{fs.writeFileSync(fd,JSON.stringify(receipt,null,2));fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
 try{
  const result=backup({root,output:bundle,...intent});verify({root,bundle,expectedManifestHash:result.manifestHash});
  Object.assign(receipt,{status:'VERIFIED',manifestHash:result.manifestHash,bytes:result.bytes,elapsedMs:result.elapsedMs,sqlArtifactIncluded:result.sqlIncluded});
 }catch(error){receipt.status='FAILED';receipt.errorCode=error.code==='BACKUP_VERIFICATION_BUDGET'?'BACKUP_VERIFICATION_BUDGET':'BACKUP_FAILED';}
 receipt.completedAt=new Date().toISOString();
 const replacement=local(root,receiptFile+'.completed-'+crypto.randomUUID());
 const completeFd=fs.openSync(replacement,'wx',0o600);
 try{fs.writeFileSync(completeFd,JSON.stringify(receipt,null,2));fs.fsyncSync(completeFd);}finally{fs.closeSync(completeFd);}
 // Both absolute paths are owned files inside the validated receipt directory.
 fs.renameSync(replacement,receiptFile);
 return receipt;
}
module.exports={runBackupJob,planBackupJob};
if(require.main===module){
 require('./project-storage.cjs')();
 try{
  const root=fs.realpathSync(process.env.PROJECT_STORAGE_ROOT??path.resolve(__dirname,'../..')),file=local(root,process.argv[2]);
  if(!fs.statSync(file).isFile()||fs.statSync(file).size>65536)throw Error('INVALID_CONFIGURATION');
  const config=JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''));
  if(config.root&&fs.realpathSync(config.root)!==root)throw Error('ROOT_MISMATCH');
  if(process.argv.length!==3&&(process.argv.length!==5||process.argv[3]!=='--job-id'||!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(process.argv[4])))throw Error('INVALID_JOB_ID_OVERRIDE');
  if(process.argv[4]&&config.jobId!==undefined&&config.jobId.toLowerCase()!==process.argv[4].toLowerCase())throw Error('JOB_ID_CONFLICT');
  const report=runBackupJob({...config,root,jobId:process.argv[4]??config.jobId??crypto.randomUUID()});console.log(JSON.stringify(report));if(report.status!=='VERIFIED')process.exitCode=1;
 }catch(error){console.error(['BACKUP_INTENT_CONFLICT','BACKUP_OUTCOME_UNKNOWN'].includes(error.message)?error.message:'BACKUP_JOB_CONFIGURATION_OR_STORAGE_ERROR');process.exitCode=2;}
}
