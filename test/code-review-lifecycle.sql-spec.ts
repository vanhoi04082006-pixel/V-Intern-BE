import { randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
import source from '../src/database/data-source';
import { Task } from '../src/tasks/entities/task.entity';
import { TrackCodeReviewLifecycle1796401200000 } from '../src/database/migrations/1796401200000-TrackCodeReviewLifecycle';
import {CompleteCodeReviewWorker1796408400000} from '../src/database/migrations/1796408400000-CompleteCodeReviewWorker';
import {CodeReviewWorker} from '../src/code-review/code-review.worker';
import {CodeReviewService} from '../src/code-review/code-review.service';
import {DomainWorkers} from '../src/operations/domain-workers.service';
import {ConfigService} from '@nestjs/config';
import { enqueueReviewJob,claimReviewJob,heartbeatReviewJob,waitForReviewAi,beginReviewCollection,startReviewAttempt,finishReviewAttempt } from '../src/code-review/code-review-job-state';

describe('Code review additive lifecycle schema on owned native SQL',()=>{
 let db:DataSource,actor:string,project:string,submission:string,legacy:string;
 beforeAll(async()=>{
  const database=process.env.E2E_DB_NAME??'';
  if(source.options.type!=='mssql'||!/^VIntern_E2E_CI_\d+_\d+$/.test(database))throw Error('Owned isolated SQL fixture required');
  db=new DataSource({...source.options,database,logging:false});await db.initialize();await db.runMigrations({transaction:'all'});
  actor=randomUUID();project=randomUUID();submission=randomUUID();legacy=randomUUID();
  await db.query("INSERT INTO users(id,email,username,displayName,passwordHash,status) VALUES(@0,@1,@0,'Review schema fixture','not-a-login','active')",[actor,actor+'@fixture.invalid']);
  await db.query("INSERT INTO projects(id,code,name,description,mentorId,status,difficulty) VALUES(@0,@0,'Review schema','Synthetic fixture',@1,'active','beginner')",[project,actor]);
  const task=await db.getRepository(Task).save({code:randomUUID(),title:'Synthetic review task',projectId:project,assigneeId:actor,status:'review',priority:'medium',progress:50});
  await db.query("INSERT INTO task_submissions(id,taskId,internId,prUrl,summary,status,headSha) VALUES(@0,@1,@2,'https://github.com/fixture/repo/pull/1','Synthetic schema fixture','submitted',@3)",[submission,task.id,actor,'a'.repeat(40)]);
  await db.query("INSERT INTO submission_code_reviews(id,submissionId,headSha,status,leaseId) VALUES(@0,@1,@2,'running',NEWID())",[legacy,submission,'a'.repeat(40)]);
 },120000);
 afterAll(async()=>{if(db?.isInitialized)await db.destroy();});
 async function freshSubmission(){
  const task=await db.getRepository(Task).save({code:randomUUID(),title:'Synthetic review lifecycle',projectId:project,assigneeId:actor,status:'review',priority:'medium',progress:50});
  const id=randomUUID();await db.query("INSERT INTO task_submissions(id,taskId,internId,prUrl,summary,status,headSha,repositoryId) VALUES(@0,@1,@2,'https://github.com/fixture/repo/pull/1','Synthetic fixture','submitted',@3,12345)",[id,task.id,actor,'a'.repeat(40)]);
  return {id,task};
 }
 it('preserves legacy actor, phase, attempts, heartbeat and timing as unknown',async()=>{
  const [row]=await db.query('SELECT status,requestedById,jobPhase,jobAttempts,availabilityChecks,taskVersion,contextHash,leaseUntil,heartbeatAt,startedAt,deadlineAt,nextAttemptAt,controlVersion FROM submission_code_reviews WHERE id=@0',[legacy]);
  expect(row).toEqual({status:'running',requestedById:null,jobPhase:null,jobAttempts:null,availabilityChecks:null,taskVersion:null,contextHash:null,
   leaseUntil:null,heartbeatAt:null,startedAt:null,deadlineAt:null,nextAttemptAt:null,controlVersion:null});
 });
 it('round-trips unused metadata transactionally while preserving legacy review rows and status constraints',async()=>{
  const runner=db.createQueryRunner();await runner.connect();await runner.startTransaction();
  try{const migration=new TrackCodeReviewLifecycle1796401200000(),worker=new CompleteCodeReviewWorker1796408400000();await worker.down(runner);await migration.down(runner);await migration.up(runner);await worker.up(runner);await runner.commitTransaction();}
  catch(error){await runner.rollbackTransaction();throw error;}finally{await runner.release();}
  expect((await db.query('SELECT status FROM submission_code_reviews WHERE id=@0',[legacy]))[0].status).toBe('running');
 });
 it('enforces exactly one active queued/waiting/running job per submission while retaining completed history',async()=>{
  await db.query("UPDATE submission_code_reviews SET status='failed' WHERE id=@0",[legacy]);
  const id=randomUUID();await db.query(`INSERT INTO submission_code_reviews(id,submissionId,headSha,status,leaseId,requestedById,jobPhase,jobAttempts,availabilityChecks,controlVersion)
    VALUES(@0,@1,@2,'queued',NEWID(),@3,'queued',0,0,1)`,[id,submission,'a'.repeat(40),actor]);
  await expect(db.query("INSERT INTO submission_code_reviews(id,submissionId,headSha,status,leaseId) VALUES(NEWID(),@0,@1,'waiting_ai',NEWID())",[submission,'a'.repeat(40)])).rejects.toThrow();
  expect((await db.query("SELECT COUNT(*) n FROM submission_code_reviews WHERE submissionId=@0 AND status IN('queued','waiting_ai','running')",[submission]))[0].n).toBe(1);
  expect((await db.query('SELECT COUNT(*) n FROM submission_code_reviews WHERE submissionId=@0',[submission]))[0].n).toBe(2);
 });
 it('refuses rollback after any lifecycle observations rather than discarding history',async()=>{
  await db.query("INSERT INTO code_review_events(reviewId,eventType,actorId) VALUES(@0,'legacy_observed',@1)",[legacy,actor]);
  const runner=db.createQueryRunner();await runner.connect();await runner.startTransaction();
  try{await expect(new TrackCodeReviewLifecycle1796401200000().down(runner)).rejects.toThrow('Preserve code review lifecycle observations');}
  finally{await runner.rollbackTransaction();await runner.release();}
  expect((await db.query('SELECT COUNT(*) n FROM code_review_events WHERE reviewId=@0',[legacy]))[0].n).toBe(1);
 });
 it('enqueues exactly once inside concurrent submission transactions and never replays its terminal job',async()=>{
  const item=await freshSubmission();
  const ids=await Promise.all([db.transaction(em=>enqueueReviewJob(em,item.id,actor)),db.transaction(em=>enqueueReviewJob(em,item.id,actor))]);
  expect(ids[0]).not.toBeNull();expect(ids[0]).toBe(ids[1]);
  const [row]=await db.query('SELECT status,jobPhase,jobAttempts,startedAt FROM submission_code_reviews WHERE id=@0',[ids[0]]);
  expect(row).toEqual({status:'queued',jobPhase:'queued',jobAttempts:0,startedAt:null});
  expect((await db.query("SELECT COUNT(*) n FROM code_review_events WHERE reviewId=@0 AND eventType='queued'",[ids[0]]))[0].n).toBe(1);
  expect((await db.query("SELECT COUNT(*) n FROM audit_logs WHERE targetId=@0 AND action='code_review.lifecycle'",[ids[0]]))[0].n).toBe(1);
  await db.query("UPDATE submission_code_reviews SET status='failed',jobPhase='failed' WHERE id=@0",[ids[0]]);
  expect(await db.transaction(em=>enqueueReviewJob(em,item.id,actor))).toBe(ids[0]);
  expect((await db.query('SELECT COUNT(*) n FROM submission_code_reviews WHERE submissionId=@0',[item.id]))[0].n).toBe(1);
 });
 it('admits one lease, renews without changing control version, and safely reclaims only undispatched expired work',async()=>{
  const item=await freshSubmission(),id=(await db.transaction(em=>enqueueReviewJob(em,item.id,actor)))!;
  const leases=(await Promise.all([db.transaction(em=>claimReviewJob(em,id,'c'.repeat(64))),db.transaction(em=>claimReviewJob(em,id,'c'.repeat(64)))])).filter(lease=>lease!==null);
  expect(leases).toHaveLength(1);const first=leases[0]!;
  const [version]=await db.query('SELECT controlVersion FROM submission_code_reviews WHERE id=@0',[id]);
  expect(await heartbeatReviewJob(db,first)).toBe(true);
  expect((await db.query('SELECT controlVersion FROM submission_code_reviews WHERE id=@0',[id]))[0]).toEqual(version);
  await db.query('UPDATE submission_code_reviews SET leaseUntil=DATEADD(second,-1,SYSUTCDATETIME()) WHERE id=@0',[id]);
  expect(await heartbeatReviewJob(db,first)).toBe(false);
  const next=await db.transaction(em=>claimReviewJob(em,id,'c'.repeat(64)));expect(next?.token).not.toBe(first.token);
  expect((await db.query('SELECT jobAttempts,startedAt FROM submission_code_reviews WHERE id=@0',[id]))[0]).toEqual({jobAttempts:0,startedAt:null});
  expect((await db.query('SELECT COUNT(*) n FROM code_review_attempts WHERE reviewId=@0',[id]))[0].n).toBe(0);
 });
 it('waits for AI with backoff and zero attempts, then refuses automatic replay after a protected dispatch receipt',async()=>{
  const item=await freshSubmission(),id=(await db.transaction(em=>enqueueReviewJob(em,item.id,actor)))!;
  const first=(await db.transaction(em=>claimReviewJob(em,id,'c'.repeat(64))))!;
  await db.transaction(em=>waitForReviewAi(em,first));
  expect((await db.query('SELECT status,jobPhase,jobAttempts,availabilityChecks,startedAt FROM submission_code_reviews WHERE id=@0',[id]))[0])
   .toEqual({status:'waiting_ai',jobPhase:'waiting_ai',jobAttempts:0,availabilityChecks:1,startedAt:null});
  expect(await db.transaction(em=>claimReviewJob(em,id,'c'.repeat(64)))).toBeNull();
  await db.query('UPDATE submission_code_reviews SET nextAttemptAt=DATEADD(second,-1,SYSUTCDATETIME()) WHERE id=@0',[id]);
  const lease=(await db.transaction(em=>claimReviewJob(em,id,'c'.repeat(64))))!;
  await db.transaction(em=>beginReviewCollection(em,lease));const attempt=await db.transaction(em=>startReviewAttempt(em,lease,actor));
  expect(attempt).not.toBe(lease.token);
  // A durable dispatch receipt outranks a stale phase projection when deciding whether replay is safe.
  await db.query("UPDATE submission_code_reviews SET jobPhase='collecting' WHERE id=@0",[id]);
  await db.query('UPDATE submission_code_reviews SET leaseUntil=DATEADD(second,-1,SYSUTCDATETIME()) WHERE id=@0',[id]);
  expect(await db.transaction(em=>claimReviewJob(em,id,'c'.repeat(64)))).toBeNull();
  expect((await db.query('SELECT status,jobPhase,errorCode,jobAttempts FROM submission_code_reviews WHERE id=@0',[id]))[0])
   .toEqual({status:'failed',jobPhase:'review_required',errorCode:'REVIEW_INTERRUPTED_REVIEW_REQUIRED',jobAttempts:1});
  expect((await db.query('SELECT status,errorCode FROM code_review_attempts WHERE id=@0',[attempt]))[0])
   .toEqual({status:'interrupted',errorCode:'REVIEW_INTERRUPTED_REVIEW_REQUIRED'});
  await expect(db.transaction(em=>finishReviewAttempt(em,lease,'needs_changes'))).rejects.toMatchObject({status:409});
  expect((await db.query('SELECT status,score FROM task_submissions WHERE id=@0',[item.id]))[0]).toEqual({status:'submitted',score:null});
 });
 it('does not claim stale task context or expired job deadlines',async()=>{
  const stale=await freshSubmission(),first=(await db.transaction(em=>enqueueReviewJob(em,stale.id,actor)))!;
  await db.query('UPDATE tasks SET version=version+1 WHERE id=@0',[stale.task.id]);
  expect(await db.transaction(em=>claimReviewJob(em,first,'c'.repeat(64)))).toBeNull();
  expect((await db.query('SELECT errorCode FROM submission_code_reviews WHERE id=@0',[first]))[0].errorCode).toBe('REVIEW_CONTEXT_CHANGED');
  const expired=await freshSubmission(),second=(await db.transaction(em=>enqueueReviewJob(em,expired.id,actor)))!;
  await db.query('UPDATE submission_code_reviews SET deadlineAt=DATEADD(second,-1,SYSUTCDATETIME()) WHERE id=@0',[second]);
  expect(await db.transaction(em=>claimReviewJob(em,second,'c'.repeat(64)))).toBeNull();
  expect((await db.query('SELECT errorCode FROM submission_code_reviews WHERE id=@0',[second]))[0].errorCode).toBe('REVIEW_DEADLINE_EXPIRED');
 });
 it('recovers expired work ahead of more than25 old queued jobs while the queue is paused',async()=>{
  for(let n=0;n<26;n++){
   const item=await freshSubmission(),id=(await db.transaction(em=>enqueueReviewJob(em,item.id,actor)))!;
   await db.query('UPDATE submission_code_reviews SET createdAt=DATEADD(day,-1,SYSUTCDATETIME()),nextAttemptAt=DATEADD(day,-1,SYSUTCDATETIME()) WHERE id=@0',[id]);
  }
  const item=await freshSubmission(),id=(await db.transaction(em=>enqueueReviewJob(em,item.id,actor)))!;
  await db.transaction(em=>claimReviewJob(em,id,'c'.repeat(64)));await db.query('UPDATE submission_code_reviews SET leaseUntil=DATEADD(second,-1,SYSUTCDATETIME()) WHERE id=@0',[id]);
  const service={registerDurableDispatcher:jest.fn(),prepareDurableReview:jest.fn(),executeReservedReview:jest.fn()};
  const controls={register:jest.fn(),observe:jest.fn(),canPoll:async()=>false,beforeClaim:async()=>false};
  const worker=new CodeReviewWorker(db,service as unknown as CodeReviewService,new ConfigService({NODE_ENV:'test',AI_PROVIDER:'mock'}),controls as unknown as DomainWorkers);
  try{
   await worker.scan();const until=Date.now()+5000;let state;
   do{[state]=await db.query('SELECT status,jobPhase,jobAttempts FROM submission_code_reviews WHERE id=@0',[id]);if(state.status==='queued')break;await new Promise(resolve=>setTimeout(resolve,25));}while(Date.now()<until);
   expect(state).toEqual({status:'queued',jobPhase:'queued',jobAttempts:0});expect(service.prepareDurableReview).not.toHaveBeenCalled();expect(service.executeReservedReview).not.toHaveBeenCalled();
   expect((await db.query('SELECT COUNT(*) n FROM code_review_attempts WHERE reviewId=@0',[id]))[0].n).toBe(0);
  }finally{await worker.onModuleDestroy();}
 });

});
