import { DataSource } from 'typeorm';
import { NotFoundException } from '@nestjs/common';
import { cvMonitorFilters } from './cv-monitor.policy';
import { cvCanCancel,cvCanRetry } from './cv-processing-commands';
import { cvReviewSignals } from './cv-review-signals';
import { cvCanPrioritize } from './cv-processing-priority';

const where=`(@0 IS NULL OR a.fullName COLLATE Vietnamese_100_CI_AI LIKE @0 ESCAPE '!' OR a.email LIKE @0 ESCAPE '!' OR CONVERT(varchar(36),a.id)=@6)
 AND (@1 IS NULL OR CASE WHEN a.status='queued' AND a.lastCode='WAITING_FOR_AI' THEN 'waiting_for_ai'
 WHEN a.status='analyzing' AND a.leaseToken IS NULL AND a.lastCode IS NOT NULL THEN 'retry_wait' ELSE a.status END=@1)
 AND (@2 IS NULL OR a.roundId=TRY_CONVERT(uniqueidentifier,@2)) AND (@3 IS NULL OR a.createdAt>=CONVERT(datetime2,@3)) AND (@4 IS NULL OR a.createdAt<=CONVERT(datetime2,@4))`;
const selection=`a.id,a.roundId,r.name roundName,a.fullName,a.email,a.status,a.lastCode errorCode,a.revision,a.workerAttempts,a.processingAttempt,
 a.createdAt submittedAt,a.processingStartedAt,a.processingCompletedAt,a.processingStage,a.leaseUntil,a.processingPriority,
 (SELECT COUNT(*) FROM cv_processing_history h WHERE h.applicationId=a.id AND h.kind IN('retry_scheduled','admin_retry','staff_retry')) retryCount,
 CONVERT(varchar(18),CONVERT(binary(8),a.monitorVersion),1) version,a.matchedRole,
 CASE WHEN a.status='queued' AND a.lastCode='WAITING_FOR_AI' THEN 'waiting_for_ai'
 WHEN a.status='analyzing' AND a.leaseToken IS NULL AND a.lastCode IS NOT NULL THEN 'retry_wait' ELSE a.status END processingState,
 CASE WHEN a.processingStartedAt IS NOT NULL THEN DATEDIFF_BIG(millisecond,a.processingStartedAt,COALESCE(a.processingCompletedAt,SYSUTCDATETIME())) ELSE NULL END processingDurationMs`;
const totals=`COUNT_BIG(*) total,
 COALESCE(SUM(CASE WHEN status='queued' AND COALESCE(lastCode,'')<>'WAITING_FOR_AI' THEN CONVERT(bigint,1) ELSE 0 END),0) queued,
 COALESCE(SUM(CASE WHEN status='analyzing' THEN CONVERT(bigint,1) ELSE 0 END),0) processing,
 COALESCE(SUM(CASE WHEN status IN('booked','cv_rejected') THEN CONVERT(bigint,1) ELSE 0 END),0) completed,
 COALESCE(SUM(CASE WHEN status='failed' THEN CONVERT(bigint,1) ELSE 0 END),0) failed,
 COALESCE(SUM(CASE WHEN status='queued' AND lastCode='WAITING_FOR_AI' THEN CONVERT(bigint,1) ELSE 0 END),0) waitingForAi,
 COALESCE(SUM(CASE WHEN status='cancelled' THEN CONVERT(bigint,1) ELSE 0 END),0) cancelled,
 COALESCE(SUM(CASE WHEN status NOT IN('queued','analyzing','booked','cv_rejected','failed','cancelled') THEN CONVERT(bigint,1) ELSE 0 END),0) other`;
const latestAi=`OUTER APPLY(SELECT TOP(1) feature,model,provider,status FROM ai_runs ai
 WHERE ai.resourceType='cv_application' AND ai.resourceId=CONVERT(varchar(36),a.id)
 OR ai.resourceType='agent_run' AND EXISTS(SELECT 1 FROM agent_runs ar WHERE ar.id=TRY_CONVERT(uniqueidentifier,ai.resourceId)
 AND ar.businessResourceType='cv_application' AND ar.businessResourceId=a.id)
 ORDER BY ai.createdAt DESC,ai.id DESC) lastAi
 OUTER APPLY(SELECT TOP(1) agentId FROM agent_runs ar WHERE ar.businessResourceType='cv_application'
 AND ar.businessResourceId=a.id ORDER BY ar.createdAt DESC,ar.id DESC) lastAgent`;
const aiColumns='lastAi.feature aiFeature,lastAi.model aiModel,lastAi.provider aiProvider,lastAi.status aiStatus,lastAgent.agentId aiAgent';

export async function listCvProcessing(db:DataSource,raw:unknown){
 const q=cvMonitorFilters(raw),params=[q.like,q.status,q.roundId,q.from,q.to,(q.page-1)*q.pageSize,q.search,q.pageSize];
 const items=await db.query(`SELECT ${selection},${aiColumns}
 FROM cv_applications a JOIN recruitment_rounds r ON r.id=a.roundId
 ${latestAi}
 WHERE ${where} ORDER BY a.createdAt DESC,a.id DESC OFFSET @5 ROWS FETCH NEXT @7 ROWS ONLY`,params);
 const [count]=await db.query(`SELECT COUNT_BIG(*) total FROM cv_applications a WHERE ${where}`,params);
 const [summary]=await db.query(`SELECT ${totals} FROM cv_applications`);
 return {items,total:Number(count.total),page:q.page,pageSize:q.pageSize,summary:Object.fromEntries(Object.entries(summary).map(([key,value])=>[key,Number(value)])),checkedAt:new Date().toISOString(),summaryScope:'All CV applications, independent of current list filters. Completed is a finished CV outcome, not a hiring pass. Other includes unverified/needs_information/waitlisted/deferred.'};
}

/** Metadata only; no segments, capability links, verification hashes, prompts or AI output. */
export async function cvProcessingRecord(db:Pick<DataSource,'query'>,id:string){
 const [row]=await db.query(`SELECT ${selection},${aiColumns},a.verifiedAt,a.fileFormat,a.userId,
 assessment.score assessmentScore,assessment.rubricVersion assessmentVersion,
 TRY_CONVERT(float,JSON_VALUE(CASE WHEN ISJSON(assessment.rubric)=1 THEN assessment.rubric END,'$.threshold')) assessmentThreshold,
 currentRubric.version currentRubricVersion,
 TRY_CONVERT(float,JSON_VALUE(CASE WHEN ISJSON(a.factsJson)=1 THEN a.factsJson END,'$.confidence')) factsConfidence,
 TRY_CONVERT(float,JSON_VALUE(CASE WHEN ISJSON(a.matchJson)=1 THEN a.matchJson END,'$.confidence')) matchConfidence,
 CASE WHEN ${cvCanRetry} THEN CAST(1 AS bit) ELSE CAST(0 AS bit) END canRetry,
 CASE WHEN ${cvCanCancel} THEN CAST(1 AS bit) ELSE CAST(0 AS bit) END canCancel,
 CASE WHEN ${cvCanPrioritize} THEN CAST(1 AS bit) ELSE CAST(0 AS bit) END canAdjustPriority
 FROM cv_applications a JOIN recruitment_rounds r ON r.id=a.roundId ${latestAi}
 OUTER APPLY(SELECT TOP(1) s.score,s.rubricVersion,policy.rubric FROM cv_screening_reports s
 JOIN cv_screening_rubrics policy ON policy.version=s.rubricVersion WHERE s.applicationId=a.id AND s.revision=a.revision ORDER BY s.rubricVersion DESC) assessment
 OUTER APPLY(SELECT TOP(1) version FROM cv_screening_rubrics WHERE roundId=a.roundId ORDER BY version DESC) currentRubric
 WHERE a.id=@0`,[id]);
 if(!row)throw new NotFoundException('CV application not found.');
 return {...row,reviewSignals:cvReviewSignals(row)};
}

export async function cvProcessingLinks(db:DataSource,id:string,page:number){
 const offset=(page-1)*25;
 const agentScope="businessResourceType='cv_application' AND businessResourceId=@0";
 const aiScope=`(resourceType='cv_application' AND resourceId=CONVERT(varchar(36),CAST(@0 AS uniqueidentifier)) OR resourceType='agent_run' AND TRY_CONVERT(uniqueidentifier,resourceId) IN(SELECT id FROM agent_runs WHERE ${agentScope}))`;
 const receiptsScope=`(resourceType='cv_application' AND TRY_CONVERT(uniqueidentifier,resourceId)=@0 OR aiRunId IN(SELECT id FROM ai_runs WHERE ${aiScope}) OR resourceType='agent_run' AND TRY_CONVERT(uniqueidentifier,resourceId) IN(SELECT id FROM agent_runs WHERE ${agentScope}))`;
 const definitions={
  timeline:{table:'cv_processing_history',columns:'CONVERT(varchar(20),sequence) sequence,revision,processingAttempt,workerAttempts,status,stage,errorCode,kind,actorId,occurredAt,processingPriority',scope:'applicationId=@0',order:'cv_processing_history.sequence DESC'},
  domainEvents:{table:'application_events',columns:'id,kind,message,createdAt',scope:'applicationId=@0',order:'createdAt DESC,id DESC'},
  agents:{table:'agent_runs',columns:'id,requestId,agentId,status,attempts,errorCode,executionId,createdAt,updatedAt,deadlineAt',scope:agentScope,order:'createdAt DESC,id DESC'},
  aiRuns:{table:'ai_runs',columns:'id,feature,model,provider,status,resourceType,resourceId,executionId,errorCode,startedAt,completedAt,createdAt',scope:aiScope,order:'createdAt DESC,id DESC'},
  inferenceReceipts:{table:'ai_local_jobs',columns:'id,aiRunId,requestId,agentId,feature,model,status,errorCode,capacityHeld,createdAt,startedAt,completedAt',scope:receiptsScope,order:'createdAt DESC,id DESC'},
 };
 const result:Record<string,{items:Record<string,unknown>[];total:number;page:number;pageSize:number}>={};
 // Sequential to avoid multiplying pool demand for a single detail screen.
 for(const [key,d] of Object.entries(definitions)){
  const items=await db.query(`SELECT ${d.columns} FROM ${d.table} WHERE ${d.scope} ORDER BY ${d.order} OFFSET @1 ROWS FETCH NEXT 25 ROWS ONLY`,[id,offset]);
  const [count]=await db.query(`SELECT COUNT_BIG(*) total FROM ${d.table} WHERE ${d.scope}`,[id]);
  result[key]={items,total:Number(count.total),page,pageSize:25};
 }
 return result;
}
