/* Hard deadline/resource supervision for the isolated restore CLI worker. */
'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {planRestoreJob,readRestoreJob}=require('./backup-restore-job.cjs');
const {runBoundedTest}=require('./bounded-test-process.cjs');
function logDigest(file){const fd=fs.openSync(file,'r'),buffer=Buffer.alloc(65536),digest=crypto.createHash('sha256');try{const size=fs.fstatSync(fd).size;if(size>1048576)throw Error('RESTORE_WORKER_OUTPUT_LIMIT');let total=0,count;while((count=fs.readSync(fd,buffer,0,buffer.length,null))>0){total+=count;if(total>1048576||total>size)throw Error('RESTORE_WORKER_OUTPUT_LIMIT');digest.update(buffer.subarray(0,count));}if(total!==size||fs.fstatSync(fd).size!==size)throw Error('RESTORE_WORKER_LOG_CHANGED');return digest.digest('hex');}finally{fs.closeSync(fd);}}
async function superviseRestoreJob(options,dependencies={}){
 const plan=planRestoreJob(options),token=crypto.randomUUID();
 if(dependencies.signal?.aborted)throw Object.assign(Error('RESTORE_CANCELLED_BEFORE_START'),{code:'RESTORE_CANCELLED_BEFORE_START'});
 fs.mkdirSync(plan.receiptDirectory,{recursive:true});
 const configFile=path.join(plan.receiptDirectory,plan.jobId+'.worker-'+token+'.json'),logFile=path.join(plan.receiptDirectory,plan.jobId+'.worker-'+token+'.log');
 const config=Buffer.from(JSON.stringify({...options,root:plan.root})),configHash=crypto.createHash('sha256').update(config).digest('hex');
 if(config.length>65536)throw Error('RESTORE_WORKER_CONFIG_LIMIT');
 const file=fs.openSync(configFile,'wx',0o600);try{fs.writeFileSync(file,config);fs.fsyncSync(file);}finally{fs.closeSync(file);}
 const log=fs.openSync(logFile,'wx',0o600);let guard;
 try{
  guard=await (dependencies.runWorker??runBoundedTest)({args:['--max-old-space-size=192',dependencies.workerFile??path.join(__dirname,'backup-restore-job.cjs'),'worker',configFile],cwd:plan.root,env:{...process.env,PROJECT_STORAGE_ROOT:plan.root,NODE_DISABLE_COMPILE_CACHE:'1',VINTERN_RESTORE_CONFIG_SHA256:configHash},stdio:['ignore',log,log],budgetMs:plan.intent.timeoutMs,minimumAvailableRamBytes:805306368,minimumAvailableDiskBytes:1073741824,diskRoot:plan.root,sampleIntervalMs:100,signal:dependencies.signal,getAvailableRam:()=>{if(fs.fstatSync(log).size>1048576)throw Error('RESTORE_WORKER_OUTPUT_LIMIT');return require('node:os').freemem();}});
 }finally{fs.closeSync(log);}
 if(!dependencies.runWorker)guard.resourceSource='host available RAM; worker log size guard uses the same sampler';
 let durable=null;try{durable=readRestoreJob(options);}catch(error){if(error.code!=='ENOENT'&&error.code!=='RESTORE_RECEIPT_INVALID')throw error;}
 let status=guard.safeStop?'SAFE_STOP':guard.exitCode===0&&durable?.status==='VERIFIED'?'VERIFIED':durable?.status==='VERIFIED'?'FAILED':['FAILED','CANCELLED','PARTIAL IMPLEMENTATION','OUTCOME_UNKNOWN'].includes(durable?.status)?durable.status:'OUTCOME_UNKNOWN',logSha256=null,logError=null;
 try{logSha256=logDigest(logFile);}catch(error){logError=error.message;if(status==='VERIFIED')status='FAILED';}
 const report={schemaVersion:1,status,jobId:plan.jobId,requestHash:plan.requestHash,scope:'Supervised isolated restore worker; last durable state is separately preserved and no SQL replay is authorized',guard,durableStatus:durable?.status??null,durablePhase:durable?.phase??null,logFile,logSha256,logError,configFile,configSha256:configHash,automaticReplay:false,completedAt:new Date().toISOString()};
 const receipt=path.join(plan.receiptDirectory,plan.jobId+'.worker-'+token+'.result.json');fs.writeFileSync(receipt,JSON.stringify(report,null,2),{flag:'wx',mode:0o600});return {...report,supervisorReceipt:receipt};
}
module.exports={superviseRestoreJob};
