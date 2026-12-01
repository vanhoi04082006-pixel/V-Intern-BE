import { Inject, Injectable, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Client } from 'langsmith';
import type { ExportLease } from './safe-agent-event.outbox';
import { buildSafeExportEvent, exportDestination } from './safe-agent-event';
export const LANGSMITH_EXPORT_FETCH = Symbol('LANGSMITH_EXPORT_FETCH');
@Injectable()
export class LangSmithEventTransport{
 constructor(private readonly config:ConfigService,@Optional() @Inject(LANGSMITH_EXPORT_FETCH) private readonly fetchImplementation?:typeof fetch){}
 async deliver(row:ExportLease,signal:AbortSignal){
  const destination=exportDestination(this.config);if(!destination)throw Error('Export unavailable');
  if(row.environment!==destination.environment||row.project!==destination.project)throw Error('Export unavailable');
  const rootId=row.runId.toLowerCase();
  const safeFetch:typeof fetch=async(url,options)=>{
   try{
   const permitted=(String(url)===destination.endpoint+'/runs'&&options?.method==='POST')||(String(url)===destination.endpoint+'/runs/'+rootId&&options?.method==='PATCH');
   if(!permitted)throw Error('Export unavailable');
   const response=await(this.fetchImplementation??fetch)(url,{...options,redirect:'error',credentials:'omit',signal});
   // The SDK's generic error handler reads remote bodies. These diagnostics need status only.
   try{await response.body?.cancel();}catch{ /* A remote close carries no application data. */ }
   if(!response.ok)throw Object.assign(Error('EXPORT_UNAVAILABLE'),{status:response.status});
   return new Response(null,{status:202});
   }catch(error){
    // langsmith 0.11.1 overrides callerOptions.maxRetries with four retries.
    // Its AsyncCaller treats AbortError as terminal; this outbox owns all retries.
    const status=error&&typeof error==='object'&&'status'in error?Number(error.status):undefined;
    throw Object.assign(Error('AbortError: EXPORT_UNAVAILABLE'),{name:'AbortError',...(Number.isInteger(status)?{status}:{})});
   }
  };
  const client=new Client({apiKey:destination.key,apiUrl:destination.endpoint,timeout_ms:2000,autoBatchTracing:false,callerOptions:{maxRetries:0,maxConcurrency:1},omitTracedRuntimeInfo:true,fetchOptions:{signal,redirect:'error'},fetchImplementation:safeFetch,hideInputs:true,hideMetadata:true,tracingSamplingRate:1,tracingMode:'langsmith',debug:false});
  const order=(time:Date,id:string)=>time.toISOString().replace(/[-:]/g,'').replace(/\.(\d{3})Z$/,'$1000Z')+id;
  const isRoot=row.sequence===1;
  const payload=buildSafeExportEvent({runId:rootId,eventId:row.id,event:row.eventType,environment:row.environment,createdAt:row.rootCreatedAt,agentId:row.payload.agentId,promptVersion:row.payload.domainPromptVersion,policyVersion:row.payload.modelPolicyVersion,requestId:row.payload.requestId,executionId:row.payload.executionId},row.payload);
  const terminal=['succeeded','failed','cancelled'].includes(row.eventType);
  if(!isRoot&&terminal){await client.updateRun(rootId,{trace_id:rootId,dotted_order:order(row.rootCreatedAt,rootId),outputs:payload,end_time:row.createdAt.getTime(),...(row.eventType==='succeeded'?{}:{error:typeof payload.errorCode==='string'?payload.errorCode:'AGENT_EXECUTION_INTERRUPTED'})});return;}
  await client.createRun({id:isRoot?rootId:row.id,trace_id:rootId,dotted_order:isRoot?order(row.rootCreatedAt,rootId):order(row.rootCreatedAt,rootId)+'.'+order(row.createdAt,row.id),...(isRoot?{}:{parent_run_id:rootId}),name:isRoot?'vintern-workflow':'vintern-'+payload.kind,run_type:isRoot?'chain':row.eventType==='model'?'llm':row.eventType==='tool'?'tool':row.eventType==='retrieval'?'retriever':'chain',project_name:row.project,inputs:{},outputs:payload,start_time:isRoot?row.rootCreatedAt.getTime():row.createdAt.getTime(),...(!isRoot||terminal?{end_time:row.createdAt.getTime()}:{} )});
 }
}
