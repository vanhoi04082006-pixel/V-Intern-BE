import { ConflictException } from '@nestjs/common';
import { createHash,randomUUID } from 'node:crypto';
import { DataSource,EntityManager } from 'typeorm';
import { planningIntent,planningRecovery,planningWaitSeconds } from './planning-job.policy';

export interface PlanningLease{planId:string;token:string;actorId:string}
interface PlanningRow{
 id:string;projectId:string;sessionId:string;createdById:string;status:string;generationPhase:string|null;
 generationIntentHash:string|null;generationContextHash:string|null;generationAttempts:number|null;generationLeaseId:string|null;
 generationAvailabilityChecks:number|null;
 expired:boolean;activeLease:boolean;recordedDispatch:boolean;available:boolean;
}
async function locked(em:EntityManager,id:string):Promise<PlanningRow>{
 const [identity]=await em.query('SELECT sessionId,projectId FROM ai_generation_batches WHERE id=@0',[id]);
 if(!identity)throw new ConflictException('GENERATION_JOB_NOT_FOUND');
 // Same session -> project -> job order as generation/publish. No network work in this transaction.
 await em.query('SELECT id FROM internship_sessions WITH(UPDLOCK,HOLDLOCK) WHERE id=@0',[identity.sessionId]);
 await em.query('SELECT id FROM projects WITH(UPDLOCK,HOLDLOCK) WHERE id=@0',[identity.projectId]);
 const [row]:PlanningRow[]=await em.query(`SELECT g.*,
  CAST(CASE WHEN COALESCE(generationDeadlineAt,DATEADD(minute,30,g.createdAt))<=SYSUTCDATETIME() THEN 1 ELSE 0 END AS bit) expired,
  CAST(CASE WHEN generationLeaseUntil>SYSUTCDATETIME() THEN 1 ELSE 0 END AS bit) activeLease,
  CAST(CASE WHEN generationNextAt IS NULL OR generationNextAt<=SYSUTCDATETIME() THEN 1 ELSE 0 END AS bit) available,
  CAST(CASE WHEN EXISTS(SELECT 1 FROM planning_job_attempts a WHERE a.planId=g.id AND a.leaseToken=g.generationLeaseId) THEN 1 ELSE 0 END AS bit) recordedDispatch
  FROM ai_generation_batches g WITH(UPDLOCK,HOLDLOCK) WHERE g.id=@0`,[id]);
 if(!row||row.sessionId!==identity.sessionId||row.projectId!==identity.projectId)throw new ConflictException('GENERATION_CONTEXT_CHANGED');
 return row;
}
async function event(em:EntityManager,row:PlanningRow,type:string,code:string|null=null,attemptId:string|null=null){
 await em.query('INSERT INTO planning_job_events(planId,eventType,errorCode,actorId,attemptId) VALUES(@0,@1,@2,@3,@4)',[row.id,type,code,row.createdById,attemptId]);
 await em.query("INSERT INTO audit_logs(actorId,action,targetType,targetId,detail) VALUES(@0,'ai.planning.lifecycle','ai_generation_batch',@1,@2)",[row.createdById,row.id,JSON.stringify({event:type,code,attemptId})]);
}
/** Call only inside the existing authorized new-plan reservation transaction. */
export async function enqueuePlanningJob(em:EntityManager,id:string,intent:ReturnType<typeof planningIntent>,contextHash:string){
 if(!/^[a-f0-9]{64}$/.test(contextHash)||intent.json.length>2000||createHash('sha256').update(intent.json).digest('hex')!==intent.hash)throw new ConflictException('GENERATION_INTENT_INVALID');
 const row=await locked(em,id),request=JSON.parse(intent.json) as {projectId:string;sessionId:string};
 if(request.projectId!==row.projectId.toLowerCase()||request.sessionId!==row.sessionId.toLowerCase())throw new ConflictException('GENERATION_CONTEXT_CHANGED');
 if(row.generationIntentHash){if(row.generationIntentHash!==intent.hash||row.generationContextHash!==contextHash)throw new ConflictException('GENERATION_INTENT_CONFLICT');return;}
 if(row.status!=='generating'||row.generationPhase!==null)throw new ConflictException('GENERATION_JOB_NOT_QUEUED');
 await em.query(`UPDATE ai_generation_batches SET generationIntentJson=@1,generationIntentHash=@2,generationContextHash=@3,generationPhase='queued',
  generationAttempts=0,generationAvailabilityChecks=0,generationControlVersion=1,generationDeadlineAt=DATEADD(minute,30,SYSUTCDATETIME()),generationNextAt=SYSUTCDATETIME() WHERE id=@0`,[id,intent.json,intent.hash,contextHash]);
 await event(em,row,'queued');
}
/** The caller must revalidate existing domain authority and compute fresh context before claiming. */
export async function claimPlanningJob(em:EntityManager,id:string,contextHash:string,allowClaim=true):Promise<PlanningLease|null>{
 const row=await locked(em,id);
 const phase=row.generationPhase==='claimed'&&row.recordedDispatch?'running':row.generationPhase;
 const recovery=planningRecovery({phase,status:row.status,deadlineExpired:row.expired,leaseActive:row.activeLease,contextMatches:row.generationPhase===null||row.generationContextHash===contextHash,attempts:row.generationAttempts});
 if(recovery==='leave'||recovery==='legacy_review')return null;
 if(recovery==='claim'&&!row.available)return null;
 if(recovery.startsWith('fail_')){
  const codes:Record<string,string>={fail_interrupted:'GENERATION_INTERRUPTED_REVIEW_REQUIRED',fail_expired:'GENERATION_DEADLINE_EXPIRED',fail_context:'GENERATION_CONTEXT_CHANGED',fail_exhausted:'GENERATION_RETRY_EXHAUSTED'},code=codes[recovery];
  await em.query(`UPDATE ai_generation_batches SET status='failed',generationPhase=@1,generationCompletedAt=SYSUTCDATETIME(),generationNextAt=NULL,
   generationLeaseId=NULL,generationLeaseUntil=NULL,generationControlVersion=COALESCE(generationControlVersion,0)+1,errorJson=@2 WHERE id=@0`,[id,recovery==='fail_interrupted'?'review_required':'failed',JSON.stringify({code,message:'Planning stopped; review current domain context before another explicit request.'})]);
  await em.query("UPDATE planning_job_attempts SET status='interrupted',completedAt=SYSUTCDATETIME(),errorCode=@2 WHERE planId=@0 AND leaseToken=@1 AND status='running'",[id,row.generationLeaseId,code]);
  await event(em,row,'recovered_terminal',code);return null;
 }
 if(!allowClaim){
  if(recovery==='requeue_undispatched'){
   await em.query("UPDATE ai_generation_batches SET generationPhase='queued',generationLeaseId=NULL,generationLeaseUntil=NULL,generationNextAt=SYSUTCDATETIME(),generationControlVersion=COALESCE(generationControlVersion,0)+1 WHERE id=@0",[id]);
   await event(em,row,'requeued_undispatched');
  }
  return null;
 }
 const token=randomUUID();
 await em.query(`UPDATE ai_generation_batches SET generationPhase='claimed',generationLeaseId=@1,generationHeartbeatAt=SYSUTCDATETIME(),generationControlVersion=COALESCE(generationControlVersion,0)+1,
  generationLeaseUntil=CASE WHEN DATEADD(second,90,SYSUTCDATETIME())>generationDeadlineAt THEN generationDeadlineAt ELSE DATEADD(second,90,SYSUTCDATETIME()) END WHERE id=@0`,[id,token]);
 await event(em,row,recovery==='requeue_undispatched'?'reclaimed_undispatched':'claimed');
 return {planId:id,token,actorId:row.createdById.toLowerCase()};
}
export async function heartbeatPlanningJob(db:DataSource,lease:PlanningLease){
 const [row]=await db.query(`UPDATE ai_generation_batches SET generationHeartbeatAt=SYSUTCDATETIME(),
  generationLeaseUntil=CASE WHEN DATEADD(second,90,SYSUTCDATETIME())>generationDeadlineAt THEN generationDeadlineAt ELSE DATEADD(second,90,SYSUTCDATETIME()) END
  WHERE id=@0 AND generationLeaseId=@1 AND createdById=@2 AND status='generating' AND generationPhase IN('claimed','running')
   AND generationLeaseUntil>SYSUTCDATETIME() AND generationDeadlineAt>SYSUTCDATETIME();SELECT @@ROWCOUNT changed`,[lease.planId,lease.token,lease.actorId]);
 return row?.changed===1;
}
export async function assertPlanningLease(em:EntityManager,lease:PlanningLease,phase:'claimed'|'running'){
 const row=await locked(em,lease.planId);
 if(row.status!=='generating'||row.generationPhase!==phase||row.createdById.toLowerCase()!==lease.actorId.toLowerCase()||
  row.generationLeaseId?.toLowerCase()!==lease.token.toLowerCase()||!row.activeLease||row.expired)throw new ConflictException('GENERATION_LEASE_LOST');
 return row;
}
export async function waitForPlanningAi(em:EntityManager,lease:PlanningLease){
 const row=await assertPlanningLease(em,lease,'claimed'),checks=row.generationAvailabilityChecks??0,delay=planningWaitSeconds(checks);
 await em.query(`UPDATE ai_generation_batches SET generationPhase='waiting_ai',generationAvailabilityChecks=CASE WHEN COALESCE(generationAvailabilityChecks,0)<10000 THEN COALESCE(generationAvailabilityChecks,0)+1 ELSE 10000 END,generationControlVersion=COALESCE(generationControlVersion,0)+1,
  generationNextAt=CASE WHEN DATEADD(second,@1,SYSUTCDATETIME())>generationDeadlineAt THEN generationDeadlineAt ELSE DATEADD(second,@1,SYSUTCDATETIME()) END,
  generationLeaseId=NULL,generationLeaseUntil=NULL,errorJson=@2 WHERE id=@0`,[lease.planId,delay,JSON.stringify({code:'AI_WAITING_FOR_AVAILABILITY',message:'The plan remains queued until the configured AI is available.'})]);
 await event(em,row,'waiting_ai','AI_WAITING_FOR_AVAILABILITY');
}
/** Record dispatch intent before calling AiService. A crash from this point requires explicit review. */
export async function startPlanningAttempt(em:EntityManager,lease:PlanningLease):Promise<string>{
 const row=await assertPlanningLease(em,lease,'claimed');
 if(row.generationAttempts===null||row.generationAttempts>=3)throw new ConflictException('GENERATION_RETRY_EXHAUSTED');
 const id=randomUUID(),number=row.generationAttempts+1;
 await em.query("INSERT INTO planning_job_attempts(id,planId,attemptNumber,leaseToken,actorId,status) VALUES(@0,@1,@2,@3,@4,'running')",[id,lease.planId,number,lease.token,lease.actorId]);
 await em.query("UPDATE ai_generation_batches SET generationPhase='running',generationAttempts=@1,generationStartedAt=COALESCE(generationStartedAt,SYSUTCDATETIME()),generationNextAt=NULL,errorJson=NULL,generationControlVersion=COALESCE(generationControlVersion,0)+1 WHERE id=@0",[lease.planId,number]);
 await event(em,row,'started',null,id);return id;
}
/** Use in the same transaction as current domain/context validation and draft persistence. Never publishes. */
export async function finishPlanningAttempt(em:EntityManager,lease:PlanningLease,status:'ready'|'failed',aiRunId:string|null,errorCode:string|null=null){
 const row=await assertPlanningLease(em,lease,'running');
 if(errorCode!==null&&!/^[A-Z][A-Z0-9_]{0,63}$/.test(errorCode))throw new ConflictException('GENERATION_ERROR_CODE_INVALID');
 const [attempt]=await em.query("SELECT id FROM planning_job_attempts WITH(UPDLOCK,HOLDLOCK) WHERE planId=@0 AND leaseToken=@1 AND status='running'",[lease.planId,lease.token]);
 if(!attempt)throw new ConflictException('GENERATION_ATTEMPT_MISSING');
 await em.query(`UPDATE ai_generation_batches SET status=@1,generationPhase=@1,generationAiRunId=COALESCE(@2,generationAiRunId),generationCompletedAt=SYSUTCDATETIME(),generationControlVersion=COALESCE(generationControlVersion,0)+1,
  generationLeaseId=NULL,generationLeaseUntil=NULL,generationNextAt=NULL WHERE id=@0`,[lease.planId,status,aiRunId]);
 await em.query('UPDATE planning_job_attempts SET status=@1,aiRunId=COALESCE(@2,aiRunId),errorCode=@3,completedAt=SYSUTCDATETIME() WHERE id=@0',[attempt.id,status,aiRunId,errorCode]);
 await event(em,row,status,errorCode,attempt.id);
}
export async function linkPlanningAiRun(em:EntityManager,lease:PlanningLease,aiRunId:string){
 const row=await assertPlanningLease(em,lease,'running');
 const [attempt]=await em.query("SELECT id FROM planning_job_attempts WITH(UPDLOCK,HOLDLOCK) WHERE planId=@0 AND leaseToken=@1 AND status='running'",[lease.planId,lease.token]);
 if(!attempt)throw new ConflictException('GENERATION_ATTEMPT_MISSING');
 const [run]=await em.query(`SELECT a.id FROM ai_runs a WHERE a.id=@0 AND a.status='running' AND a.userId=@1
  AND ((a.resourceType='project' AND TRY_CONVERT(uniqueidentifier,a.resourceId)=@2) OR (a.resourceType='agent_run' AND EXISTS(
   SELECT 1 FROM agent_runs ar WHERE ar.id=TRY_CONVERT(uniqueidentifier,a.resourceId) AND ar.actorId=@1
    AND TRY_CONVERT(uniqueidentifier,JSON_VALUE(ar.inputJson,'$.businessJobId'))=@3
    AND TRY_CONVERT(uniqueidentifier,JSON_VALUE(ar.inputJson,'$.businessAttemptId'))=@4)))`,[aiRunId,lease.actorId,row.projectId,lease.planId,attempt.id]);
 if(!run)throw new ConflictException('GENERATION_AI_PROVENANCE_INVALID');
 const [prior]=await em.query('SELECT planId,attemptId FROM planning_job_ai_runs WITH(UPDLOCK,HOLDLOCK) WHERE aiRunId=@0',[aiRunId]);
 if(prior){if(prior.planId.toLowerCase()!==lease.planId.toLowerCase()||prior.attemptId!==attempt.id)throw new ConflictException('GENERATION_AI_PROVENANCE_INVALID');return;}
 await em.query('INSERT INTO planning_job_ai_runs(aiRunId,planId,attemptId) VALUES(@0,@1,@2)',[aiRunId,lease.planId,attempt.id]);
 await em.query('UPDATE ai_generation_batches SET generationAiRunId=@1 WHERE id=@0;UPDATE planning_job_attempts SET aiRunId=@1 WHERE id=@2',[lease.planId,aiRunId,attempt.id]);
 await event(em,row,'ai_run_linked',null,attempt.id);
}
