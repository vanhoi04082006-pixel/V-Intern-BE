import { ConflictException, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { DataSource, EntityManager } from 'typeorm';
import { reviewJobRecovery, reviewWaitSeconds } from './code-review-job.policy';

export interface ReviewJobLease {reviewId:string;token:string;requestedById:string}
interface ReviewJobRow {
 id:string;submissionId:string;headSha:string;status:string;requestedById:string|null;jobPhase:string|null;jobAttempts:number|null;
 availabilityChecks:number|null;taskVersion:number|null;contextHash:string|null;leaseId:string;activeLease:boolean;deadlineExpired:boolean;recordedDispatch:boolean;
 available:boolean;currentTaskVersion:number;taskStatus:string;taskDeletedAt:Date|null;submissionStatus:string;currentHeadSha:string;assigneeId:string|null;internId:string;
}
async function locked(em:EntityManager,id:string):Promise<ReviewJobRow>{
 const [identity]=await em.query("IF @@TRANCOUNT=0 THROW 51000,'Review lifecycle writes must be transactional',1;SELECT s.taskId FROM submission_code_reviews r JOIN task_submissions s ON s.id=r.submissionId WHERE r.id=@0",[id]);
 if(!identity)throw new NotFoundException('Code review job not found.');
 await em.query('SELECT id FROM tasks WITH(UPDLOCK,HOLDLOCK) WHERE id=@0',[identity.taskId]);
 const [row]:ReviewJobRow[]=await em.query(`SELECT r.id,r.submissionId,r.headSha,r.status,r.requestedById,r.jobPhase,r.jobAttempts,r.availabilityChecks,
  r.taskVersion,r.contextHash,r.leaseId,t.version currentTaskVersion,t.status taskStatus,t.deletedAt taskDeletedAt,s.status submissionStatus,s.headSha currentHeadSha,t.assigneeId,s.internId,
  CAST(CASE WHEN r.leaseUntil>SYSUTCDATETIME() THEN 1 ELSE 0 END AS bit) activeLease,
  CAST(CASE WHEN r.deadlineAt IS NULL OR r.deadlineAt<=SYSUTCDATETIME() THEN 1 ELSE 0 END AS bit) deadlineExpired,
  CAST(CASE WHEN EXISTS(SELECT 1 FROM code_review_attempts a WHERE a.reviewId=r.id AND a.leaseToken=r.leaseId) THEN 1 ELSE 0 END AS bit) recordedDispatch,
  CAST(CASE WHEN r.nextAttemptAt IS NULL OR r.nextAttemptAt<=SYSUTCDATETIME() THEN 1 ELSE 0 END AS bit) available
  FROM task_submissions s WITH(UPDLOCK,HOLDLOCK) JOIN tasks t ON t.id=s.taskId
  JOIN submission_code_reviews r WITH(UPDLOCK,HOLDLOCK) ON r.submissionId=s.id WHERE r.id=@0`,[id]);
 if(!row)throw new NotFoundException('Code review job not found.');return row;
}
async function event(em:EntityManager,row:{id:string;requestedById:string|null},type:string,code:string|null=null,attemptId:string|null=null){
 await em.query('INSERT INTO code_review_events(reviewId,eventType,errorCode,actorId,attemptId) VALUES(@0,@1,@2,@3,@4)',[row.id,type,code,row.requestedById,attemptId]);
 await em.query("INSERT INTO audit_logs(actorId,action,targetType,targetId,detail) VALUES(@0,'code_review.lifecycle','submission_code_review',@1,@2)",[row.requestedById,row.id,JSON.stringify({event:type,code,attemptId})]);
}
/** Call inside the authorized submission transaction after its task version/status were persisted. Never retries an existing job. */
export async function enqueueReviewJob(em:EntityManager,submissionId:string,requestedById:string):Promise<string|null>{
 const [identity]=await em.query("IF @@TRANCOUNT=0 THROW 51000,'Review lifecycle writes must be transactional',1;SELECT taskId FROM task_submissions WHERE id=@0",[submissionId]);if(!identity)throw new NotFoundException('Submission not found.');
 await em.query('SELECT id FROM tasks WITH(UPDLOCK,HOLDLOCK) WHERE id=@0',[identity.taskId]);
 const [submission]=await em.query(`SELECT s.id,s.internId,s.headSha,s.repositoryId,s.status,t.version,t.status taskStatus,t.assigneeId,t.deletedAt
  FROM task_submissions s WITH(UPDLOCK,HOLDLOCK) JOIN tasks t ON t.id=s.taskId WHERE s.id=@0`,[submissionId]);
 if(!submission?.headSha||!submission.repositoryId)return null;
 if(submission.status!=='submitted'||submission.taskStatus!=='review'||submission.deletedAt||submission.assigneeId?.toLowerCase()!==submission.internId.toLowerCase())throw new ConflictException('REVIEW_SUBMISSION_CONTEXT_CHANGED');
 const [prior]=await em.query('SELECT TOP(1) id FROM submission_code_reviews WITH(UPDLOCK,HOLDLOCK) WHERE submissionId=@0 AND headSha=@1 ORDER BY createdAt DESC,id DESC',[submissionId,submission.headSha]);
 if(prior)return prior.id.toLowerCase(); // Exact submission/SHA intake dedupe includes terminal rows; retry has a separate explicit authority.
 const id=randomUUID();
 await em.query(`INSERT INTO submission_code_reviews(id,submissionId,headSha,status,leaseId,requestedById,jobPhase,jobAttempts,availabilityChecks,
  taskVersion,deadlineAt,nextAttemptAt,controlVersion,promptVersion)
  VALUES(@0,@1,@2,'queued',NEWID(),@3,'queued',0,0,@4,DATEADD(minute,30,SYSUTCDATETIME()),SYSUTCDATETIME(),1,'code-review-v5')`,[id,submissionId,submission.headSha,requestedById,submission.version]);
 await event(em,{id,requestedById},'queued');return id;
}
export async function claimReviewJob(em:EntityManager,id:string,contextHash:string,allowClaim=true):Promise<ReviewJobLease|null>{
 if(!/^[a-f0-9]{64}$/.test(contextHash))throw new ConflictException('REVIEW_CONTEXT_HASH_INVALID');
 const row=await locked(em,id);
 const intact=row.taskVersion===row.currentTaskVersion&&row.taskStatus==='review'&&!row.taskDeletedAt&&row.submissionStatus==='submitted'&&
  row.headSha===row.currentHeadSha&&row.assigneeId?.toLowerCase()===row.internId.toLowerCase()&&(!row.contextHash||row.contextHash===contextHash);
 const phase=['claimed','collecting'].includes(row.jobPhase??'')&&row.recordedDispatch?'running':row.jobPhase;
 const recovery=reviewJobRecovery({status:row.status,phase,attempts:row.jobAttempts,deadlineExpired:row.deadlineExpired,leaseActive:row.activeLease,contextMatches:intact});
 if(recovery==='leave'||recovery==='legacy_review')return null;
 if(recovery.startsWith('fail_')){
  await snapshotReviewAttempts(em,id);
  const codes:Record<string,string>={fail_interrupted:'REVIEW_INTERRUPTED_REVIEW_REQUIRED',fail_expired:'REVIEW_DEADLINE_EXPIRED',fail_context:'REVIEW_CONTEXT_CHANGED',fail_exhausted:'REVIEW_RETRY_EXHAUSTED'},code=codes[recovery];
  await em.query(`UPDATE submission_code_reviews SET status='failed',jobPhase=@1,errorCode=@2,completedAt=SYSUTCDATETIME(),leaseUntil=NULL,nextAttemptAt=NULL,controlVersion=COALESCE(controlVersion,0)+1 WHERE id=@0`,[id,recovery==='fail_interrupted'?'review_required':'failed',code]);
  await em.query("UPDATE code_review_attempts SET status='interrupted',errorCode=@2,completedAt=SYSUTCDATETIME() WHERE reviewId=@0 AND leaseToken=@1 AND status='running'",[id,row.leaseId,code]);
  await event(em,row,'recovered_terminal',code);return null;
 }
 if(!row.available)return null;
 if(!allowClaim){
  if(recovery==='requeue_undispatched'){
   await em.query("UPDATE submission_code_reviews SET status='queued',jobPhase='queued',leaseUntil=NULL,nextAttemptAt=SYSUTCDATETIME(),controlVersion=COALESCE(controlVersion,0)+1 WHERE id=@0",[id]);
   await event(em,row,'requeued_undispatched');
  }return null;
 }
 if(!row.requestedById)throw new ConflictException('REVIEW_REQUESTER_UNKNOWN');
 const token=randomUUID();
 await em.query(`UPDATE submission_code_reviews SET status='running',jobPhase='claimed',contextHash=COALESCE(contextHash,@2),leaseId=@1,heartbeatAt=SYSUTCDATETIME(),
  leaseUntil=CASE WHEN DATEADD(second,90,SYSUTCDATETIME())>deadlineAt THEN deadlineAt ELSE DATEADD(second,90,SYSUTCDATETIME()) END,
  controlVersion=COALESCE(controlVersion,0)+1 WHERE id=@0`,[id,token,contextHash]);
 await event(em,row,recovery==='requeue_undispatched'?'reclaimed_undispatched':'claimed');return {reviewId:id,token,requestedById:row.requestedById};
}
export async function assertReviewJobLease(em:EntityManager,lease:ReviewJobLease){
 const row=await locked(em,lease.reviewId);
 if(row.status!=='running'||row.leaseId.toLowerCase()!==lease.token.toLowerCase()||!row.activeLease||row.deadlineExpired||row.requestedById?.toLowerCase()!==lease.requestedById.toLowerCase())throw new ConflictException('REVIEW_LEASE_LOST');
 if(row.taskVersion!==row.currentTaskVersion||row.taskStatus!=='review'||row.taskDeletedAt||row.submissionStatus!=='submitted'||
   row.headSha!==row.currentHeadSha||row.assigneeId?.toLowerCase()!==row.internId.toLowerCase())throw new ConflictException('REVIEW_CONTEXT_CHANGED');
 return row;
}
/** A fresh authority/context failure before dispatch is terminal job metadata, never a rejected or graded submission. */
export async function failReviewAdmission(em:EntityManager,id:string,code:string){
 if(!/^[A-Z][A-Z0-9_]{0,63}$/.test(code))throw new ConflictException('REVIEW_ERROR_CODE_INVALID');
 const row=await locked(em,id);
 if(!row.jobPhase||!['queued','waiting_ai','running'].includes(row.status)||row.activeLease||row.recordedDispatch)return false;
 await em.query("UPDATE submission_code_reviews SET status='failed',jobPhase='failed',errorCode=@1,completedAt=SYSUTCDATETIME(),leaseUntil=NULL,nextAttemptAt=NULL,controlVersion=COALESCE(controlVersion,0)+1 WHERE id=@0",[id,code]);
 await event(em,row,'admission_failed',code);return true;
}
export async function heartbeatReviewJob(db:DataSource,lease:ReviewJobLease){
 const [row]=await db.query(`UPDATE submission_code_reviews SET heartbeatAt=SYSUTCDATETIME(),leaseUntil=
  CASE WHEN DATEADD(second,90,SYSUTCDATETIME())>deadlineAt THEN deadlineAt ELSE DATEADD(second,90,SYSUTCDATETIME()) END
  WHERE id=@0 AND leaseId=@1 AND requestedById=@2 AND status='running' AND leaseUntil>SYSUTCDATETIME() AND deadlineAt>SYSUTCDATETIME();SELECT @@ROWCOUNT changed`,[lease.reviewId,lease.token,lease.requestedById]);return row?.changed===1;
}
export async function waitForReviewAi(em:EntityManager,lease:ReviewJobLease){
 const row=await assertReviewJobLease(em,lease);
 if(row.jobPhase!=='claimed'||row.jobAttempts===null)throw new ConflictException('REVIEW_AVAILABILITY_BOUNDARY_CHANGED');
 const delay=reviewWaitSeconds(row.availabilityChecks??0);
 await em.query(`UPDATE submission_code_reviews SET status='waiting_ai',jobPhase='waiting_ai',errorCode='AI_WAITING_FOR_AVAILABILITY',leaseUntil=NULL,
  availabilityChecks=CASE WHEN COALESCE(availabilityChecks,0)<10000 THEN COALESCE(availabilityChecks,0)+1 ELSE 10000 END,
  nextAttemptAt=CASE WHEN DATEADD(second,@1,SYSUTCDATETIME())>deadlineAt THEN deadlineAt ELSE DATEADD(second,@1,SYSUTCDATETIME()) END,
  controlVersion=COALESCE(controlVersion,0)+1 WHERE id=@0`,[lease.reviewId,delay]);await event(em,row,'waiting_ai','AI_WAITING_FOR_AVAILABILITY');
}
export async function beginReviewCollection(em:EntityManager,lease:ReviewJobLease){
 const row=await assertReviewJobLease(em,lease);if(row.jobPhase!=='claimed')throw new ConflictException('REVIEW_PHASE_CHANGED');
 await em.query("UPDATE submission_code_reviews SET jobPhase='collecting',controlVersion=COALESCE(controlVersion,0)+1 WHERE id=@0",[lease.reviewId]);await event(em,row,'collecting');
}
/** Commit the protected-runner/AI dispatch receipt before any external POST. Its unknown outcome must never be automatically replayed. */
export async function startReviewAttempt(em:EntityManager,lease:ReviewJobLease,actorId:string){
 const row=await assertReviewJobLease(em,lease);
 if(!['claimed','collecting'].includes(row.jobPhase??'')||row.jobAttempts===null||row.jobAttempts>=3)throw new ConflictException('REVIEW_ATTEMPT_BOUNDARY_CHANGED');
 const id=randomUUID();await em.query("INSERT INTO code_review_attempts(id,reviewId,attemptNumber,leaseToken,actorId,status) VALUES(@0,@1,@2,@3,@4,'running')",[id,lease.reviewId,row.jobAttempts+1,lease.token,actorId]);
 await em.query("UPDATE submission_code_reviews SET jobPhase='grading',jobAttempts=@1,startedAt=COALESCE(startedAt,SYSUTCDATETIME()),errorCode=NULL,nextAttemptAt=NULL,controlVersion=COALESCE(controlVersion,0)+1 WHERE id=@0",[lease.reviewId,row.jobAttempts+1]);
 await event(em,row,'grading_started',null,id);return id;
}
export async function recordReviewAiRun(em:EntityManager,lease:ReviewJobLease,aiRunId:string){
 const row=await assertReviewJobLease(em,lease);
 const [attempt]=await em.query("SELECT id FROM code_review_attempts WITH(UPDLOCK,HOLDLOCK) WHERE reviewId=@0 AND leaseToken=@1 AND status='running'",[lease.reviewId,lease.token]);
 if(!attempt||!['grading','running'].includes(row.jobPhase??''))throw new ConflictException('REVIEW_ATTEMPT_MISSING');
 const [linked]=await em.query('SELECT aiRunId FROM submission_code_reviews WHERE id=@0 AND aiRunId=@1',[lease.reviewId,aiRunId]);
 if(!linked)throw new ConflictException('REVIEW_AI_PROVENANCE_NOT_LINKED');
 const [prior]=await em.query('SELECT reviewId,attemptId FROM code_review_ai_runs WITH(UPDLOCK,HOLDLOCK) WHERE aiRunId=@0',[aiRunId]);
 if(prior){if(prior.reviewId.toLowerCase()!==lease.reviewId.toLowerCase()||prior.attemptId.toLowerCase()!==attempt.id.toLowerCase())throw new ConflictException('REVIEW_AI_CORRELATION_CONFLICT');return;}
 await em.query('INSERT INTO code_review_ai_runs(aiRunId,reviewId,attemptId) VALUES(@0,@1,@2)',[aiRunId,lease.reviewId,attempt.id]);
 await em.query("UPDATE submission_code_reviews SET jobPhase='running',aiRunId=@1,controlVersion=COALESCE(controlVersion,0)+1 WHERE id=@0",[lease.reviewId,aiRunId]);
 await event(em,row,'ai_run_linked',null,attempt.id);
}
/** Persist alongside the existing final domain mutation and its authority/AI commit fences in the same transaction. */
export async function finishReviewAttempt(em:EntityManager,lease:ReviewJobLease,status:'awaiting_instructor'|'needs_changes'|'inconclusive'|'failed',errorCode:string|null=null){
 const row=await assertReviewJobLease(em,lease);
 if(errorCode!==null&&!/^[A-Z][A-Z0-9_]{0,63}$/.test(errorCode))throw new ConflictException('REVIEW_ERROR_CODE_INVALID');
 if(status!=='failed'&&row.jobPhase!=='running')throw new ConflictException('REVIEW_ATTEMPT_NOT_COMPLETED');
 await snapshotReviewAttempts(em,lease.reviewId);
 const [changed]=await em.query(`UPDATE code_review_attempts SET status=@2,errorCode=@3,completedAt=SYSUTCDATETIME() WHERE reviewId=@0 AND leaseToken=@1 AND status='running';SELECT @@ROWCOUNT changed`,[lease.reviewId,lease.token,status==='failed'?'failed':'completed',errorCode]);
 if(status!=='failed'&&changed?.changed!==1)throw new ConflictException('REVIEW_ATTEMPT_MISSING');
 await em.query(`UPDATE submission_code_reviews SET status=@1,jobPhase=@2,errorCode=@3,completedAt=SYSUTCDATETIME(),leaseUntil=NULL,nextAttemptAt=NULL,
  controlVersion=COALESCE(controlVersion,0)+1 WHERE id=@0`,[lease.reviewId,status,status==='failed'?'failed':'completed',errorCode]);await event(em,row,status,errorCode);
}
/** Lock the review first; this snapshot stays private and is never exposed by metadata endpoints. */
export async function snapshotReviewAttempts(em:EntityManager,id:string){
 await em.query(`UPDATE a SET inputHash=r.inputHash,evidenceJson=r.evidenceJson,resultJson=r.resultJson
  FROM code_review_attempts a JOIN submission_code_reviews r ON r.id=a.reviewId
  WHERE a.reviewId=@0 AND a.leaseToken=r.leaseId AND a.status='running'`,[id]);
}
/** Owner withdrawal and Admin cancellation share the existing task-before-review transaction fence. */
export async function cancelReviewJob(em:EntityManager,id:string,actorId:string,code:string){
 const row=await locked(em,id);if(!['queued','waiting_ai','running'].includes(row.status))return false;
 if(!/^[A-Z][A-Z0-9_]{0,63}$/.test(code))throw new ConflictException('REVIEW_ERROR_CODE_INVALID');
 await snapshotReviewAttempts(em,id);
 await em.query("UPDATE code_review_attempts SET status='cancelled',errorCode=@1,completedAt=SYSUTCDATETIME() WHERE reviewId=@0 AND status='running'",[id,code]);
 await em.query(`UPDATE submission_code_reviews SET status='cancelled',jobPhase='cancelled',leaseId=NEWID(),leaseUntil=NULL,
  nextAttemptAt=NULL,errorCode=@1,completedAt=SYSUTCDATETIME(),controlVersion=COALESCE(controlVersion,0)+1 WHERE id=@0`,[id,code]);
 await event(em,{id,requestedById:actorId},'cancelled',code);return true;
}
