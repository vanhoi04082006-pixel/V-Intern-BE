import { ConflictException, NotFoundException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { DataSource, EntityManager } from 'typeorm';
import { cvMonitorAction } from './cv-monitor.policy';
import { recordCvProcessing } from './cv-processing-journal';
import {lockActiveAdmin} from '../rbac/active-admin';

export const cvCanRetry = `a.verifiedAt IS NOT NULL AND a.status IN('failed','waitlisted') AND r.status<>'closed'
 AND NOT EXISTS(SELECT 1 FROM interview_bookings b WHERE b.applicationId=a.id AND b.status='confirmed')`;
export const cvCanCancel = `a.status IN('unverified','queued','analyzing','needs_information','waitlisted','deferred','failed')
 AND NOT EXISTS(SELECT 1 FROM interview_bookings b WHERE b.applicationId=a.id AND b.status='confirmed')`;

/** CV processing authority only. Never cancels a booking or replays email/hiring effects. */
export async function retryCvProcessing(em: Pick<EntityManager,'query'>, id:string) {
 const changed=await em.query(`UPDATE a SET status='queued',lastCode=NULL,workerAttempts=0,leaseToken=NULL,leaseUntil=NULL,
 processingStartedAt=NULL,processingCompletedAt=NULL,processingStage='queued',updatedAt=SYSUTCDATETIME()
 OUTPUT inserted.id FROM cv_applications a JOIN recruitment_rounds r ON r.id=a.roundId
 WHERE a.id=@0 AND ${cvCanRetry}`, [id]);
 return changed.length>0;
}

export async function cvProcessingCommand(db:DataSource,actor:string,id:string,action:'retry'|'cancel',raw:unknown) {
 const input=cvMonitorAction(raw,action);
 const requestHash=createHash('sha256').update(JSON.stringify([actor.toLowerCase(),id.toLowerCase(),action,input.version.toLowerCase()])).digest('hex');
 return db.transaction(async em=>{
  await lockActiveAdmin(em,actor,'applications.manage');
  // A unique key plus a held range lock claims the intent atomically for the entire domain transaction.
  const [prior]=await em.query('SELECT actorId,applicationId,action,requestHash,resultJson FROM cv_monitor_commands WITH(UPDLOCK,HOLDLOCK) WHERE requestId=@0',[input.requestId]);
  if(prior){
   if(prior.requestHash!==requestHash)throw new ConflictException('Command ID already used for a different intent.');
   return JSON.parse(prior.resultJson) as {id:string;status:string};
  }
  const [current]=await em.query('SELECT CONVERT(varchar(18),CONVERT(binary(8),monitorVersion),1) version FROM cv_applications WITH(UPDLOCK,HOLDLOCK) WHERE id=@0',[id]);
  if(!current)throw new NotFoundException('CV application not found.');
  if(current.version.toLowerCase()!==input.version.toLowerCase())throw new ConflictException('CV state changed; refresh before acting.');
  const changed=action==='retry'?await retryCvProcessing(em,id):(await em.query(`UPDATE a SET status='cancelled',leaseToken=NULL,leaseUntil=NULL,lastCode='CV_ADMIN_CANCELLED',updatedAt=SYSUTCDATETIME()
    OUTPUT inserted.id FROM cv_applications a WHERE a.id=@0 AND ${cvCanCancel}`,[id])).length>0;
  if(!changed)throw new ConflictException('This CV processing state does not allow the requested action. Use the booking workflow for booked CVs.');
  const result={id,status:action==='retry'?'queued':'cancelled'};
  await em.query('INSERT INTO application_events(applicationId,kind,message) VALUES(@0,@1,@2)',[id,action==='retry'?'admin_retry':'cancelled',action==='retry'?'Quản trị viên yêu cầu xử lý lại CV.':'Quản trị viên đã hủy xử lý CV.']);
  await recordCvProcessing(em,id,'admin_'+action,result.status,actor);
  await em.query("INSERT INTO audit_logs(actorId,action,targetType,targetId,detail) VALUES(@0,@1,'cv_application',@2,@3)",[actor,'cv.processing.'+action,id,JSON.stringify({requestId:input.requestId,expectedVersion:input.version,status:result.status})]);
  await em.query('INSERT INTO cv_monitor_commands(requestId,actorId,applicationId,action,requestHash,resultJson) VALUES(@0,@1,@2,@3,@4,@5)',[input.requestId,actor,id,action,requestHash,JSON.stringify(result)]);
  return result;
 });
}
