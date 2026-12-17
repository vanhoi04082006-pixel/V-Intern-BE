import { ConflictException,ForbiddenException,Injectable,NotFoundException } from '@nestjs/common';
import { DataSource,EntityManager } from 'typeorm';
import { PermissionsService } from '../rbac/permissions.service';
import { AiGenerationService } from './ai-generation.service';
import { planningCommand,planningCommandHash,planningPage } from './planning-job-operations.policy';
import {lockActiveAdmin} from '../rbac/active-admin';

const columns=`g.id,g.projectId,g.sessionId,g.createdById,g.status,g.createdAt,g.generationPhase phase,g.generationAttempts attempts,
 g.generationControlVersion version,g.generationAvailabilityChecks availabilityChecks,g.generationStartedAt startedAt,g.generationCompletedAt completedAt,
 g.generationDeadlineAt deadlineAt,g.generationNextAt nextAttemptAt,g.generationHeartbeatAt heartbeatAt,g.generationLeaseUntil leaseUntil,
 g.generationAiRunId aiRunId,
 CASE WHEN ISJSON(g.errorJson)=1 THEN JSON_VALUE(g.errorJson,'$.code') ELSE NULL END rawErrorCode,
 CASE WHEN g.generationIntentHash IS NOT NULL THEN CAST(1 AS bit) ELSE CAST(0 AS bit) END originalIntentKnown`;
function safeCode(value:unknown){return typeof value==='string'&&/^[A-Z][A-Z0-9_]{0,63}$/.test(value)?value:null;}
@Injectable()
export class PlanningJobOperations{
 constructor(private readonly db:DataSource,private readonly permissions:PermissionsService,private readonly generation:AiGenerationService){}
 private async admin(actor:string,write=false,em?:EntityManager){const access=await this.permissions.accessSnapshot(actor,em);if(!access.roles.has('admin')||!access.permissions.has(write?'settings.update':'settings.read'))throw new ForbiddenException('Planning operations requires current Admin permission.');}
 private async job(em:EntityManager,id:string,lock=false){
  const [identity]=await em.query('SELECT sessionId,projectId FROM ai_generation_batches WHERE id=@0',[id]);if(!identity)throw new NotFoundException('Planning job not found.');
  if(lock){await em.query('SELECT id FROM internship_sessions WITH(UPDLOCK,HOLDLOCK) WHERE id=@0',[identity.sessionId]);await em.query('SELECT id FROM projects WITH(UPDLOCK,HOLDLOCK) WHERE id=@0',[identity.projectId]);}
  const [row]=await em.query(`SELECT ${columns} FROM ai_generation_batches g ${lock?'WITH(UPDLOCK,HOLDLOCK)':''} WHERE g.id=@0`,[id]);
  if(!row)throw new NotFoundException('Planning job not found.');return row;
 }
 async detail(actor:string,id:string,raw:unknown){
  await this.admin(actor);const f=planningPage(raw),row=await this.job(this.db.manager,id);
  const agents="SELECT id FROM agent_runs WHERE TRY_CONVERT(uniqueidentifier,JSON_VALUE(inputJson,'$.businessJobId'))=@0";
  const runs=`SELECT aiRunId FROM planning_job_ai_runs WHERE planId=@0 UNION SELECT id FROM ai_runs WHERE resourceType='agent_run' AND TRY_CONVERT(uniqueidentifier,resourceId) IN(${agents})`;
  const definitions={
   events:{from:'planning_job_events',where:'planId=@0',columns:'id,attemptId,eventType,errorCode,actorId,relatedPlanId,createdAt',order:'createdAt DESC,id DESC'},
   attempts:{from:'planning_job_attempts',where:'planId=@0',columns:'id,attemptNumber,actorId,status,startedAt,completedAt,aiRunId,errorCode',order:'attemptNumber DESC,id DESC'},
   agents:{from:'agent_runs',where:`id IN(${agents})`,columns:'id,agentId,status,attempts,errorCode,createdAt,updatedAt,deadlineAt,executionId',order:'createdAt DESC,id DESC'},
   aiRuns:{from:'ai_runs',where:`id IN(${runs})`,columns:'id,feature,provider,model,status,errorCode,startedAt,completedAt,executionId',order:'createdAt DESC,id DESC'},
   inferenceReceipts:{from:'ai_local_jobs',where:`aiRunId IN(${runs})`,columns:'id,aiRunId,requestId,feature,agentId,model,status,errorCode,createdAt,startedAt,completedAt',order:'createdAt DESC,id DESC'},
  };
  const totals:Record<string,number>={};for(const [stream,d]of Object.entries(definitions)){const [count]=await this.db.query(`SELECT COUNT_BIG(*) total FROM ${d.from} WHERE ${d.where}`,[id]);totals[stream]=Number(count.total);}
  const selected=definitions[f.stream],items=await this.db.query(`SELECT ${selected.columns} FROM ${selected.from} WHERE ${selected.where} ORDER BY ${selected.order} OFFSET @1 ROWS FETCH NEXT @2 ROWS ONLY`,[id,(f.page-1)*f.pageSize,f.pageSize]);
  const {rawErrorCode,...publicRow}=row;
  return {job:{...publicRow,errorCode:safeCode(rawErrorCode),canCancel:row.status==='generating',canRetry:row.status==='failed'&&Boolean(row.originalIntentKnown)&&row.attempts!==null&&row.attempts<3},history:{items,total:totals[f.stream],totals,...f},scope:'Observed metadata only. Legacy intent, timing and counts remain unknown. Retry generates another draft after fresh context/authority checks; it never publishes tasks or confirms a grade.'};
 }
 async command(actor:string,id:string,raw:unknown){
  await this.admin(actor,true);const intent=planningCommand(raw),hash=planningCommandHash(actor,id,intent);
  return this.db.transaction(async em=>{
   await lockActiveAdmin(em,actor,'settings.update');
   const [prior]=await em.query('SELECT requestHash,resultJson FROM planning_job_commands WITH(UPDLOCK,HOLDLOCK) WHERE requestId=@0',[intent.requestId]);
   if(prior){if(prior.requestHash!==hash)throw new ConflictException('Planning command ID belongs to another actor or intent.');return JSON.parse(prior.resultJson);}
   await this.admin(actor,true,em);const row=await this.job(em,id,true);
   if(row.version!==intent.version)throw new ConflictException('Planning state changed; refresh before acting.');
   if(intent.action==='cancel'){
    if(row.status!=='generating')throw new ConflictException('Only an active planning draft job can be cancelled.');
    await em.query(`UPDATE ai_generation_batches SET status='cancelled',generationPhase='cancelled',generationCompletedAt=SYSUTCDATETIME(),
     generationControlVersion=COALESCE(generationControlVersion,0)+1,generationLeaseId=NULL,generationLeaseUntil=NULL,generationNextAt=NULL,
     errorJson='{"code":"GENERATION_ADMIN_CANCELLED","message":"Cancelled by an authorized operator."}' WHERE id=@0`,[id]);
    await em.query("UPDATE planning_job_attempts SET status='cancelled',errorCode='GENERATION_ADMIN_CANCELLED',completedAt=SYSUTCDATETIME() WHERE planId=@0 AND status='running'",[id]);
   }else{
    if(row.status!=='failed'||!row.originalIntentKnown||row.attempts===null||row.attempts>=3)throw new ConflictException('Planning retry requires known intent and remaining attempts.');
    const [published]=await em.query("SELECT id FROM ai_generation_batches WHERE sessionId=@0 AND status='confirmed' AND draftJson IS NOT NULL",[row.sessionId]);
    if(published)throw new ConflictException('A reviewed plan is already published for this session.');
    const contextHash=await this.generation.planningRetryContext(id,em);
    await em.query(`UPDATE ai_generation_batches SET status='generating',generationPhase='queued',generationContextHash=@1,generationDeadlineAt=DATEADD(minute,30,SYSUTCDATETIME()),
     generationNextAt=SYSUTCDATETIME(),generationCompletedAt=NULL,generationLeaseId=NULL,generationLeaseUntil=NULL,generationAvailabilityChecks=0,
     generationControlVersion=COALESCE(generationControlVersion,0)+1,errorJson=NULL,draftJson=NULL WHERE id=@0`,[id,contextHash]);
   }
   const result={planId:id,status:intent.action==='cancel'?'cancelled':'generating',phase:intent.action==='cancel'?'cancelled':'queued',version:(row.version??0)+1,automaticPublishPerformed:false};
   await em.query('INSERT INTO planning_job_events(planId,eventType,actorId,errorCode) VALUES(@0,@1,@2,@3)',[id,'admin_'+intent.action,actor,intent.action==='cancel'?'GENERATION_ADMIN_CANCELLED':null]);
   await em.query("INSERT INTO audit_logs(actorId,action,targetType,targetId,detail) VALUES(@0,'ai.planning.command','ai_generation_batch',@1,@2)",[actor,id,JSON.stringify({requestId:intent.requestId,action:intent.action,reason:intent.reason,expectedVersion:intent.version,acknowledgeNewInference:intent.action==='retry'})]);
   await em.query('INSERT INTO planning_job_commands(requestId,actorId,planId,action,requestHash,resultJson) VALUES(@0,@1,@2,@3,@4,@5)',[intent.requestId,actor,id,intent.action,hash,JSON.stringify(result)]);
   return result;
  });
 }
}
