import { ConflictException,ForbiddenException,Injectable,NotFoundException } from '@nestjs/common';
import { DataSource,EntityManager } from 'typeorm';
import { PermissionsService } from '../rbac/permissions.service';
import { CodeReviewService } from './code-review.service';
import { cancelReviewJob,snapshotReviewAttempts } from './code-review-job-state';
import {reviewCommand,reviewCommandHash,reviewDetailPage} from './code-review-operations.policy';
import {lockActiveAdmin} from '../rbac/active-admin';

const columns=`r.id,r.submissionId,s.taskId,r.headSha,r.status,r.requestedById,r.jobPhase phase,r.jobAttempts attempts,
 r.controlVersion version,r.availabilityChecks,r.createdAt,r.startedAt,r.completedAt,r.deadlineAt,r.nextAttemptAt,r.heartbeatAt,r.leaseUntil,
 r.errorCode,r.aiRunId,a.provider,a.model,r.rubricVersion,r.promptVersion`;
@Injectable()
export class CodeReviewOperations{
 constructor(private readonly db:DataSource,private readonly permissions:PermissionsService,private readonly review:CodeReviewService){}
 private async admin(actor:string,write=false,em?:EntityManager){
  if(em)await lockActiveAdmin(em,actor,write?'settings.update':'settings.read');
  else{const [account]=await this.db.query('SELECT status FROM users WHERE id=@0',[actor]);if(account?.status!=='active')throw new ForbiddenException('Active Admin account required for code review operations.');}
  const p=await this.permissions.accessSnapshot(actor,em);if(!p.roles.has('admin')||!p.permissions.has(write?'settings.update':'settings.read'))throw new ForbiddenException('Current Admin permission required for code review operations.');
 }
 private async job(em:EntityManager,id:string,lock=false){
  const [identity]=await em.query('SELECT s.taskId FROM submission_code_reviews r JOIN task_submissions s ON s.id=r.submissionId WHERE r.id=@0',[id]);
  if(!identity)throw new NotFoundException('Code review job not found.');
  if(lock)await em.query('SELECT id FROM tasks WITH(UPDLOCK,HOLDLOCK) WHERE id=@0',[identity.taskId]);
  const [row]=await em.query(`SELECT ${columns} FROM submission_code_reviews r ${lock?'WITH(UPDLOCK,HOLDLOCK)':''}
   JOIN task_submissions s ON s.id=r.submissionId LEFT JOIN ai_runs a ON a.id=r.aiRunId WHERE r.id=@0`,[id]);
  if(!row)throw new NotFoundException('Code review job not found.');return row;
 }
 async detail(actor:string,id:string,raw:unknown){
  await this.admin(actor);const page=reviewDetailPage(raw),row=await this.job(this.db.manager,id);
  const agents="SELECT id FROM agent_runs WHERE TRY_CONVERT(uniqueidentifier,JSON_VALUE(inputJson,'$.businessJobId'))=@0";
  const runs=`SELECT aiRunId FROM code_review_ai_runs WHERE reviewId=@0 UNION SELECT aiRunId FROM submission_code_reviews WHERE id=@0 AND aiRunId IS NOT NULL
   UNION SELECT id FROM ai_runs WHERE resourceType='agent_run' AND TRY_CONVERT(uniqueidentifier,resourceId) IN(${agents})`;
  const streams={
   events:{table:'code_review_events',where:'reviewId=@0',fields:'id,attemptId,actorId,eventType,errorCode,createdAt',order:'createdAt DESC,id DESC'},
   attempts:{table:'code_review_attempts',where:'reviewId=@0',fields:'id,attemptNumber,actorId,status,startedAt,completedAt,errorCode',order:'attemptNumber DESC,id DESC'},
   agents:{table:'agent_runs',where:`id IN(${agents})`,fields:'id,agentId,status,attempts,errorCode,createdAt,updatedAt,deadlineAt,executionId',order:'createdAt DESC,id DESC'},
   aiRuns:{table:'ai_runs',where:`id IN(${runs})`,fields:'id,feature,provider,model,status,errorCode,startedAt,completedAt,executionId',order:'startedAt DESC,id DESC'},
   inferenceReceipts:{table:'ai_local_jobs',where:`aiRunId IN(${runs})`,fields:'id,aiRunId,requestId,feature,agentId,model,status,errorCode,createdAt,startedAt,completedAt',order:'createdAt DESC,id DESC'},
  };
  const totals:Record<string,number>={};for(const [key,d]of Object.entries(streams)){
   const [n]=await this.db.query(`SELECT COUNT_BIG(*) total FROM ${d.table} WHERE ${d.where}`,[id]);const total=Number(n?.total);
   if(!Number.isSafeInteger(total)||total<0)throw Error('CODE_REVIEW_TOTAL_UNAVAILABLE');totals[key]=total;
  }
  const d=streams[page.stream],items=await this.db.query(`SELECT ${d.fields} FROM ${d.table} WHERE ${d.where} ORDER BY ${d.order} OFFSET @1 ROWS FETCH NEXT @2 ROWS ONLY`,[id,(page.page-1)*page.pageSize,page.pageSize]);
  return {job:{...row,canCancel:['queued','waiting_ai','running'].includes(row.status),canRetry:['failed','inconclusive'].includes(row.status)&&Boolean(row.phase&&row.requestedById)&&row.attempts!==null&&row.attempts<3},history:{items,total:totals[page.stream],totals,...page},
   scope:'Persisted SQL metadata. Legacy timing and attempt counts remain unknown. Explicit retry starts another protected execution after fresh domain checks; no official grade is confirmed.'};
 }
 async command(actor:string,id:string,raw:unknown){
  await this.admin(actor,true);const command=reviewCommand(raw),hash=reviewCommandHash(actor,id,command);
  return this.db.transaction(async em=>{
   const [lock]=await em.query(`DECLARE @result int;EXEC @result=sys.sp_getapplock @Resource=@0,@LockMode='Exclusive',@LockOwner='Transaction',@LockTimeout=1000;SELECT @result result`,['code-review-command:'+command.requestId]);
   if(!lock||lock.result<0)throw new ConflictException('Code review command is busy; retry the same command ID.');
   await this.admin(actor,true,em);
   const [prior]=await em.query('SELECT requestHash,resultJson FROM code_review_commands WHERE requestId=@0',[command.requestId]);
   if(prior){if(prior.requestHash!==hash)throw new ConflictException('Command ID belongs to a different actor or intent.');return JSON.parse(prior.resultJson);}
   const row=await this.job(em,id,true);
   if(row.version!==command.version)throw new ConflictException('Code review changed; refresh before acting.');
   if(command.action==='cancel'){
    if(!await cancelReviewJob(em,id,actor,'REVIEW_ADMIN_CANCELLED'))throw new ConflictException('Only active code review jobs can be cancelled.');
   }else{
    if(!['failed','inconclusive'].includes(row.status)||!row.phase||!row.requestedById||row.attempts===null||row.attempts>=3)throw new ConflictException('Retry requires known intent, a terminal technical result and remaining attempts.');
    const fresh=await this.review.prepareDurableReview(row.submissionId,row.requestedById,em);
    await snapshotReviewAttempts(em,id);
    await em.query(`UPDATE submission_code_reviews SET status='queued',jobPhase='queued',taskVersion=@1,contextHash=@2,
     deadlineAt=DATEADD(minute,30,SYSUTCDATETIME()),nextAttemptAt=SYSUTCDATETIME(),completedAt=NULL,heartbeatAt=NULL,leaseUntil=NULL,leaseId=NEWID(),
     availabilityChecks=0,errorCode=NULL,resultJson=NULL,evidenceJson=NULL,inputHash=NULL,aiRunId=NULL,controlVersion=COALESCE(controlVersion,0)+1 WHERE id=@0`,[id,fresh.task.version,fresh.contextHash]);
    await em.query("INSERT INTO code_review_events(reviewId,actorId,eventType) VALUES(@0,@1,'admin_retry')",[id,actor]);
   }
   const result={reviewId:id,status:command.action==='cancel'?'cancelled':'queued',version:(row.version??0)+1,officialGradeChanged:false};
   await em.query("INSERT INTO audit_logs(actorId,action,targetType,targetId,detail) VALUES(@0,'code_review.command','submission_code_review',@1,@2)",[actor,id,JSON.stringify({requestId:command.requestId,action:command.action,reason:command.reason,expectedVersion:command.version,acknowledgeNewExecution:command.action==='retry'})]);
   await em.query('INSERT INTO code_review_commands(requestId,reviewId,actorId,action,requestHash,resultJson) VALUES(@0,@1,@2,@3,@4,@5)',[command.requestId,id,actor,command.action,hash,JSON.stringify(result)]);
   return result;
  });
 }
}
