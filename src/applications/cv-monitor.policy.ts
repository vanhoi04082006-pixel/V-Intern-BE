import { BadRequestException } from '@nestjs/common';

export const CV_MONITOR_STATUSES=['unverified','queued','analyzing','needs_information','waitlisted','booked','cancelled','deferred','failed','cv_rejected','waiting_for_ai','retry_wait'] as const;
export const cvUuid=(value:unknown):value is string=>typeof value==='string'&&/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value);
export function cvMonitorFilters(raw:unknown){
 if(!raw||typeof raw!=='object'||Array.isArray(raw))throw new BadRequestException('Invalid CV monitor filters.');
 const q=raw as Record<string,unknown>;
 if(Object.keys(q).some(key=>!['page','pageSize','search','status','roundId','from','to'].includes(key))||Object.values(q).some(value=>value!==undefined&&typeof value!=='string'))throw new BadRequestException('Invalid CV monitor filters.');
 const text=(key:string)=>typeof q[key]==='string'&&q[key].trim()?q[key].trim():null;
 const page=text('page')??'1',size=text('pageSize')??'25',search=text('search'),status=text('status'),roundId=text('roundId'),from=text('from'),to=text('to');
 const date=(v:string|null)=>v===null||/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/.test(v)&&Number.isFinite(Date.parse(v));
 if(!/^[1-9]\d{0,6}$/.test(page)||!['10','25','50','100'].includes(size)||search&&search.length>160||status&&!(CV_MONITOR_STATUSES as readonly string[]).includes(status)||roundId&&!cvUuid(roundId)||!date(from)||!date(to)||from&&to&&Date.parse(from)>Date.parse(to))throw new BadRequestException('Invalid CV monitor filters.');
 return {page:Number(page),pageSize:Number(size),search,like:search?'%'+search.replace(/[!%_\[]/g,c=>'!'+c)+'%':null,status,roundId,from:from?new Date(from).toISOString():null,to:to?new Date(to).toISOString():null};
}
export function cvMonitorAction(raw:unknown,action:'retry'|'cancel'){
 if(!raw||typeof raw!=='object'||Array.isArray(raw))throw new BadRequestException('Invalid CV command.');
 const q=raw as Record<string,unknown>;
 if(Object.keys(q).some(key=>!['requestId','version'].includes(key))||!cvUuid(q.requestId)||typeof q.version!=='string'||!/^0x[0-9a-f]{16}$/i.test(q.version))throw new BadRequestException('A command UUID and current CV row version are required.');
 return {requestId:q.requestId,version:q.version,action};
}
