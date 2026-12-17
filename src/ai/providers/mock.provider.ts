import { setTimeout as delay } from 'node:timers/promises';
import { ConfigService } from '@nestjs/config';
import { AiProvider,AiStructuredRequest,AiStructuredResult } from '../ai-provider.interface';
import { AiInvalidResponseError,AiProviderError,AiProviderTimeoutError } from '../ai-errors';
import { SqlLocalAdmission } from '../execution/sql-local-admission';
/** Explicit synthetic fixtures only. A normal development DB is not sufficient authorization. */
export class MockAiProvider implements AiProvider {
 readonly name='mock';readonly model='synthetic-fixtures';private calls=0;private readonly fixtures:Record<string,unknown>;
 constructor(private readonly config:ConfigService,private readonly admission?:SqlLocalAdmission){
  if(!['test','development'].includes(config.get<string>('NODE_ENV',''))||config.get('AI_MOCK_ENABLED')!=='true'||!/^VIntern_(?:Sandbox|E2E|Test|LocalAI)[A-Za-z0-9_]*$/i.test(config.get<string>('DB_NAME','')))throw Error('Mock AI requires explicit opt-in and an isolated synthetic database outside production.');
  const raw=config.get<string>('AI_MOCK_RESPONSES_JSON','{}');if(Buffer.byteLength(raw)>262144)throw Error('Mock fixtures exceed limit.');
  const parsed:unknown=JSON.parse(raw);if(!parsed||typeof parsed!=='object'||Array.isArray(parsed)||Object.keys(parsed).length>128)throw Error('Invalid mock fixtures.');this.fixtures=parsed as Record<string,unknown>;
 }
 onModuleDestroy(){this.admission?.shutdown();}
 onModuleInit(){this.admission?.start();}
 async generateStructured<T>(request:AiStructuredRequest<T>,signal?:AbortSignal):Promise<AiStructuredResult<T>>{
  if(this.admission){const root=request.execution?.root;return this.admission.run({requestId:root?.requestId??null,actorId:root?.actorId??null,aiRunId:request.invocationRunId,resourceId:root?.resourceId,resourceType:root?.resourceType,agentId:root?.agentId,feature:root?.featureId??request.task,model:this.model,priority:0},signal,async(child,dispatch)=>{await dispatch();return this.generateOnce(request,child);});}
  return this.generateOnce(request,signal);
 }
 private async generateOnce<T>(request:AiStructuredRequest<T>,signal?:AbortSignal):Promise<AiStructuredResult<T>>{
  signal?.throwIfAborted();const began=Date.now(),call=++this.calls;
  const latency=Number(this.config.get('AI_MOCK_LATENCY_MS',0));if(!Number.isSafeInteger(latency)||latency<0||latency>10000)throw Error('Invalid mock latency.');await delay(latency,undefined,{signal});
  const failures=Number(this.config.get('AI_MOCK_FAILURES_BEFORE_SUCCESS',0));if(!Number.isSafeInteger(failures)||failures<0||failures>10000)throw Error('Invalid mock failure count.');
  if(call<=failures)throw new AiProviderError('server','Synthetic AI failure.',{status:503,retryable:true});
  if(!['normal','timeout'].includes(this.config.get<string>('AI_MOCK_SCENARIO','normal')))throw Error('Invalid mock scenario.');
  if(this.config.get('AI_MOCK_SCENARIO')==='timeout')throw new AiProviderTimeoutError(latency);
  const root=request.execution?.root;
  const key=[root?.agentId?`${root.agentId}:${request.task}`:null,root?.featureId?`${root.featureId}:${request.task}`:null,request.task].find(key=>key!==null&&Object.hasOwn(this.fixtures,key));
  if(!key)throw new AiProviderError('request','No synthetic fixture for this task.',{status:400,retryable:false});
  let fixture=this.fixtures[key];
  if(fixture&&typeof fixture==='object'&&!Array.isArray(fixture)&&Object.hasOwn(fixture,'$mockSequence')){
   const sequence=(fixture as {$mockSequence:unknown}).$mockSequence;
   if(Object.keys(fixture).length!==1||!Array.isArray(sequence)||sequence.length<1||sequence.length>16)throw new AiProviderError('request','Invalid explicit mock sequence.',{status:400,retryable:false});
   const observations=request.input.observations,index=Array.isArray(observations)?observations.length:0;
   if(index>=sequence.length)throw new AiProviderError('request','Synthetic sequence exhausted.',{status:400,retryable:false});fixture=sequence[index];
  }
  const raw=structuredClone(fixture);signal?.throwIfAborted();
  let data:T;try{data=request.validate(raw);}catch{throw new AiInvalidResponseError('MOCK_SCHEMA_INVALID');}
  return {data,provider:this.name,model:this.model,latencyMs:Date.now()-began,inputTokens:null,outputTokens:null,simulated:true};
 }
}
