import { randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
import source from '../src/database/data-source';
import { TrackPlanningJobLifecycle1796380800000 } from '../src/database/migrations/1796380800000-TrackPlanningJobLifecycle';
import { enqueuePlanningJob, claimPlanningJob, heartbeatPlanningJob, startPlanningAttempt, finishPlanningAttempt, waitForPlanningAi,linkPlanningAiRun } from '../src/ai-generation/planning-job-state';
import { planningIntent } from '../src/ai-generation/planning-job.policy';

describe('Planning lifecycle additive native SQL metadata',()=>{
 let db:DataSource,plan:string;
 beforeAll(async()=>{
  const database=process.env.E2E_DB_NAME??'';
  if(source.options.type!=='mssql'||!/^VIntern_E2E_CI_\d+_\d+$/.test(database))throw Error('Owned isolated SQL fixture required');
  db=new DataSource({...source.options,database,logging:false});await db.initialize();
  const actor=randomUUID(),project=randomUUID(),session=randomUUID();plan=randomUUID();
  await db.query("INSERT INTO users(id,email,username,displayName,passwordHash,status) VALUES(@0,@1,@0,N'Planning schema fixture','not-a-login','active')",[actor,actor+'@fixture.invalid']);
  await db.query("INSERT INTO projects(id,code,name,description,mentorId,status,difficulty) VALUES(@0,@0,N'Planning schema',N'Synthetic fixture',@1,'active','beginner')",[project,actor]);
  await db.query("INSERT INTO internship_sessions(id,code,name,status,leadInstructorId,startDate,endDate) VALUES(@0,@0,N'Planning schema','active',@1,SYSUTCDATETIME(),DATEADD(day,1,SYSUTCDATETIME()))",[session,actor]);
  await db.query("INSERT INTO ai_generation_batches(id,requestId,createdById,projectId,sessionId,summaryJson,status) VALUES(@0,NEWID(),@1,@2,@3,'{}','generating')",[plan,actor,project,session]);
 },120000);
 afterAll(async()=>{if(db?.isInitialized)await db.destroy();});
 it('leaves pre-instrumentation timing, attempt counts and original intent unknown',async()=>{
  const [row]=await db.query('SELECT status,generationPhase,generationAttempts,generationStartedAt,generationCompletedAt,generationIntentJson FROM ai_generation_batches WHERE id=@0',[plan]);
  expect(row).toEqual({status:'generating',generationPhase:null,generationAttempts:null,generationStartedAt:null,generationCompletedAt:null,generationIntentJson:null});
 });
 it('round-trips unused additive metadata transactionally while preserving the original draft row',async()=>{
  const runner=db.createQueryRunner();await runner.connect();await runner.startTransaction();
  try{const migration=new TrackPlanningJobLifecycle1796380800000();await migration.down(runner);await migration.up(runner);await runner.commitTransaction();}
  catch(error){await runner.rollbackTransaction();throw error;}finally{await runner.release();}
  expect((await db.query('SELECT status FROM ai_generation_batches WHERE id=@0',[plan]))[0].status).toBe('generating');
 });
 it('refuses destructive rollback once actual lifecycle observations exist',async()=>{
  await db.query("INSERT INTO planning_job_events(planId,eventType) VALUES(@0,'legacy_observed')",[plan]);
  const runner=db.createQueryRunner();await runner.connect();await runner.startTransaction();
  try{await expect(new TrackPlanningJobLifecycle1796380800000().down(runner)).rejects.toThrow('Preserve planning job lifecycle history');}
  finally{await runner.rollbackTransaction();await runner.release();}
  expect((await db.query('SELECT COUNT(*) n FROM planning_job_events WHERE planId=@0',[plan]))[0].n).toBe(1);
 });
 it('admits exactly one concurrent business lease and rejects an expired owner heartbeat without inventing an inference attempt',async()=>{
  const id=randomUUID();
  await db.query("INSERT INTO ai_generation_batches(id,requestId,createdById,projectId,sessionId,summaryJson,status) SELECT @0,NEWID(),createdById,projectId,sessionId,'{}','generating' FROM ai_generation_batches WHERE id=@1",[id,plan]);
  const [row]=await db.query('SELECT projectId,sessionId FROM ai_generation_batches WHERE id=@0',[id]);
  await db.transaction(em=>enqueuePlanningJob(em,id,planningIntent({projectId:row.projectId,sessionId:row.sessionId,sprintCount:2}),'a'.repeat(64)));
  const leases=(await Promise.all([db.transaction(em=>claimPlanningJob(em,id,'a'.repeat(64))),db.transaction(em=>claimPlanningJob(em,id,'a'.repeat(64)))])).filter(lease=>lease!==null);
  expect(leases).toHaveLength(1);
  const [versionBefore]=await db.query('SELECT generationControlVersion version FROM ai_generation_batches WHERE id=@0',[id]);
  expect(await heartbeatPlanningJob(db,leases[0]!)).toBe(true);
  expect((await db.query('SELECT generationControlVersion version FROM ai_generation_batches WHERE id=@0',[id]))[0]).toEqual(versionBefore);
  expect((await db.query('SELECT generationAttempts,generationStartedAt,generationPhase FROM ai_generation_batches WHERE id=@0',[id]))[0]).toEqual({generationAttempts:0,generationStartedAt:null,generationPhase:'claimed'});
  expect((await db.query('SELECT COUNT(*) n FROM planning_job_attempts WHERE planId=@0',[id]))[0].n).toBe(0);
  await db.query('UPDATE ai_generation_batches SET generationLeaseUntil=DATEADD(second,-1,SYSUTCDATETIME()) WHERE id=@0',[id]);
  expect(await heartbeatPlanningJob(db,leases[0]!)).toBe(false);
  const replacement=await db.transaction(em=>claimPlanningJob(em,id,'a'.repeat(64)));expect(replacement).not.toBeNull();expect(replacement!.token).not.toBe(leases[0]!.token);
  expect(await heartbeatPlanningJob(db,leases[0]!)).toBe(false);
 });
 async function queued(){
  const id=randomUUID();await db.query("INSERT INTO ai_generation_batches(id,requestId,createdById,projectId,sessionId,summaryJson,status) SELECT @0,NEWID(),createdById,projectId,sessionId,'{}','generating' FROM ai_generation_batches WHERE id=@1",[id,plan]);
  const [row]=await db.query('SELECT projectId,sessionId FROM ai_generation_batches WHERE id=@0',[id]);
  await db.transaction(em=>enqueuePlanningJob(em,id,planningIntent({projectId:row.projectId,sessionId:row.sessionId}),'b'.repeat(64)));return id;
 }
 it('waits for unavailable AI with SQL backoff and zero attempts, then records a single public attempt distinct from its private lease',async()=>{
  const id=await queued(),lease=(await db.transaction(em=>claimPlanningJob(em,id,'b'.repeat(64))))!;
  await db.transaction(em=>waitForPlanningAi(em,lease));
  expect((await db.query('SELECT generationAttempts,generationPhase,generationStartedAt FROM ai_generation_batches WHERE id=@0',[id]))[0]).toEqual({generationAttempts:0,generationPhase:'waiting_ai',generationStartedAt:null});
  expect(await db.transaction(em=>claimPlanningJob(em,id,'b'.repeat(64)))).toBeNull();
  await db.query('UPDATE ai_generation_batches SET generationNextAt=DATEADD(second,-1,SYSUTCDATETIME()) WHERE id=@0',[id]);
  const resumed=(await db.transaction(em=>claimPlanningJob(em,id,'b'.repeat(64))))!,attempt=await db.transaction(em=>startPlanningAttempt(em,resumed));
  expect(attempt).not.toBe(resumed.token);await expect(db.transaction(em=>startPlanningAttempt(em,resumed))).rejects.toThrow('GENERATION_LEASE_LOST');
  await db.transaction(em=>finishPlanningAttempt(em,resumed,'ready',randomUUID()));
  expect((await db.query('SELECT generationAttempts,generationPhase,status,generationStartedAt,generationCompletedAt FROM ai_generation_batches WHERE id=@0',[id]))[0]).toMatchObject({generationAttempts:1,generationPhase:'ready',status:'ready',generationStartedAt:expect.any(Date),generationCompletedAt:expect.any(Date)});
  expect((await db.query('SELECT id,status FROM planning_job_attempts WHERE planId=@0',[id]))).toEqual([{id:attempt.toUpperCase(),status:'ready'}]);
  const audits=await db.query('SELECT detail FROM audit_logs WHERE targetId=@0',[id]);expect(JSON.stringify(audits)).not.toContain(resumed.token);
 });
 it('terminates an expired dispatched attempt without automatic replay and fences its late result',async()=>{
  const id=await queued(),lease=(await db.transaction(em=>claimPlanningJob(em,id,'b'.repeat(64))))!;
  await db.transaction(em=>startPlanningAttempt(em,lease));await db.query('UPDATE ai_generation_batches SET generationLeaseUntil=DATEADD(second,-1,SYSUTCDATETIME()) WHERE id=@0',[id]);
  expect(await db.transaction(em=>claimPlanningJob(em,id,'b'.repeat(64)))).toBeNull();
  expect((await db.query('SELECT status,generationPhase,generationAttempts FROM ai_generation_batches WHERE id=@0',[id]))[0]).toEqual({status:'failed',generationPhase:'review_required',generationAttempts:1});
  expect((await db.query('SELECT status,errorCode FROM planning_job_attempts WHERE planId=@0',[id]))[0]).toEqual({status:'interrupted',errorCode:'GENERATION_INTERRUPTED_REVIEW_REQUIRED'});
  await expect(db.transaction(em=>finishPlanningAttempt(em,lease,'ready',randomUUID()))).rejects.toThrow('GENERATION_LEASE_LOST');
 });
 it('rolls the attempt start and counter back when its atomic audit fails',async()=>{
  const id=await queued(),lease=(await db.transaction(em=>claimPlanningJob(em,id,'b'.repeat(64))))!;
  await db.query("CREATE TRIGGER dbo.planning_attempt_audit_fixture ON audit_logs AFTER INSERT AS BEGIN IF EXISTS(SELECT 1 FROM inserted WHERE action='ai.planning.lifecycle' AND JSON_VALUE(detail,'$.event')='started') THROW 51000,'Synthetic audit failure',1; END");
  try{await expect(db.transaction(em=>startPlanningAttempt(em,lease))).rejects.toThrow('Synthetic audit failure');}finally{await db.query('DROP TRIGGER dbo.planning_attempt_audit_fixture');}
  expect((await db.query('SELECT generationAttempts,generationPhase FROM ai_generation_batches WHERE id=@0',[id]))[0]).toEqual({generationAttempts:0,generationPhase:'claimed'});
  expect((await db.query('SELECT COUNT(*) n FROM planning_job_attempts WHERE planId=@0',[id]))[0].n).toBe(0);
 });
 it('links a persisted AI run before dispatch once, refuses foreign provenance and preserves failed-run correlation',async()=>{
  const id=await queued(),lease=(await db.transaction(em=>claimPlanningJob(em,id,'b'.repeat(64))))!,attemptId=await db.transaction(em=>startPlanningAttempt(em,lease));
  const [job]=await db.query('SELECT projectId FROM ai_generation_batches WHERE id=@0',[id]),aiRun=randomUUID();
  await db.query("INSERT INTO ai_runs(id,feature,provider,model,status,userId,resourceType,resourceId,promptVersion,startedAt) VALUES(@0,'sprint-plan','fixture','fixture','running',@1,'project',@2,'fixture-v1',SYSUTCDATETIME())",[aiRun,lease.actorId,job.projectId]);
  await db.transaction(em=>linkPlanningAiRun(em,lease,aiRun));await db.transaction(em=>linkPlanningAiRun(em,lease,aiRun));
  expect((await db.query('SELECT attemptId,aiRunId FROM planning_job_ai_runs WHERE planId=@0',[id]))).toEqual([{attemptId:attemptId.toUpperCase(),aiRunId:aiRun.toUpperCase()}]);
  expect((await db.query("SELECT COUNT(*) n FROM planning_job_events WHERE planId=@0 AND eventType='ai_run_linked'",[id]))[0].n).toBe(1);
  const foreign=randomUUID();await db.query("INSERT INTO ai_runs(id,feature,provider,model,status,userId,resourceType,resourceId,promptVersion,startedAt) VALUES(@0,'sprint-plan','fixture','fixture','running',@1,'project',@2,'fixture-v1',SYSUTCDATETIME())",[foreign,lease.actorId,randomUUID()]);
  await expect(db.transaction(em=>linkPlanningAiRun(em,lease,foreign))).rejects.toThrow('GENERATION_AI_PROVENANCE_INVALID');
  await db.transaction(em=>finishPlanningAttempt(em,lease,'failed',null,'AI_PROVIDER_TIMEOUT'));
  expect((await db.query('SELECT generationAiRunId,status FROM ai_generation_batches WHERE id=@0',[id]))[0]).toEqual({generationAiRunId:aiRun.toUpperCase(),status:'failed'});
 });
});
