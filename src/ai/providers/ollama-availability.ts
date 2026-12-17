import { ConfigService } from '@nestjs/config';
import { localOllamaEndpoint } from './ollama.provider';
import { boundedResponseText } from '../transport/bounded-http';
import { access } from 'node:fs/promises';
import { ollamaRequestHeaders } from './ollama-transport-policy';
import {createOllamaHttp} from '../transport/ollama-http';
/** Discovery only: no inference/model pull. Cache avoids probing once per waiting CV. */
export class OllamaAvailability {
 private readonly cache=new Map<string,{until:number;available:boolean}>();
 constructor(private readonly config:ConfigService){}
 async available(requirePdf=false,workloads?:string[]):Promise<boolean>{
  if(this.config.get('AI_PROVIDER')!=='ollama')return true;
  if(this.config.get('LOCAL_AI_CONFIG_ERROR'))return false;
  if(requirePdf){const renderer=this.config.get<string>('OLLAMA_PDF_RENDERER');if(!renderer)return false;try{await access(renderer);}catch{return false;}}
  let configured:string[];
  try{const map=JSON.parse(this.config.get<string>('OLLAMA_MODEL_MAP_JSON','{}')) as Record<string,string>,fallback=this.config.get<string>('OLLAMA_MODEL','');configured=workloads?[...new Set(workloads.map(key=>map[key]??fallback))]:[fallback,...Object.values(map)];}catch{return false;}
  const key=JSON.stringify([requirePdf,configured]);const cached=this.cache.get(key);if(cached&&cached.until>Date.now())return cached.available;
  let available=false;
  try{
   const endpoint=localOllamaEndpoint(this.config.get<string>('OLLAMA_BASE_URL','http://127.0.0.1:11434'),JSON.parse(this.config.get<string>('OLLAMA_ALLOWED_ORIGINS','[]')) as string[],this.config.get('OLLAMA_ALLOW_PRIVATE_HTTP')==='true');
   const headers=ollamaRequestHeaders(endpoint,this.config.get<string>('OLLAMA_BEARER_TOKEN',''));
   const transport=createOllamaHttp(endpoint,JSON.parse(this.config.get<string>('OLLAMA_ALLOWED_NETWORKS_JSON','[]')));
   const signal=AbortSignal.timeout(1500),response=await transport(endpoint+'/api/tags',{headers,signal});
   if(!response.ok){await response.body?.cancel();throw Error('Offline');}
   const raw:unknown=JSON.parse(await boundedResponseText(response,signal,true));
   const models=raw&&typeof raw==='object'&&'models' in raw?(raw as {models:unknown}).models:null;
   const normalize=(s:string)=>s.includes(':')?s:s+':latest';
   available=configured.every(model=>typeof model==='string'&&Boolean(model)&&Array.isArray(models)&&models.some(m=>m&&typeof m.name==='string'&&normalize(m.name)===normalize(model)));
   if(available&&requirePdf)for(const model of new Set(configured)){
    const info=await transport(endpoint+'/api/show',{method:'POST',headers,body:JSON.stringify({model}),signal});
    if(!info.ok){await info.body?.cancel();available=false;break;}
    const detail=JSON.parse(await boundedResponseText(info,signal,true)) as {remote_host?:unknown;remote_model?:unknown;capabilities?:unknown};
    if(detail.remote_host||detail.remote_model||!Array.isArray(detail.capabilities)||!detail.capabilities.includes('vision')||!detail.capabilities.includes('completion')){available=false;break;}
   }
  }catch{/* Offline jobs retain their domain queue state without consuming retries. */}
  if(this.cache.size>=32)this.cache.clear();this.cache.set(key,{until:Date.now()+5000,available});return available;
 }
}
