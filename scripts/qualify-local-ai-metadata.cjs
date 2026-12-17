require('./project-storage.cjs')();
require('dotenv').config({path:require('node:path').resolve(__dirname,'../.env'),quiet:true});
/* Real SQL admission metadata test, never a claim about CV uploads or AI inference. */
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),{randomUUID}=require('node:crypto');
const root=path.resolve(__dirname,'..');require('dotenv').config({path:path.join(root,'.env'),quiet:true});
const {DataSource}=require('typeorm'),{ConfigService}=require('@nestjs/config');
const source=require('../dist/database/data-source').default,{SqlLocalAdmission}=require('../dist/ai/execution/sql-local-admission');
const name=process.env.AI_QUALIFICATION_DATABASE;
if(!/^VIntern_(?:LocalAI|Sandbox|E2E)[A-Za-z0-9_]+$/.test(name??'')||!['127.0.0.1','localhost'].includes(process.env.DB_HOST??''))throw Error('Explicit isolated local SQL database is required.');
const levels=(process.env.AI_QUALIFICATION_LEVELS??'20,100').split(',').map(Number);
if(levels.some(n=>![20,100,1000,10000].includes(n)))throw Error('Unsupported controlled metadata level.');
const minimum=Number(process.env.AI_QUALIFICATION_MIN_FREE_MB??512)*1048576,maximumMs=Number(process.env.AI_QUALIFICATION_MAX_MS??60000);
if(!Number.isFinite(minimum)||minimum<268435456||!Number.isFinite(maximumMs)||maximumMs<1000||maximumMs>600000)throw Error('Invalid qualification safety limits.');
const output=path.resolve(process.env.AI_QUALIFICATION_OUTPUT??path.join(root,'.runtime/local-ai-metadata.json'));
const workspace=path.resolve(process.env.PROJECT_STORAGE_ROOT??path.join(root,'..')),relative=path.relative(workspace,output);
if(relative.startsWith('..')||path.isAbsolute(relative)||fs.existsSync(output))throw Error('Use a new evidence file inside project storage.');
const report={kind:'SQL admission metadata only; no uploaded CVs, logged-in users, HTTP workload, or Ollama inference',database:name,startedAt:new Date().toISOString(),levels:[],realAiCalls:0,status:'RUNNING'};
const save=()=>{fs.mkdirSync(path.dirname(output),{recursive:true});fs.writeFileSync(output,JSON.stringify(report,null,2));};
const safety=()=>{if(os.freemem()<minimum)throw Error('SAFE_STOP_FREE_RAM');const disk=fs.statfsSync(path.dirname(output));if(disk.bavail*disk.bsize<1073741824)throw Error('SAFE_STOP_FREE_DISK');};
(async()=>{save();safety();const db=new DataSource({...source.options,host:'127.0.0.1',database:name,logging:false});await db.initialize();try{
 await db.runMigrations({transaction:'all'});const config=new ConfigService({OLLAMA_GLOBAL_CONCURRENCY:1,OLLAMA_MODEL_CONCURRENCY:1,OLLAMA_FEATURE_CONCURRENCY:1,OLLAMA_QUEUE_LIMIT:10000,OLLAMA_ADMISSION_TIMEOUT_MS:60000});const gate=new SqlLocalAdmission(db,config);
 const [running]=await db.query('SELECT COUNT(*) n FROM ai_local_jobs WHERE capacityHeld=1 OR status=\'QUEUED\'');if(Number(running.n))throw Error('Drain fixture jobs before a metadata load test.');
 const [before]=await db.query('SELECT * FROM ai_local_control WHERE id=1');await db.query('UPDATE ai_local_control SET paused=1,queueLimit=10000,version=version+1 WHERE id=1');
 try{for(const count of levels){const began=Date.now(),feature='qualification.metadata.'+randomUUID(),durations=[];let inserted=0;const deadline=new Date(Date.now()+600000);
  try{for(let at=0;at<count;at+=4){safety();if(Date.now()-began>maximumMs)throw Error('SAFE_STOP_TIME_BUDGET');const n=Math.min(4,count-at);await Promise.all(Array.from({length:n},async()=>{const t=performance.now();await gate.enqueue({id:randomUUID(),owner:randomUUID(),requestId:randomUUID(),actorId:null,feature,model:'synthetic-metadata-only',priority:0,deadline});durations.push(performance.now()-t);inserted++;}));}
   const [persisted]=await db.query("SELECT COUNT(*) n FROM ai_local_jobs WHERE feature=@0 AND status='QUEUED'",[feature]);if(Number(persisted.n)!==count)throw Error('Persisted count mismatch');durations.sort((a,b)=>a-b);const p=q=>durations[Math.ceil(durations.length*q)-1];const result={target:count,persisted:inserted,status:'VERIFIED',elapsedMs:Date.now()-began,enqueueP50Ms:p(.5),enqueueP95Ms:p(.95),enqueueP99Ms:p(.99),workersDispatched:0};report.levels.push(result);console.log(JSON.stringify(result));save();
  }catch(error){report.levels.push({target:count,persisted:inserted,status:error.message.startsWith('SAFE_STOP')?'SAFE_STOP':'FAILED',elapsedMs:Date.now()-began,error:error.message});save();throw error;
  }finally{await db.query("UPDATE ai_local_jobs SET status='CANCELLED',completedAt=SYSUTCDATETIME(),errorCode='QUALIFICATION_METADATA_ONLY' WHERE feature=@0 AND status='QUEUED'",[feature]);}
 }}finally{await db.query('UPDATE ai_local_control SET paused=@0,queueLimit=@1,version=version+1 WHERE id=1',[before.paused,before.queueLimit]);}
 report.status='VERIFIED';
 }finally{await db.destroy();}})().catch(error=>{report.status=error.message.startsWith('SAFE_STOP')?'SAFE_STOP':'FAILED';report.error=error.message;process.exitCode=1;}).finally(()=>{report.completedAt=new Date().toISOString();save();});
