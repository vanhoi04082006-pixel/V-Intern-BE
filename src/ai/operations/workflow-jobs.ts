import { BadRequestException } from '@nestjs/common';
import { DataSource } from 'typeorm';
/** SQL metadata over domain authorities; never replays/cancels a domain mutation. */
const sources={
 cv:`SELECT CONVERT(nvarchar(36),id) id,CONVERT(nvarchar(128),id) entityId,CONVERT(nvarchar(36),userId) relatedUserId,status,createdAt,updatedAt,lastCode errorCode FROM cv_applications`,
 interview_meeting:`SELECT CONVERT(nvarchar(36),s.id) id,CONVERT(nvarchar(128),m.id) entityId,CONVERT(nvarchar(36),s.userId) relatedUserId,
  CASE WHEN s.status='in_progress' THEN CASE WHEN s.expiresAt<=SYSUTCDATETIME() THEN 'expired' ELSE m.status END ELSE s.status END status,
  m.createdAt,m.updatedAt,CAST(NULL AS nvarchar(64)) errorCode FROM interview_meetings m JOIN interview_sessions s ON s.id=m.sessionId`,
 interview_evaluation:`SELECT CONVERT(nvarchar(36),s.id) id,CONVERT(nvarchar(128),s.id) entityId,CONVERT(nvarchar(36),s.userId) relatedUserId,
  s.status,s.createdAt,s.updatedAt,a.errorCode FROM interview_sessions s
  OUTER APPLY(SELECT TOP(1) errorCode FROM interview_evaluation_attempts WHERE sessionId=s.id ORDER BY attemptNumber DESC) a
  WHERE s.status IN('submitted','evaluating','evaluation_failed','completed') OR EXISTS(SELECT 1 FROM interview_evaluation_attempts WHERE sessionId=s.id)`,
 agent:`SELECT CONVERT(nvarchar(36),id) id,CONVERT(nvarchar(128),JSON_VALUE(inputJson,'$.resourceId')) entityId,CONVERT(nvarchar(36),actorId) relatedUserId,status,createdAt,updatedAt,errorCode FROM agent_runs`,
 review:`SELECT CONVERT(nvarchar(36),r.id) id,CONVERT(nvarchar(128),r.submissionId) entityId,CONVERT(nvarchar(36),s.internId) relatedUserId,r.status,r.createdAt,r.completedAt updatedAt,r.errorCode FROM submission_code_reviews r JOIN task_submissions s ON s.id=r.submissionId`,
 mail:`SELECT CONVERT(nvarchar(36),id) id,CAST(NULL AS nvarchar(128)) entityId,CONVERT(nvarchar(36),ownerId) relatedUserId,status,createdAt,updatedAt,lastCode errorCode FROM mail_outbox`,
 repository_access:`SELECT CONVERT(nvarchar(36),id) id,CONVERT(nvarchar(128),replacementId) entityId,CONVERT(nvarchar(36),userId) relatedUserId,status,createdAt,updatedAt,errorCode FROM repository_access_jobs`,
 repository_creation:`SELECT CONVERT(nvarchar(36),r.sessionId) id,CONVERT(nvarchar(128),r.sessionId) entityId,CONVERT(nvarchar(36),r.ownerUserId) relatedUserId,
  r.creationState status,(SELECT MIN(a.dispatchedAt) FROM repository_creation_attempts a WHERE a.sessionId=r.sessionId) createdAt,r.updatedAt,r.errorCode FROM session_repositories r`,
 generation:`SELECT CONVERT(nvarchar(36),g.id) id,CONVERT(nvarchar(128),g.sessionId) entityId,CONVERT(nvarchar(36),g.createdById) relatedUserId,
  g.status,g.createdAt,h.lastEventAt updatedAt,
  CASE WHEN LEN(e.code) BETWEEN 1 AND 64 AND e.code COLLATE Latin1_General_100_BIN2 NOT LIKE '%[^A-Z0-9_]%' THEN CONVERT(nvarchar(64),e.code) ELSE NULL END errorCode
  FROM ai_generation_batches g OUTER APPLY(SELECT CASE WHEN ISJSON(errorJson)=1 THEN JSON_VALUE(errorJson,'$.code') ELSE NULL END code) e
  OUTER APPLY(SELECT MAX(createdAt) lastEventAt FROM planning_job_events WHERE planId=g.id) h`,
 notification:`SELECT CONVERT(nvarchar(36),id) id,CAST(NULL AS nvarchar(128)) entityId,CONVERT(nvarchar(36),userId) relatedUserId,CASE WHEN readAt IS NULL THEN 'unread' ELSE 'read' END status,createdAt,readAt updatedAt,CAST(NULL AS nvarchar(64)) errorCode FROM notifications`,
 telemetry:`SELECT CONVERT(nvarchar(36),id) id,CONVERT(nvarchar(128),runId) entityId,CAST(NULL AS nvarchar(36)) relatedUserId,exportStatus status,createdAt,createdAt updatedAt,exportErrorCode errorCode FROM agent_events WHERE exportStatus IS NOT NULL`,
};
const where='(@0 IS NULL OR id=@0 OR entityId=@0 OR relatedUserId=@0) AND (@1 IS NULL OR status=@1)';
export async function workflowJobs(db:DataSource,raw:unknown){
 if(!raw||typeof raw!=='object'||Array.isArray(raw))throw new BadRequestException('Invalid workflow filters.');
 const query=raw as Record<string,unknown>;
 if(Object.keys(query).some(k=>!['source','id','status','page','pageSize'].includes(k))||Object.values(query).some(v=>v!==undefined&&typeof v!=='string'))throw new BadRequestException('Invalid workflow filters.');
 const {source,id,status}=query as {source?:string;id?:string;status?:string},page=String(query.page??'1'),pageSize=String(query.pageSize??'25');
 if(source&&!Object.hasOwn(sources,source)||id&&!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id)||status&&!/^[a-zA-Z_]{1,40}$/.test(status)||! /^[1-9]\d{0,6}$/.test(page)||!['10','25','50','100'].includes(pageSize))throw new BadRequestException('Invalid workflow job filter.');
 const selected=Object.entries(sources).filter(([name])=>!source||source===name),availability:Array<{source:string;status:string;total:number|null}>=[];
 // Sequential counts and one paged UNION keep pool demand bounded.
 for(const [name,sql]of selected){
  try{const [count]=await db.query(`SELECT COUNT_BIG(*) total FROM (${sql}) jobs WHERE ${where}`,[id??null,status??null]);availability.push({source:name,status:'available',total:Number(count.total)});}
  catch{availability.push({source:name,status:'unavailable',total:null});}
 }
 const available=selected.filter(([name])=>availability.find(a=>a.source===name)?.status==='available');
 const sql=available.map(([name,sql])=>`SELECT '${name}' source,jobs.* FROM (${sql}) jobs WHERE ${where}`).join(' UNION ALL ');
 const items=sql?await db.query(`SELECT source,id,entityId,relatedUserId,status,createdAt,updatedAt,errorCode FROM (${sql}) page ORDER BY createdAt DESC,source,id DESC OFFSET @2 ROWS FETCH NEXT @3 ROWS ONLY`,[id??null,status??null,(Number(page)-1)*Number(pageSize),Number(pageSize)]):[];
 return {checkedAt:new Date().toISOString(),scope:'Complete paged durable metadata. Generation shows the stored draft/publish state; completion timing is unknown unless recorded. Notification read/unread is reading state, not socket delivery acknowledgment. Repository creation time is the first observed dispatch or unknown for legacy records.',items,
  sources:availability,total:availability.some(a=>a.total===null)?null:availability.reduce((n,a)=>n+(a.total??0),0),
  knownTotal:availability.reduce((n,a)=>n+(a.total??0),0),page:Number(page),pageSize:Number(pageSize)};
}
