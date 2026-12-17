import { randomUUID } from 'node:crypto';
import { fork } from 'node:child_process';
import { join } from 'node:path';
import { DataSource } from 'typeorm';
import source from '../src/database/data-source';
import { planningIntent } from '../src/ai-generation/planning-job.policy';
import { enqueuePlanningJob,claimPlanningJob } from '../src/ai-generation/planning-job-state';

describe('Real planning Node-process crash: journal recovery without inference or publication',()=>{
 let db:DataSource,actor:string,project:string,session:string;
 beforeAll(async()=>{
  const database=process.env.E2E_DB_NAME??'';if(source.options.type!=='mssql'||!/^VIntern_E2E_CI_\d+_\d+$/.test(database)||process.env.DB_HOST!=='127.0.0.1')throw Error('Owned isolated SQL required');
  db=new DataSource({...source.options,database,logging:false});await db.initialize();actor=randomUUID();project=randomUUID();session=randomUUID();
  await db.query("INSERT INTO users(id,email,username,displayName,passwordHash,status) VALUES(@0,@1,@0,N'Planning crash fixture','not-a-login','active')",[actor,actor+'@fixture.invalid']);
  await db.query("INSERT INTO projects(id,code,name,description,mentorId,status,difficulty) VALUES(@0,@0,N'Planning crash',N'Synthetic fixture',@1,'active','beginner')",[project,actor]);
  await db.query("INSERT INTO internship_sessions(id,code,name,status,leadInstructorId,startDate,endDate) VALUES(@0,@0,N'Planning crash','active',@1,SYSUTCDATETIME(),DATEADD(day,30,SYSUTCDATETIME()))",[session,actor]);
 },120000);
 afterAll(async()=>{if(db?.isInitialized)await db.destroy();});
 it.each(['claimed','dispatched'] as const)('recovers a killed %s worker according to the recorded dispatch boundary',async phase=>{
  const id=randomUUID(),contextHash='c'.repeat(64);
  await db.query("INSERT INTO ai_generation_batches(id,requestId,createdById,projectId,sessionId,summaryJson,status) VALUES(@0,NEWID(),@1,@2,@3,'{}','generating')",[id,actor,project,session]);
  await db.transaction(em=>enqueuePlanningJob(em,id,planningIntent({projectId:project,sessionId:session}),contextHash));
  const child=fork(join(__dirname,'fixtures/planning-process.cjs'),[id,contextHash,phase],{cwd:join(__dirname,'..'),execArgv:['--max-old-space-size=256','-r','ts-node/register/transpile-only'],env:{...process.env,AGENT_LANGSMITH_ENABLED:'false'},stdio:['ignore','ignore','ignore','ipc']});
  try{
   await new Promise<void>((resolve,reject)=>{const timeout=setTimeout(()=>{child.kill();reject(Error('Planning worker did not reach its durable boundary'));},30000);child.once('message',message=>{clearTimeout(timeout);if(message==='checkpointed')resolve();else reject(Error('Unexpected planning checkpoint'));});child.once('exit',()=>{clearTimeout(timeout);reject(Error('Planning process exited before its checkpoint'));});});
   const stopped=new Promise<void>(resolve=>child.once('exit',()=>resolve()));child.kill('SIGKILL');await stopped;
   await db.query('UPDATE ai_generation_batches SET generationLeaseUntil=DATEADD(second,-1,SYSUTCDATETIME()) WHERE id=@0',[id]);
   const recovered=await db.transaction(em=>claimPlanningJob(em,id,contextHash));
   const [row]=await db.query('SELECT status,generationPhase,generationAttempts,errorJson FROM ai_generation_batches WHERE id=@0',[id]);
   if(phase==='claimed'){
    expect(recovered).not.toBeNull();expect(row).toMatchObject({status:'generating',generationPhase:'claimed',generationAttempts:0});
    expect((await db.query('SELECT COUNT(*) n FROM planning_job_attempts WHERE planId=@0',[id]))[0].n).toBe(0);
   }else{
    expect(recovered).toBeNull();expect(row).toMatchObject({status:'failed',generationPhase:'review_required',generationAttempts:1});expect(JSON.parse(row.errorJson).code).toBe('GENERATION_INTERRUPTED_REVIEW_REQUIRED');
    expect((await db.query('SELECT status FROM planning_job_attempts WHERE planId=@0',[id]))).toEqual([{status:'interrupted'}]);
   }
   expect((await db.query('SELECT COUNT(*) n FROM ai_runs'))[0].n).toBe(0);expect((await db.query('SELECT COUNT(*) n FROM sprints WHERE sessionId=@0',[session]))[0].n).toBe(0);
  }finally{if(child.exitCode===null&&child.signalCode===null){const stopped=new Promise<void>(resolve=>child.once('exit',()=>resolve()));child.kill();await stopped;}}
 },60000);
});
