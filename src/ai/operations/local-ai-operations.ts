import {lockActiveAdmin} from '../../rbac/active-admin';
import { BadRequestException, ConflictException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { freemem,totalmem } from 'node:os';
import { DataSource } from 'typeorm';
import { localOllamaEndpoint } from '../providers/ollama.provider';
import { boundedResponseText } from '../transport/bounded-http';
import { processHttpMetrics } from '../../common/http-metrics';
import { hostCpuMetrics } from '../../common/host-cpu-metrics';
import { hostGpuMetrics } from '../../common/gpu-metrics';
import { projectDiskSnapshot,sqlPoolSnapshot } from '../../common/resource-metrics';
import {hostNetworkMetrics} from '../../common/network-metrics';
import {operationsAlerts} from '../../common/operations-alerts';
import { resolve } from 'node:path';
import { ollamaRequestHeaders } from '../providers/ollama-transport-policy';
import {createOllamaHttp} from '../transport/ollama-http';

export async function localAiOverview(db:DataSource,config:ConfigService){
 const simulation=config.get('AI_PROVIDER')==='mock',enabled=simulation||config.get('AI_PROVIDER')==='ollama';
 const [gpu,network,http]=await Promise.all([hostGpuMetrics.sample(config.get<string>('GPU_METRICS_PROVIDER'),config.get<string>('GPU_METRICS_NVIDIA_SMI_PATH')),hostNetworkMetrics.sample(config.get<string>('NETWORK_METRICS_PROVIDER')),processHttpMetrics.snapshotWithConnections()]);
 const disk=projectDiskSnapshot(config.get<string>('PROJECT_STORAGE_ROOT',resolve(__dirname,'../../..'))),sqlPool=sqlPoolSnapshot(db);
 const host={ramTotalBytes:totalmem(),ramFreeBytes:freemem(),apiRssBytes:process.memoryUsage().rss,apiUptimeSeconds:process.uptime(),cpuPercent:hostCpuMetrics.sample(),gpuPercent:gpu.gpuPercent,vramUsedBytes:gpu.vramUsedBytes,vramTotalBytes:gpu.vramTotalBytes,gpu,network,disk,sqlPool,onlineUsers:http.onlineUsers.estimate,http};
 if(!enabled)return {enabled:false,runtime:'not_selected',availableModels:null,loadedModels:null,jobs:null,control:null,host,alerts:operationsAlerts({...host,enabled:false,runtime:'not_selected'},new Date().toISOString())};
 let endpoint='';let invalidEndpoint=false;let headers:Record<string,string>={};
 if(!simulation)try{endpoint=localOllamaEndpoint(config.get<string>('OLLAMA_BASE_URL','http://127.0.0.1:11434'),JSON.parse(config.get<string>('OLLAMA_ALLOWED_ORIGINS','[]')) as string[],config.get('OLLAMA_ALLOW_PRIVATE_HTTP')==='true');headers=ollamaRequestHeaders(endpoint,config.get<string>('OLLAMA_BEARER_TOKEN',''));}catch{invalidEndpoint=true;}
 let runtime=simulation?'simulation':'offline',availableModels:unknown=null,loadedModels:unknown=null;
 if(!simulation&&!invalidEndpoint)try{
  const transport=createOllamaHttp(endpoint,JSON.parse(config.get<string>('OLLAMA_ALLOWED_NETWORKS_JSON','[]')));
  const signal=AbortSignal.timeout(1500);
  const get=async(path:string)=>{const response=await transport(endpoint+path,{headers,signal});if(!response.ok){await response.body?.cancel();throw Error('Unavailable');}return JSON.parse(await boundedResponseText(response,signal,true)) as {models?:unknown};};
  const [available,loaded]=await Promise.all([get('/api/tags'),get('/api/ps')]);
  const names=(raw:unknown)=>Array.isArray(raw)?raw.slice(0,64).map((v:Record<string,unknown>)=>({name:typeof v.name==='string'?v.name.slice(0,128):null,sizeBytes:typeof v.size==='number'?v.size:null,vramBytes:typeof v.size_vram==='number'?v.size_vram:null})):null;
  availableModels=names(available.models);loadedModels=names(loaded.models);runtime=availableModels===null||loadedModels===null?'invalid_response':'online';
 }catch{/* Bounded health failure never switches provider or sends cloud traffic. */}
 if(invalidEndpoint||config.get('LOCAL_AI_CONFIG_ERROR'))runtime='configuration_error';
 else if(!simulation&&!config.get('OLLAMA_MODEL'))runtime='model_unconfigured';
 const jobs=await db.query("SELECT status,COUNT(*) count,SUM(CASE WHEN capacityHeld=1 THEN 1 ELSE 0 END) heldReservations FROM ai_local_jobs GROUP BY status");
 const [control]=await db.query('SELECT paused,globalLimit,modelLimit,featureLimit,queueLimit,version,initialized FROM ai_local_control WHERE id=1');
 const recent=await db.query('SELECT TOP(30) id,requestId,feature,model,status,priority,createdAt,startedAt,completedAt,deadlineAt,errorCode,capacityHeld FROM ai_local_jobs ORDER BY createdAt DESC,id');
 const checkedAt=new Date().toISOString();
 return {enabled,runtime,checkedAt,availableModels,loadedModels,jobs,control,recent,host,alerts:operationsAlerts({...host,enabled,runtime},checkedAt)};
}

export async function changeLocalAiControl(db:DataSource,actor:string,raw:unknown){
 if(!raw||typeof raw!=='object'||Array.isArray(raw))throw new BadRequestException('Invalid local AI control.');
 const input=raw as Record<string,unknown>;
 if(Object.keys(input).some(k=>!['action','version','jobId','confirmProviderStopped','globalLimit','modelLimit','featureLimit','queueLimit','priority'].includes(k))||!['pause','resume','release_hold','cancel','limits','priority'].includes(String(input.action))||!Number.isSafeInteger(input.version)||Number(input.version)<0)throw new BadRequestException('Invalid local AI control.');
 if(input.action==='priority'&&(!Number.isSafeInteger(input.priority)||Number(input.priority)<0||Number(input.priority)>10))throw new BadRequestException('Invalid queued inference priority.');
 if(input.action==='limits')for(const key of ['globalLimit','modelLimit','featureLimit','queueLimit']){const n=input[key];if(!Number.isSafeInteger(n)||Number(n)<1||Number(n)>(key==='queueLimit'?10000:64))throw new BadRequestException('Invalid resource limit.');}
 if(['cancel','priority'].includes(String(input.action))&&(typeof input.jobId!=='string'||!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(input.jobId)))throw new BadRequestException('Invalid inference job ID.');
 if(input.action==='release_hold'&&(input.confirmProviderStopped!==true||typeof input.jobId!=='string'||!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(input.jobId)))throw new BadRequestException('Verify the owning inference stopped before releasing capacity.');
 return db.transaction(async em=>{
  await lockActiveAdmin(em,actor,'settings.update');
  const [control]=await em.query('SELECT version FROM ai_local_control WITH(UPDLOCK,HOLDLOCK) WHERE id=1');
  if(!control||control.version!==input.version)throw new ConflictException('Local AI control changed; reload.');
  if(input.action==='limits'){
   await em.query('UPDATE ai_local_control SET globalLimit=@0,modelLimit=@1,featureLimit=@2,queueLimit=@3,initialized=1,version=version+1 WHERE id=1',[input.globalLimit,input.modelLimit,input.featureLimit,input.queueLimit]);
  }else if(input.action==='priority'){
   const rows=await em.query("UPDATE ai_local_jobs SET priority=@1 OUTPUT INSERTED.id WHERE id=@0 AND status='QUEUED' AND deadlineAt>SYSUTCDATETIME()",[input.jobId,input.priority]);
   if(rows.length!==1)throw new ConflictException('Only a live queued inference can change priority.');
   await em.query('UPDATE ai_local_control SET version=version+1 WHERE id=1');
  }else if(input.action==='cancel'){
   const rows=await em.query("UPDATE ai_local_jobs SET status='CANCELLED',completedAt=SYSUTCDATETIME(),errorCode=CASE WHEN capacityHeld=1 THEN 'CANCEL_OUTCOME_UNKNOWN' ELSE 'OPERATOR_CANCELLED' END OUTPUT INSERTED.id WHERE id=@0 AND status IN('QUEUED','PROCESSING')",[input.jobId]);
   if(rows.length!==1)throw new ConflictException('Inference job is not cancellable.');
   await em.query('UPDATE ai_local_control SET version=version+1 WHERE id=1');
  }else if(input.action==='release_hold'){
   const rows=await em.query("UPDATE ai_local_jobs SET capacityHeld=0,errorCode='OPERATOR_CONFIRMED_STOPPED' OUTPUT INSERTED.id WHERE id=@0 AND status IN('FAILED','CANCELLED','TIMED_OUT') AND capacityHeld=1",[input.jobId]);
   if(rows.length!==1)throw new ConflictException('Reservation is not releasable.');
   await em.query('UPDATE ai_local_control SET version=version+1 WHERE id=1');
  }else await em.query('UPDATE ai_local_control SET paused=@0,version=version+1 WHERE id=1',[input.action==='pause']);
  await em.query("INSERT INTO audit_logs(actorId,action,targetType,targetId,detail) VALUES(@0,'ai.local.control','ai_local_control','1',@1)",[actor,JSON.stringify({action:input.action,previousVersion:input.version,jobId:input.jobId??null,providerStoppedConfirmed:input.confirmProviderStopped===true,...(input.action==='priority'?{priority:input.priority}:{}),...(input.action==='limits'?{limits:{global:input.globalLimit,model:input.modelLimit,feature:input.featureLimit,queue:input.queueLimit}}:{})})]);
  return {updated:true};
 });
}
