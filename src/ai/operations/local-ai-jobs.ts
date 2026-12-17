import { BadRequestException } from '@nestjs/common';
import { DataSource } from 'typeorm';

/** Bounded operational view. Payloads/prompts are intentionally outside this projection. */
export async function localInferenceJobs(db:DataSource,raw:unknown={}){
 if(!raw||typeof raw!=='object'||Array.isArray(raw))throw new BadRequestException('Invalid inference filters.');
 const input=raw as Record<string,unknown>;
 if(Object.keys(input).some(key=>!['id','status','model','agentId','feature','offset'].includes(key))||Object.values(input).some(value=>value!==undefined&&typeof value!=='string'))throw new BadRequestException('Invalid inference filters.');
 const text=(key:string)=>typeof input[key]==='string'&&input[key]?input[key] as string:null;
 const id=text('id'),status=text('status'),model=text('model'),agent=text('agentId'),feature=text('feature'),offsetText=text('offset')??'0';
 if(id&&!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id)||status&&!['QUEUED','PROCESSING','COMPLETED','FAILED','CANCELLED','TIMED_OUT'].includes(status)||model&&!/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,127}$/.test(model)||[agent,feature].some(value=>value&&!/^[-a-zA-Z0-9._]{1,128}$/.test(value))||!/^\d{1,5}$/.test(offsetText)||Number(offsetText)>10000)throw new BadRequestException('Invalid inference filters.');
 const offset=Number(offsetText);
 const rows:Record<string,unknown>[]=await db.query("SELECT id,requestId,resourceId,agentId,feature,model,status,priority,createdAt,startedAt,completedAt,errorCode,capacityHeld FROM ai_local_jobs WHERE (@0 IS NULL OR id=TRY_CONVERT(uniqueidentifier,@0) OR requestId=TRY_CONVERT(uniqueidentifier,@0) OR actorId=TRY_CONVERT(uniqueidentifier,@0) OR resourceId=@0) AND (@1 IS NULL OR status=@1) AND (@2 IS NULL OR model=@2) AND (@3 IS NULL OR agentId=@3) AND (@4 IS NULL OR feature=@4) ORDER BY createdAt DESC,id DESC OFFSET @5 ROWS FETCH NEXT 31 ROWS ONLY",[id,status,model,agent,feature,offset]);
 return {items:rows.slice(0,30),offset,limit:30,nextOffset:rows.length>30&&offset+30<=10000?offset+30:null,scope:'Inference receipts, not domain outcomes. Live bounded window; concurrent arrivals can shift offset pages.'};
}
