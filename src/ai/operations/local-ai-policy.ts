import {lockActiveAdmin} from '../../rbac/active-admin';
import {ollamaNetwork} from '../transport/ollama-network';
import { BadRequestException,ConflictException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash } from 'node:crypto';
import { DataSource } from 'typeorm';
import { BUSINESS_AGENTS } from '../../agents/definitions/business-agents';
import { localOllamaEndpoint,OllamaProvider } from '../providers/ollama.provider';
export const LOCAL_AI_POLICY_KEY='ai.local.runtime';
export interface LocalAiPolicy {version:number;endpoint:string;model:string;modelMap:Record<string,string>;timeoutMs:number;contextTokens:number;maxOutputTokens:number;keepAliveSeconds:number;maxRetries:number}
export const LOCAL_MODEL_KEYS=[...new Set([...BUSINESS_AGENTS.flatMap(a=>[a.id,...a.features]),'knowledge-assistant','agent.knowledge-assistant','knowledge-agent-decision','cv-quality-screening','report-suggestions','local-connectivity-check'])];
export function localPolicyDefaults(config:ConfigService):LocalAiPolicy{return {version:0,endpoint:config.get<string>('OLLAMA_BASE_URL','http://127.0.0.1:11434'),model:config.get<string>('OLLAMA_MODEL',''),modelMap:JSON.parse(config.get<string>('OLLAMA_MODEL_MAP_JSON','{}')) as Record<string,string>,timeoutMs:Number(config.get('OLLAMA_TIMEOUT_MS',60000)),contextTokens:Number(config.get('OLLAMA_CONTEXT_TOKENS',8192)),maxOutputTokens:Number(config.get('OLLAMA_MAX_OUTPUT_TOKENS',4096)),keepAliveSeconds:Number(config.get('OLLAMA_KEEP_ALIVE_SECONDS',60)),maxRetries:Number(config.get('AI_MAX_RETRIES',0))};}
export function validateLocalPolicy(raw:unknown,config:ConfigService):LocalAiPolicy{
 if(!raw||typeof raw!=='object'||Array.isArray(raw))throw new BadRequestException('Invalid local AI configuration.');const p=raw as Record<string,unknown>;
 const model=(v:unknown)=>typeof v==='string'&&v.length<=128&&/^[a-zA-Z0-9][a-zA-Z0-9._-]*(?:\/[a-zA-Z0-9][a-zA-Z0-9._-]*)*(?::[a-zA-Z0-9][a-zA-Z0-9._-]*)?$/.test(v)&&!/cloud/i.test(v);
 if(Object.keys(p).some(key=>!['version','endpoint','model','modelMap','timeoutMs','contextTokens','maxOutputTokens','keepAliveSeconds','maxRetries'].includes(key))||typeof p.endpoint!=='string'||p.endpoint.length>512||!model(p.model)||!p.modelMap||typeof p.modelMap!=='object'||Array.isArray(p.modelMap)||Object.keys(p.modelMap).length>64||Object.entries(p.modelMap).some(([key,value])=>!LOCAL_MODEL_KEYS.includes(key)||!model(value)))throw new BadRequestException('Use an explicit local model and registered agent/workload model keys.');
 try{const endpoint=localOllamaEndpoint(p.endpoint,JSON.parse(config.get<string>('OLLAMA_ALLOWED_ORIGINS','[]')) as string[],config.get('OLLAMA_ALLOW_PRIVATE_HTTP')==='true');ollamaNetwork(endpoint,JSON.parse(config.get<string>('OLLAMA_ALLOWED_NETWORKS_JSON','[]')));}catch{throw new BadRequestException('The endpoint is not allowed by the server deployment.');}
 for(const [key,min,max]of [['version',0,2147483646],['timeoutMs',1000,180000],['contextTokens',512,131072],['maxOutputTokens',1,32768],['keepAliveSeconds',0,600],['maxRetries',0,3]] as const)if(!Number.isSafeInteger(p[key])||Number(p[key])<min||Number(p[key])>max)throw new BadRequestException(`Invalid ${key}.`);
 if(Number(p.maxOutputTokens)>=Number(p.contextTokens))throw new BadRequestException('Output must fit within context.');
 return p as unknown as LocalAiPolicy;
}
export async function readLocalPolicy(db:DataSource,config:ConfigService){
 const [row]:Array<{value:string}>=await db.query('SELECT value FROM system_settings WHERE settingKey=@0',[LOCAL_AI_POLICY_KEY]);
 if(!row)return {policy:localPolicyDefaults(config),source:'environment',invalid:false};
 try{return {policy:validateLocalPolicy(JSON.parse(row.value),config),source:'database',invalid:false};}catch{return {policy:localPolicyDefaults(config),source:'invalid_database',invalid:true};}
}
export async function saveLocalPolicy(db:DataSource,config:ConfigService,actor:string,raw:unknown){
 const input=validateLocalPolicy(raw,config);
 return db.transaction(async em=>{await lockActiveAdmin(em,actor,'settings.update');const [row]:Array<{value:string}>=await em.query('SELECT value FROM system_settings WITH(UPDLOCK,HOLDLOCK) WHERE settingKey=@0',[LOCAL_AI_POLICY_KEY]);let version=0;if(row){try{version=validateLocalPolicy(JSON.parse(row.value),config).version;}catch{/* An admin can repair invalid stored policy from version zero. */}}
  if(input.version!==version)throw new ConflictException('Local AI configuration changed; reload.');const next={...input,version:version+1};
  if(row)await em.query('UPDATE system_settings SET value=@0,updatedAt=SYSUTCDATETIME() WHERE settingKey=@1',[JSON.stringify(next),LOCAL_AI_POLICY_KEY]);else await em.query('INSERT INTO system_settings(settingKey,value,description) VALUES(@0,@1,@2)',[LOCAL_AI_POLICY_KEY,JSON.stringify(next),'Validated Ollama startup configuration; contains no secrets.']);
  const fingerprint=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
  await em.query("INSERT INTO audit_logs(actorId,action,targetType,targetId,detail) VALUES(@0,'ai.local.configuration.saved','system_setting',@1,@2)",[actor,LOCAL_AI_POLICY_KEY,JSON.stringify({version:next.version,model:next.model,previousFingerprint:fingerprint(row?.value??null),newFingerprint:fingerprint(next),appliesAfterRestart:true})]);
  return {policy:next,appliesAfterRestart:true,activeVersion:Number(config.get('LOCAL_AI_POLICY_VERSION',0)),selectedProvider:config.get('AI_PROVIDER','')};
 });
}
/** Read-only metadata preflight. Never generates, pulls, loads or unloads a model. */
export async function checkLocalPolicyModel(config:ConfigService,raw:unknown){
 const p=validateLocalPolicy(raw,config);
 const provider=new OllamaProvider({...p,allowedNetworks:JSON.parse(config.get<string>('OLLAMA_ALLOWED_NETWORKS_JSON','[]')) as string[],authToken:config.get<string>('OLLAMA_BEARER_TOKEN',''),allowedOrigins:JSON.parse(config.get<string>('OLLAMA_ALLOWED_ORIGINS','[]')) as string[],allowPrivateHttp:config.get('OLLAMA_ALLOW_PRIVATE_HTTP')==='true'});
 const capabilities=await provider.inspectLocalModel(p.model,AbortSignal.timeout(5000));
 return {model:p.model,local:true,capabilities,documentImages:capabilities.includes('vision'),inferencePerformed:false};
}
