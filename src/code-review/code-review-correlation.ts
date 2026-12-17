import { ConflictException } from '@nestjs/common';
import type { EntityManager } from 'typeorm';

interface ReviewIdentity {
  reviewId:string;leaseId:string;submissionId:string;internId:string;actorId:string;taskId:string;taskVersion:number;headSha:string;
}
/** Call inside a transaction. Lock task before submission/review, matching existing finalization writers. */
export async function linkCodeReviewAiRun(db:Pick<EntityManager,'query'>,identity:ReviewIdentity,runId:string){
  const [result]=await db.query(`DECLARE @valid bit=0,@changed int=0;
    SELECT @valid=1 FROM tasks t WITH(UPDLOCK,HOLDLOCK) WHERE t.id=@6 AND t.version=@7 AND t.status='review' AND t.deletedAt IS NULL AND t.assigneeId=@4;
    IF @valid=1 BEGIN
    UPDATE r SET aiRunId=a.id FROM submission_code_reviews r
    JOIN task_submissions s ON s.id=r.submissionId JOIN ai_runs a ON a.id=@2
    WHERE r.id=@0 AND r.leaseId=@1 AND r.status='running' AND r.submissionId=@3 AND r.headSha=@8
      AND s.internId=@4 AND s.headSha=@8 AND s.status='submitted'
      AND s.taskId=@6
      AND a.status='running' AND (
        (a.resourceType='task_submission' AND TRY_CONVERT(uniqueidentifier,a.resourceId)=s.id AND a.userId=@4 AND a.feature='code_review') OR
        (a.resourceType='agent_run' AND a.userId=@5 AND EXISTS(SELECT 1 FROM agent_runs ar
          WHERE ar.id=TRY_CONVERT(uniqueidentifier,a.resourceId) AND ar.actorId=@5 AND ar.agentId='code-reviewer'
            AND TRY_CONVERT(uniqueidentifier,JSON_VALUE(ar.inputJson,'$.resourceId'))=s.id
            AND TRY_CONVERT(uniqueidentifier,JSON_VALUE(ar.inputJson,'$.businessJobId'))=r.id)))
    ;SET @changed=@@ROWCOUNT;END;SELECT @changed changed`,[identity.reviewId,identity.leaseId,runId,identity.submissionId,identity.internId,identity.actorId,identity.taskId,identity.taskVersion,identity.headSha]);
  if(result?.changed!==1)throw new ConflictException('CODE_REVIEW_AI_PROVENANCE_OR_CONTEXT_CHANGED');
}
