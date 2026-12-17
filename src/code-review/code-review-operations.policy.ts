import { BadRequestException } from '@nestjs/common';
import { createHash } from 'node:crypto';
export type ReviewCommand={requestId:string;action:'retry'|'cancel';version:number|null;reason:string;acknowledgeNewExecution?:true};
export function reviewCommand(raw:unknown):ReviewCommand{
 const bad=():never=>{throw new BadRequestException('CODE_REVIEW_COMMAND_INVALID');};
 if(!raw||typeof raw!=='object'||Array.isArray(raw))bad();const r=raw as Record<string,unknown>;
 if(Object.keys(r).some(k=>!['requestId','action','version','reason','acknowledgeNewExecution'].includes(k))||
  typeof r.requestId!=='string'||!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(r.requestId)||!['retry','cancel'].includes(String(r.action))||
  r.version!==null&&(!Number.isSafeInteger(r.version)||Number(r.version)<0||Number(r.version)>=2147483647)||
  typeof r.reason!=='string'||r.reason.trim().length<10||r.reason.trim().length>1000||/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(r.reason)||
  r.action==='retry'&&(r.acknowledgeNewExecution!==true||r.version===null)||r.action==='cancel'&&r.acknowledgeNewExecution!==undefined)bad();
 return {requestId:String(r.requestId).toLowerCase(),action:r.action as ReviewCommand['action'],version:r.version as number|null,reason:String(r.reason).trim(),...(r.action==='retry'?{acknowledgeNewExecution:true as const}:{})};
}
export function reviewCommandHash(actor:string,id:string,command:ReviewCommand){return createHash('sha256').update(JSON.stringify([actor.toLowerCase(),id.toLowerCase(),command])).digest('hex');}
export const REVIEW_STREAMS=['events','attempts','agents','aiRuns','inferenceReceipts'] as const;
export function reviewDetailPage(raw:unknown){
 if(!raw||typeof raw!=='object'||Array.isArray(raw))throw new BadRequestException('CODE_REVIEW_PAGE_INVALID');const r=raw as Record<string,unknown>;
 const stream=r.stream??'events',page=r.page??'1',pageSize=r.pageSize??'25';
 if(Object.keys(r).some(k=>!['stream','page','pageSize'].includes(k))||typeof stream!=='string'||!(REVIEW_STREAMS as readonly string[]).includes(stream)||
  typeof page!=='string'||! /^[1-9]\d{0,6}$/.test(page)||typeof pageSize!=='string'||!['10','25','50','100'].includes(pageSize))throw new BadRequestException('CODE_REVIEW_PAGE_INVALID');
 return {stream:stream as typeof REVIEW_STREAMS[number],page:Number(page),pageSize:Number(pageSize)};
}
