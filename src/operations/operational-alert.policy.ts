import { BadRequestException } from '@nestjs/common';
import { operationsAlerts } from '../common/operations-alerts';
type Check=ReturnType<typeof operationsAlerts>['checks'][number];
const record=(value:unknown):Record<string,unknown>=>{if(!value||typeof value!=='object'||Array.isArray(value))throw new BadRequestException('Invalid operational alert contract.');return value as Record<string,unknown>;};
function fail():never {throw new BadRequestException('Invalid operational alert contract.');}
export const ALERT_CODES=['HOST_RAM_LOW','PROJECT_DISK_LOW','SQL_POOL_WAITERS','HTTP_SERVER_FAILURES','LOCAL_AI_UNAVAILABLE'] as const;
export const ALERT_STATES=['firing','clear','unknown','not_applicable'] as const;
export function alertSource(value:unknown):string {return typeof value==='string'&&/^[a-z0-9][a-z0-9._:-]{0,63}$/.test(value)?value:fail();}
export function alertObservation(raw:unknown,now=new Date()):{policyVersion:'local-operations-v1';scope:'api_process_snapshot';observedAt:Date;checks:Check[]}{
 const input=record(raw),time=typeof input.observedAt==='string'?Date.parse(input.observedAt):NaN;
 if(input.policyVersion!=='local-operations-v1'||input.scope!=='api_process_snapshot'||!Number.isFinite(time)||time<now.getTime()-300000||time>now.getTime()+5000||!Array.isArray(input.checks)||input.checks.length!==5)fail();
 const expected=operationsAlerts({},new Date(time).toISOString()).checks,seen=new Set<string>();
 const checks=input.checks.map((rawCheck):Check=>{
  const check=record(rawCheck),rule=expected.find(row=>row.code===check.code);if(!rule||seen.has(rule.code)||!ALERT_STATES.includes(check.state as Check['state'])||check.unit!==rule.unit||check.window!==rule.window||check.severity!==rule.severity||check.threshold!==rule.threshold)fail();seen.add(rule.code);
  const state=check.state as Check['state'],value=check.observedValue;
  if(state==='unknown'||state==='not_applicable'){if(value!==null||state==='not_applicable'&&rule.code!=='LOCAL_AI_UNAVAILABLE')fail();}
  else{
   if(typeof value!=='number'||!Number.isFinite(value)||value<0||rule.unit!=='fraction'&&!Number.isSafeInteger(value)||rule.unit==='fraction'&&value>1)fail();
   const firing=rule.code==='HOST_RAM_LOW'||rule.code==='PROJECT_DISK_LOW'?value<rule.threshold!:rule.code==='SQL_POOL_WAITERS'?value>0:rule.code==='HTTP_SERVER_FAILURES'?value>=.05:value===0;
   if(rule.code==='LOCAL_AI_UNAVAILABLE'&&value!==0&&value!==1||(state==='firing')!==firing)fail();
  }
  return {code:rule.code,state,severity:rule.severity,observedValue:value as number|null,threshold:rule.threshold,unit:rule.unit,window:rule.window};
 }).sort((a,b)=>a.code.localeCompare(b.code));
 return {policyVersion:'local-operations-v1' as const,scope:'api_process_snapshot' as const,observedAt:new Date(time),checks};
}
const boundedInteger=(value:unknown,fallback:number,max:number)=>{if(value===undefined)return fallback;const n=typeof value==='string'&&/^\d{1,7}$/.test(value)?Number(value):value;return typeof n==='number'&&Number.isSafeInteger(n)&&n>=1&&n<=max?n:fail();};
export function alertFilters(raw:unknown){
 const value=record(raw);if(Object.keys(value).some(key=>!['page','pageSize','state','code','sourceId','search','acknowledged'].includes(key)))fail();
 const page=boundedInteger(value.page,1,1000000),pageSize=boundedInteger(value.pageSize,25,100),state=value.state??'',code=value.code??'',sourceId=value.sourceId??'',search=typeof value.search==='string'?value.search.trim():value.search??'',acknowledged=value.acknowledged??'';
 if(state!==''&&!ALERT_STATES.includes(state as Check['state'])||code!==''&&!ALERT_CODES.includes(code as typeof ALERT_CODES[number])||typeof search!=='string'||search.length>160||!['','true','false'].includes(String(acknowledged))||acknowledged!==''&&typeof acknowledged!=='string')fail();
 if(sourceId!=='')alertSource(sourceId);return {page,pageSize,offset:(page-1)*pageSize,state,code,sourceId,search,acknowledged};
}
function uuid(value:unknown){return typeof value==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(value)?value.toLowerCase():fail();}
export function alertAcknowledgement(raw:unknown){const input=record(raw);if(Object.keys(input).some(key=>!['requestId','eventId','reason'].includes(key))||!['investigating','maintenance','false_alarm'].includes(String(input.reason)))fail();return {requestId:uuid(input.requestId),eventId:uuid(input.eventId),reason:input.reason as 'investigating'|'maintenance'|'false_alarm'};}
