import type { AiFetchLike, AiProvider, AiStructuredRequest, AiStructuredResult } from '../ai-provider.interface';
import { AiInvalidResponseError, AiProviderError } from '../ai-errors';
import { boundedHttp, boundedRequestBody } from '../transport/bounded-http';
import { SqlLocalAdmission } from '../execution/sql-local-admission';
import { pdfImages, PdfImageOptions } from './pdf-images';
import { createHash } from 'node:crypto';
import { ollamaRequestHeaders } from './ollama-transport-policy';
import {createOllamaHttp} from '../transport/ollama-http';

export interface OllamaOptions {
  endpoint: string; model: string; timeoutMs: number; contextTokens: number;
  maxOutputTokens: number; keepAliveSeconds: number; fetchImpl?: AiFetchLike;
  allowedOrigins?: string[]; allowPrivateHttp?: boolean;
  allowedNetworks?:string[];
  modelMap?: Record<string,string>;
  authToken?:string;
  pdf?:PdfImageOptions;
  renderPdf?:typeof pdfImages;
}
export function localOllamaEndpoint(value: string,allowedOrigins:string[]=[],allowPrivateHttp=false): string {
  if(!Array.isArray(allowedOrigins)||allowedOrigins.length>16||allowedOrigins.some(origin=>typeof origin!=='string'||new URL(origin).origin!==origin))throw Error('Invalid Ollama origin allowlist.');
  const url = new URL(value);
  const loopback=['localhost','127.0.0.1','[::1]'].includes(url.hostname);
  const octets=url.hostname.split('.').map(Number);
  const privateIp=octets.length===4 && octets.every(x=>Number.isInteger(x)&&x>=0&&x<=255) && (octets[0]===10 || octets[0]===172&&octets[1]>=16&&octets[1]<=31 || octets[0]===192&&octets[1]===168);
  const trusted=allowedOrigins.includes(url.origin);
  const privateServiceName=/^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/.test(url.hostname);
  const transport=loopback&&url.protocol==='http:' || trusted&&(url.protocol==='https:' || allowPrivateHttp&&url.protocol==='http:'&&(privateIp||url.hostname==='host.docker.internal'||privateServiceName));
  if (!transport || url.username || url.password || url.pathname !== '/' || url.search || url.hash) throw Error('Ollama requires loopback or an explicitly allowlisted private/HTTPS origin.');
  return url.origin;
}
/** No model pulls, remote credentials, or cloud fallback. Domain validation remains authoritative. */
export class OllamaProvider implements AiProvider {
  readonly name = 'ollama'; readonly model: string;
  readonly policyFingerprint:string;
  private readonly endpoint: string;
  private readonly fetcher: AiFetchLike;
  private readonly headers:Record<string,string>;
  private readonly modelInfo=new Map<string,{until:number;capabilities:string[]}>();
  constructor(private readonly options: OllamaOptions, private readonly admission?: SqlLocalAdmission) {
    this.endpoint = localOllamaEndpoint(options.endpoint,options.allowedOrigins,options.allowPrivateHttp);
    this.headers=ollamaRequestHeaders(this.endpoint,options.authToken);
    if(options.modelMap && (typeof options.modelMap!=='object'||Array.isArray(options.modelMap)||Object.keys(options.modelMap).length>64||Object.entries(options.modelMap).some(([key,value])=>!/^[-a-zA-Z0-9._]{1,128}$/.test(key)||typeof value!=='string'||!/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,127}$/.test(value)||/cloud/i.test(value))))throw Error('Invalid Ollama workload model map.');
    if (typeof options.model!=='string' || !/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,127}$/.test(options.model) || /cloud/i.test(options.model)) throw Error('An explicit local Ollama model is required.');
    for (const [key,value,min,max] of [ ['timeoutMs',options.timeoutMs,100,600000], ['contextTokens',options.contextTokens,512,131072], ['maxOutputTokens',options.maxOutputTokens,1,32768], ['keepAliveSeconds',options.keepAliveSeconds,0,600] ] as const) {
      if (!Number.isSafeInteger(value) || value < min || value > max) throw Error(`Invalid Ollama ${key}.`);
    }
    if (options.maxOutputTokens >= options.contextTokens) throw Error('Ollama output must fit its context.');
    this.model = options.model;
    this.policyFingerprint='ollama-'+createHash('sha256').update(JSON.stringify({endpoint:this.endpoint,networks:options.allowedNetworks??[],model:this.model,map:options.modelMap??{},context:options.contextTokens,output:options.maxOutputTokens,timeout:options.timeoutMs,pdf:options.pdf??null})).digest('hex').slice(0,32);
    const transport=createOllamaHttp(this.endpoint,options.allowedNetworks);
    this.fetcher = options.fetchImpl ?? transport;
  }
  onModuleDestroy(){this.admission?.shutdown();}
  onModuleInit(){this.admission?.start();}
  async inspectLocalModel(model:string,signal?:AbortSignal):Promise<string[]>{
    const cached=this.modelInfo.get(model);if(cached&&cached.until>Date.now())return cached.capabilities;
    const result=await boundedHttp(this.fetcher,this.endpoint+'/api/show',{method:'POST',headers:this.headers,body:JSON.stringify({model})},Math.min(this.options.timeoutMs,5000),signal);
    if(!result.ok)throw new AiProviderError('request','Ollama request failed.',{status:result.status,retryable:result.status>=500});
    let info:Record<string,unknown>;try{info=JSON.parse(result.text) as Record<string,unknown>;}catch{throw new AiInvalidResponseError('OLLAMA_MODEL_INFO_INVALID');}
    if(!info||info.remote_host||info.remote_model||!Array.isArray(info.capabilities)||!info.capabilities.includes('completion'))throw new AiProviderError('request','Ollama model must be local and support completion.');
    const capabilities=info.capabilities.filter((v):v is string=>typeof v==='string');this.modelInfo.set(model,{until:Date.now()+60000,capabilities});return capabilities;
  }
  private modelFor(task:string,root?:{agentId?:string|null;featureId?:string|null}):string{
    const map=this.options.modelMap??{};
    return [root?.agentId,root?.featureId,task].map(key=>key&&Object.hasOwn(map,key)?map[key]:undefined).find((value):value is string=>typeof value==='string'&&Boolean(value)) ?? this.model;
  }
  /** Freeze routing before the budget reservation; share transport, model metadata cache and SQL admission. */
  forRequest(task:string,root?:{agentId?:string|null;featureId?:string|null}):AiProvider{
    const model=this.modelFor(task,root);
    return {name:this.name,model,generateStructured:<T>(request:AiStructuredRequest<T>,signal?:AbortSignal)=>this.generateSelected(request,model,signal)};
  }
  generateStructured<T>(request: AiStructuredRequest<T>, signal?: AbortSignal): Promise<AiStructuredResult<T>> {
    return this.generateSelected(request,this.modelFor(request.task,request.execution?.root),signal);
  }
  private async generateSelected<T>(request:AiStructuredRequest<T>,selected:string,signal?:AbortSignal):Promise<AiStructuredResult<T>>{
    const root=request.execution?.root;
    if(this.admission){
      return this.admission.run({requestId:root?.requestId ?? null,actorId:root?.actorId ?? null,aiRunId:request.invocationRunId,resourceId:root?.resourceId,resourceType:root?.resourceType,agentId:root?.agentId,feature:root?.featureId ?? request.task,model:selected,priority:/interview/.test(root?.featureId ?? request.task)?5:0},signal,(child,dispatch)=>this.generateOnce(request,selected,child,dispatch));
    }
    return this.generateOnce(request,selected,signal);
  }
  private async generateOnce<T>(request: AiStructuredRequest<T>, model:string,signal?: AbortSignal,dispatch?:()=>Promise<void>): Promise<AiStructuredResult<T>> {
    signal?.throwIfAborted();
    if (request.document && !this.options.pdf) throw new AiProviderError('request','Local Ollama requires a configured PDF image renderer.',{retryable:false});
    const requestedOutput = request.modelOptions?.maxOutputTokens ?? this.options.maxOutputTokens;
    if (!Number.isSafeInteger(requestedOutput) || requestedOutput < 1) throw new AiProviderError('request','Invalid Ollama output limit.');
    const output=Math.min(requestedOutput,this.options.maxOutputTokens);
    const prompt = JSON.stringify(request.input);
    // Conservative byte estimate for admission; num_ctx is the actual engine context setting.
    if (Buffer.byteLength(prompt+request.systemPrompt,'utf8') + output > this.options.contextTokens) throw new AiProviderError('request','Ollama input exceeds its configured context.');
    const capabilities=await this.inspectLocalModel(model,signal);
    if(request.document&&!capabilities.includes('vision'))throw new AiProviderError('request','This Ollama model does not support document images.');
    const images=request.document&&this.options.pdf?await (this.options.renderPdf??pdfImages)(request.document.data,request.document.pageCount,this.options.pdf,signal):undefined;
    const began = Date.now();
    const body = boundedRequestBody({model,system:request.systemPrompt,prompt,...(images?{images}:{}),format:request.outputSchema ?? 'json',stream:false,keep_alive:this.options.keepAliveSeconds,
      options:{num_ctx:this.options.contextTokens,num_predict:output,temperature:request.modelOptions?.temperature ?? 0.1}});
    await request.beforeDispatch?.();
    signal?.throwIfAborted();
    await dispatch?.();
    const result = await boundedHttp(this.fetcher,this.endpoint+'/api/generate',{method:'POST',headers:this.headers,body},this.options.timeoutMs,signal);
    if (!result.ok) throw new AiProviderError(result.status===429?'rate_limited':result.status>=500?'server':'request','Ollama request failed.',{status:result.status,retryable:result.status===429||result.status>=500});
    let raw: Record<string,unknown>;
    try { raw = JSON.parse(result.text) as Record<string,unknown>; } catch { throw new AiInvalidResponseError('OLLAMA_ENVELOPE_INVALID'); }
    const canonical=(value:unknown)=>typeof value==='string'?(value.includes(':')?value:value+':latest'):null;
    if (!raw || raw.done!==true || canonical(raw.model)!==canonical(model) || typeof raw.response!=='string' || raw.done_reason==='length') throw new AiInvalidResponseError('OLLAMA_OUTPUT_INCOMPLETE');
    const count = (value:unknown) => typeof value==='number' && Number.isSafeInteger(value) && value>=0 && value<=2147483647 ? value : null;
    const usage = {actualModel:raw.model as string,inputTokens:count(raw.prompt_eval_count),outputTokens:count(raw.eval_count)};
    request.observeUsage?.(usage);
    let data: unknown; try { data = JSON.parse(raw.response); } catch { throw new AiInvalidResponseError('OLLAMA_JSON_INVALID'); }
    signal?.throwIfAborted();
    let validated:T;try{validated=request.validate(data);}catch{throw new AiInvalidResponseError('OLLAMA_SCHEMA_INVALID');}
    return {data:validated,provider:this.name,model,reportedModel:raw.model as string,latencyMs:Date.now()-began,inputTokens:usage.inputTokens,outputTokens:usage.outputTokens};
  }
}
