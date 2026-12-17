import {randomUUID} from 'node:crypto';
import {fork} from 'node:child_process';
import {join} from 'node:path';
import {DataSource} from 'typeorm';
import source from '../src/database/data-source';
import {Task} from '../src/tasks/entities/task.entity';
import {enqueueReviewJob,claimReviewJob} from '../src/code-review/code-review-job-state';
describe('Real code-review process crash without external dispatch',()=>{
 let db:DataSource,actor:string,project:string;
 beforeAll(async()=>{
  const database=process.env.E2E_DB_NAME??'';if(source.options.type!=='mssql'||!/^VIntern_E2E_CI_\d+_\d+$/.test(database)||process.env.DB_HOST!=='127.0.0.1')throw Error('Owned isolated SQL required');
  db=new DataSource({...source.options,database,logging:false});await db.initialize();actor=randomUUID();project=randomUUID();
  await db.query("INSERT INTO users(id,email,username,displayName,passwordHash,status) VALUES(@0,@1,@0,N'Review crash fixture','not-a-login','active')",[actor,actor+'@fixture.invalid']);
  await db.query("INSERT INTO projects(id,code,name,description,mentorId,status,difficulty) VALUES(@0,@0,N'Review crash',N'Synthetic fixture',@1,'active','beginner')",[project,actor]);
 },120000);
 afterAll(async()=>{if(db?.isInitialized)await db.destroy();});
 it.each(['claimed','dispatched'] as const)('recovers a killed %s worker without replaying an unknown execution',async phase=>{
  const task=await db.getRepository(Task).save({code:randomUUID(),title:'Synthetic crash recovery',projectId:project,assigneeId:actor,status:'review',priority:'medium',progress:50});
  const submission=randomUUID();await db.query("INSERT INTO task_submissions(id,taskId,internId,prUrl,summary,status,headSha,repositoryId) VALUES(@0,@1,@2,'https://github.com/fixture/repo/pull/1','Synthetic crash fixture','submitted',@3,12345)",[submission,task.id,actor,'a'.repeat(40)]);
  const id=(await db.transaction(em=>enqueueReviewJob(em,submission,actor)))!,contextHash='c'.repeat(64);
  const child=fork(join(__dirname,'fixtures/code-review-process.cjs'),[id,contextHash,phase],{cwd:join(__dirname,'..'),execArgv:['--max-old-space-size=256','-r','ts-node/register/transpile-only'],env:{...process.env,AGENT_LANGSMITH_ENABLED:'false'},stdio:['ignore','ignore','ignore','ipc']});
  try{
   await new Promise<void>((resolve,reject)=>{const timer=setTimeout(()=>{child.kill();reject(Error('Review process did not reach its checkpoint'));},30000);child.once('message',message=>{clearTimeout(timer);if(message==='checkpointed')resolve();else reject(Error('Unexpected review checkpoint'));});child.once('exit',()=>{clearTimeout(timer);reject(Error('Review process exited before checkpoint'));});});
   const exited=new Promise<void>(resolve=>child.once('exit',()=>resolve()));child.kill('SIGKILL');await exited;
   await db.query('UPDATE submission_code_reviews SET leaseUntil=DATEADD(second,-1,SYSUTCDATETIME()) WHERE id=@0',[id]);
   const recovered=await db.transaction(em=>claimReviewJob(em,id,contextHash));
   const [row]=await db.query('SELECT status,jobPhase,jobAttempts,errorCode FROM submission_code_reviews WHERE id=@0',[id]);
   if(phase==='claimed'){
    expect(recovered).not.toBeNull();expect(row).toMatchObject({status:'running',jobPhase:'claimed',jobAttempts:0});
    expect((await db.query('SELECT COUNT(*) n FROM code_review_attempts WHERE reviewId=@0',[id]))[0].n).toBe(0);
   }else{
    expect(recovered).toBeNull();expect(row).toEqual({status:'failed',jobPhase:'review_required',jobAttempts:1,errorCode:'REVIEW_INTERRUPTED_REVIEW_REQUIRED'});
    expect((await db.query('SELECT status FROM code_review_attempts WHERE reviewId=@0',[id]))).toEqual([{status:'interrupted'}]);
   }
   expect((await db.query('SELECT status,score,reviewerId FROM task_submissions WHERE id=@0',[submission]))[0]).toEqual({status:'submitted',score:null,reviewerId:null});
   expect((await db.query('SELECT COUNT(*) n FROM ai_runs'))[0].n).toBe(0);expect((await db.getRepository(Task).findOneByOrFail({id:task.id})).status).toBe('review');
  }finally{if(child.exitCode===null&&child.signalCode===null){const exited=new Promise<void>(resolve=>child.once('exit',()=>resolve()));child.kill();await exited;}}
 },60000);
});
