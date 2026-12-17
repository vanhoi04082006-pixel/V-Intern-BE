import { BadRequestException } from '@nestjs/common';
import { createHash } from 'node:crypto';

const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
function invalid():never{throw new BadRequestException('GENERATION_INTENT_INVALID');}
/** Only generation request parameters; no prompts, personal data or provider output. */
export function planningIntent(raw:unknown){
 if(!raw||typeof raw!=='object'||Array.isArray(raw))invalid();
 const value=raw as Record<string,unknown>;
 if(Object.keys(value).some(key=>!['projectId','sessionId','sprintCount','suggestedSprintCount','startDate','requestId','regenerate'].includes(key)))invalid();
 if(typeof value.projectId!=='string'||!uuid.test(value.projectId)||typeof value.sessionId!=='string'||!uuid.test(value.sessionId))invalid();
 if(value.requestId!==undefined&&(typeof value.requestId!=='string'||!uuid.test(value.requestId)))invalid();
 for(const key of ['sprintCount','suggestedSprintCount'])if(value[key]!==undefined&&(!Number.isSafeInteger(value[key])||Number(value[key])<1||Number(value[key])>8))invalid();
 if(value.regenerate!==undefined&&typeof value.regenerate!=='boolean')invalid();
 let startDate:string|null=null;
 if(value.startDate!==undefined){
  if(typeof value.startDate!=='string'||!/^\d{4}-\d{2}-\d{2}(?:T.*)?$/.test(value.startDate))invalid();
  const [year,month,day]=value.startDate.slice(0,10).split('-').map(Number),calendar=new Date(Date.UTC(year,month-1,day)),parsed=Date.parse(value.startDate);
  if(calendar.getUTCFullYear()!==year||calendar.getUTCMonth()!==month-1||calendar.getUTCDate()!==day||!Number.isFinite(parsed))invalid();
  startDate=new Date(parsed).toISOString();
 }
 const request={version:1,projectId:value.projectId.toLowerCase(),sessionId:value.sessionId.toLowerCase(),sprintCount:value.sprintCount??null,suggestedSprintCount:value.suggestedSprintCount??null,startDate,regenerate:value.regenerate??false};
 const json=JSON.stringify(request);return {json,hash:createHash('sha256').update(json).digest('hex')};
}
export function planningWaitSeconds(checks:number){
 if(!Number.isSafeInteger(checks)||checks<0)throw Error('Invalid planning availability count');
 return Math.min(300,5*2**Math.min(checks,6));
}
export type PlanningRecovery='leave'|'claim'|'requeue_undispatched'|'fail_interrupted'|'fail_expired'|'fail_exhausted'|'fail_context'|'legacy_review';
/** The existing sprint-plan policy requires explicit domain action after dispatch. */
export function planningRecovery(value:{phase:string|null;status:string;deadlineExpired:boolean;leaseActive:boolean;contextMatches:boolean;attempts:number|null}):PlanningRecovery{
 if(value.status!=='generating')return 'leave';
 if(value.deadlineExpired)return 'fail_expired';
 if(value.leaseActive)return 'leave';
 if(!value.contextMatches)return 'fail_context';
 if(value.phase==='running')return 'fail_interrupted';
 if(value.attempts===null||!Number.isSafeInteger(value.attempts)||value.attempts<0||!value.phase)return 'legacy_review';
 if(value.attempts>=3)return 'fail_exhausted';
 if(value.phase==='claimed')return 'requeue_undispatched';
 if(value.phase==='queued'||value.phase==='waiting_ai')return 'claim';
 return 'legacy_review';
}
