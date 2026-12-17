import { BadRequestException,NotFoundException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { repositoryAccessFilters } from './repository-access-report.policy';

export async function repositoryAccessDetail(db:DataSource,id:string,raw:unknown,scope:{sessionId:string|null;userId:string|null;admin?:boolean}){
 if(!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id)||!raw||typeof raw!=='object'||Array.isArray(raw)||Object.keys(raw).some(key=>!['page','pageSize'].includes(key)))throw new BadRequestException('Invalid repository job detail request.');
 if(!scope.sessionId&&!scope.userId&&scope.admin!==true)throw Error('Explicit domain authority scope required');
 const q=repositoryAccessFilters(raw);
 // Select public metadata explicitly: lease tokens, credentials and effect payloads never leave SQL.
 const [job]=await db.query(`SELECT id,sessionId,userId,replacementId,status,errorCode,attempts,createdAt,updatedAt,nextAttemptAt
  FROM repository_access_jobs WHERE id=@0 AND (@1 IS NULL OR sessionId=@1) AND (@2 IS NULL OR userId=@2)`,[id,scope.sessionId,scope.userId]);
 if(!job)throw new NotFoundException('Repository access job not found in this scope.');
 const [count]=await db.query('SELECT COUNT_BIG(*) total FROM repository_access_attempts WHERE jobId=@0',[id]);
 const items:Array<Record<string,unknown>>=await db.query(`SELECT id,attempt,status,startedAt,completedAt,observedAt,legacyObservation,errorCode,outcomeKind,nextAttemptAt,
  CASE WHEN startedAt IS NOT NULL THEN DATEDIFF_BIG(millisecond,startedAt,COALESCE(completedAt,SYSUTCDATETIME())) ELSE NULL END executionDurationMs
  FROM repository_access_attempts WHERE jobId=@0 ORDER BY observedAt DESC,id DESC OFFSET @1 ROWS FETCH NEXT @2 ROWS ONLY`,[id,(q.page-1)*q.pageSize,q.pageSize]);
 return {job,businessJob:{source:'repository_access_jobs',id:job.id},parentReplacementId:job.replacementId,
  attempts:{items:items.map(item=>{const duration=item.executionDurationMs===null?null:Number(item.executionDurationMs);return {...item,executionDurationMs:duration!==null&&Number.isSafeInteger(duration)&&duration>=0?duration:null};}),total:Number(count.total),page:q.page,pageSize:q.pageSize},
  historyScope:'Actual domain claims/outcomes since instrumentation. Legacy observations have unknown start time; policy retry counters may reset without deleting receipts.',
  inferenceScope:'Repository reconciliation performs no direct AI inference; parent replacement is a separate domain authority.'};
}
