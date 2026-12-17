import { ConfigService } from '@nestjs/config';
import { hostGpuMetrics } from '../../common/gpu-metrics';
jest.mock('../transport/ollama-http',()=>({createOllamaHttp:()=> (url:string,init:RequestInit)=>fetch(url,init)}));
import { DataSource } from 'typeorm';
import { localAiOverview,changeLocalAiControl } from './local-ai-operations';
import { AiOperationsService } from './ai-operations.service';
import { PermissionsService } from '../../rbac/permissions.service';
it('reports unknown GPU/online data without touching SQL or Ollama while local AI is unselected',async()=>{
 const query=jest.fn(),fetcher=jest.spyOn(global,'fetch');
 try{const result=await localAiOverview({query} as unknown as DataSource,new ConfigService({AI_PROVIDER:'shopaikey',GPU_METRICS_PROVIDER:'disabled'}));expect(result).toMatchObject({enabled:false,runtime:'not_selected',host:{gpuPercent:null,onlineUsers:0,http:{onlineUsers:{scope:'api_process',windowMs:300000}}}});expect(query).not.toHaveBeenCalled();expect(fetcher).not.toHaveBeenCalled();}finally{fetcher.mockRestore();}
});
it('exposes measured host GPU data independently from selected AI provider without SQL or inference',async()=>{
 const query=jest.fn(),sample={status:'available' as const,source:'nvidia-smi' as const,sampledAt:'2026-12-05T10:00:00Z',errorCode:null,devices:[],gpuPercent:20,vramUsedBytes:1048576,vramTotalBytes:8388608};
 const reader=jest.spyOn(hostGpuMetrics,'sample').mockResolvedValue(sample);
 try{const result=await localAiOverview({query} as unknown as DataSource,new ConfigService({AI_PROVIDER:'shopaikey',GPU_METRICS_PROVIDER:'nvidia-smi',GPU_METRICS_NVIDIA_SMI_PATH:'fixture'}));
 expect(reader).toHaveBeenCalledWith('nvidia-smi','fixture');expect(result).toMatchObject({enabled:false,host:{gpuPercent:20,vramUsedBytes:1048576,gpu:sample}});expect(query).not.toHaveBeenCalled();
 }finally{reader.mockRestore();}
});
it('returns measured read-only alerts without SQL, secrets or inference when local AI is unselected',async()=>{
 const query=jest.fn(),fetcher=jest.spyOn(global,'fetch');
 try{
  const result=await localAiOverview({query} as unknown as DataSource,new ConfigService({AI_PROVIDER:'shopaikey',GPU_METRICS_PROVIDER:'disabled'}));
  expect(result.alerts).toMatchObject({policyVersion:'local-operations-v1',scope:'api_process_snapshot',checks:expect.arrayContaining([{code:'LOCAL_AI_UNAVAILABLE',state:'not_applicable',severity:'critical',observedValue:null,threshold:1,unit:'availability',window:'runtime_probe'}])});
  expect(result.alerts.checks).toHaveLength(5);expect(result.alerts.checks.find(row=>row.code==='HOST_RAM_LOW')?.observedValue).toBe(result.host.ramFreeBytes);
  expect(query).not.toHaveBeenCalled();expect(fetcher).not.toHaveBeenCalled();
 }finally{fetcher.mockRestore();}
});
it('rejects non-admin before SQL for reads and mutations',async()=>{
 const query=jest.fn(),svc=new AiOperationsService({query} as unknown as DataSource,new ConfigService(),{hasRole:jest.fn().mockResolvedValue(false)} as unknown as PermissionsService);
 await expect(svc.local('fixture')).rejects.toThrow();await expect(svc.controlLocal('fixture',{action:'pause',version:0})).rejects.toThrow();expect(query).not.toHaveBeenCalled();
});
it('requires explicit provider-stop acknowledgement for unknown capacity and rejects arbitrary properties',async()=>{
 const transaction=jest.fn(),db={transaction} as unknown as DataSource;
 await expect(changeLocalAiControl(db,'fixture',{action:'release_hold',version:0,jobId:'00000000-0000-4000-8000-000000000001'})).rejects.toThrow();
 await expect(changeLocalAiControl(db,'fixture',{action:'pause',version:0,command:'arbitrary'})).rejects.toThrow();expect(transaction).not.toHaveBeenCalled();
});
it('validates every limit before SQL and versions an audited limit update',async()=>{
 const query=jest.fn(async(sql:string,_parameters:unknown[]=[])=>sql.includes('FROM users')?[{status:'active'}]:[{version:4}]);
 const db={transaction:(fn:(em:unknown)=>unknown)=>fn({query})} as unknown as DataSource;
 await expect(changeLocalAiControl(db,'fixture',{action:'limits',version:4,globalLimit:0,modelLimit:1,featureLimit:1,queueLimit:25})).rejects.toThrow();
 expect(query).not.toHaveBeenCalled();
 await expect(changeLocalAiControl(db,'fixture',{action:'limits',version:4,globalLimit:2,modelLimit:1,featureLimit:1,queueLimit:25})).resolves.toEqual({updated:true});
 expect(query.mock.calls[2][0]).toContain('globalLimit=@0');
 expect(query.mock.calls[3][0]).toContain('audit_logs');expect(query).toHaveBeenCalledTimes(4);
});
it('reports invalid endpoint without failing admin operations or dispatching inference',async()=>{
 const query=jest.fn().mockResolvedValue([]),fetcher=jest.spyOn(global,'fetch');
 try{expect(await localAiOverview({query} as unknown as DataSource,new ConfigService({AI_PROVIDER:'ollama',OLLAMA_BASE_URL:'http://public.invalid:11434',OLLAMA_MODEL:'local',GPU_METRICS_PROVIDER:'disabled'}))).toMatchObject({runtime:'configuration_error'});expect(fetcher).not.toHaveBeenCalled();}finally{fetcher.mockRestore();}
});
it('reprioritizes only queued jobs with versioning and audit, rejecting unsafe priority before SQL',async()=>{
 const query=jest.fn(async(sql:string,_parameters:unknown[]=[])=>sql.includes('FROM users')?[{status:'active'}]:[{version:4}]);
 const db={transaction:(fn:(em:unknown)=>unknown)=>fn({query})} as unknown as DataSource;
 const jobId='00000000-0000-4000-8000-000000000001';
 await expect(changeLocalAiControl(db,'fixture',{action:'priority',version:4,jobId,priority:11})).rejects.toThrow();expect(query).not.toHaveBeenCalled();
 await expect(changeLocalAiControl(db,'fixture',{action:'priority',version:4,jobId,priority:5})).resolves.toEqual({updated:true});
 expect(query.mock.calls[2][0]).toContain("status='QUEUED'");expect(query.mock.calls[2][1]).toEqual([jobId,5]);
 expect(JSON.parse(String(query.mock.calls[4][1]?.[1]))).toMatchObject({action:'priority',jobId,priority:5,previousVersion:4});expect(query).toHaveBeenCalledTimes(5);
});
