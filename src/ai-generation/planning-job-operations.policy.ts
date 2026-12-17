import { BadRequestException } from '@nestjs/common';
import { createHash } from 'node:crypto';
const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
export type PlanningCommand={requestId:string;action:'cancel'|'retry';version:number|null;reason:string;acknowledgeNewInference?:true};
export function planningCommand(raw:unknown):PlanningCommand{
 const invalid=():never=>{throw new BadRequestException('PLANNING_COMMAND_INVALID');};
 if(!raw||typeof raw!=='object'||Array.isArray(raw))invalid();const r=raw as Record<string,unknown>;
 if(Object.keys(r).some(key=>!['requestId','action','version','reason','acknowledgeNewInference'].includes(key))||typeof r.requestId!=='string'||!uuid.test(r.requestId)||
  !['cancel','retry'].includes(String(r.action))||r.version!==null&&(!Number.isSafeInteger(r.version)||Number(r.version)<0||Number(r.version)>2147483647)||
  typeof r.reason!=='string'||r.reason.trim().length<10||r.reason.trim().length>1000||/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(r.reason)||
  r.action==='retry'&&(r.acknowledgeNewInference!==true||r.version===null)||r.action==='cancel'&&r.acknowledgeNewInference!==undefined)invalid();
 return {requestId:(r.requestId as string).toLowerCase(),action:r.action as PlanningCommand['action'],version:r.version as number|null,reason:(r.reason as string).trim(),...(r.action==='retry'?{acknowledgeNewInference:true as const}:{})};
}
export function planningCommandHash(actor:string,plan:string,intent:PlanningCommand){return createHash('sha256').update(JSON.stringify([actor.toLowerCase(),plan.toLowerCase(),intent])).digest('hex');}
export const PLANNING_STREAMS=['events','attempts','agents','aiRuns','inferenceReceipts'] as const;
export function planningPage(raw:unknown){
 if(!raw||typeof raw!=='object'||Array.isArray(raw))throw new BadRequestException('PLANNING_PAGE_INVALID');const r=raw as Record<string,unknown>;
 const stream=r.stream??'events',page=r.page??'1',pageSize=r.pageSize??'25';
 if(Object.keys(r).some(key=>!['stream','page','pageSize'].includes(key))||typeof stream!=='string'||!(PLANNING_STREAMS as readonly string[]).includes(stream)||
  typeof page!=='string'||! /^[1-9]\d{0,6}$/.test(page)||typeof pageSize!=='string'||!['10','25','50','100'].includes(pageSize))throw new BadRequestException('PLANNING_PAGE_INVALID');
 return {stream:stream as typeof PLANNING_STREAMS[number],page:Number(page),pageSize:Number(pageSize)};
}
