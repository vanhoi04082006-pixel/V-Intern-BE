import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { SqlLocalAdmission } from './sql-local-admission';
import {AiEndpointDeniedError,AiProviderError} from '../ai-errors';
it('requires operator concurrency limits instead of inventing inference capacity',()=>{
 expect(()=>new SqlLocalAdmission({} as DataSource,new ConfigService())).toThrow('OLLAMA_GLOBAL_CONCURRENCY');
 expect(()=>new SqlLocalAdmission({} as DataSource,new ConfigService({OLLAMA_GLOBAL_CONCURRENCY:0}))).toThrow();
});
it('rejects admission before SQL when caller is already cancelled',async()=>{
 const query=jest.fn(),transaction=jest.fn(),svc=new SqlLocalAdmission({query,transaction} as unknown as DataSource,new ConfigService({OLLAMA_GLOBAL_CONCURRENCY:1,OLLAMA_MODEL_CONCURRENCY:1,OLLAMA_FEATURE_CONCURRENCY:1,OLLAMA_QUEUE_LIMIT:10,OLLAMA_ADMISSION_TIMEOUT_MS:1000})),controller=new AbortController();controller.abort();
 await expect(svc.run({requestId:null,actorId:null,feature:'fixture',model:'fixture',priority:0},controller.signal,async()=>({}))).rejects.toBeDefined();expect(transaction).not.toHaveBeenCalled();
});
it('rejects unsafe lease and heartbeat combinations before acquiring SQL resources',()=>{
 const base={OLLAMA_GLOBAL_CONCURRENCY:1,OLLAMA_MODEL_CONCURRENCY:1,OLLAMA_FEATURE_CONCURRENCY:1,OLLAMA_QUEUE_LIMIT:10,OLLAMA_ADMISSION_TIMEOUT_MS:1000};
 for(const timing of [{OLLAMA_LEASE_MS:100},{OLLAMA_HEARTBEAT_MS:10000},{OLLAMA_QUEUE_POLL_MS:0},{OLLAMA_RECOVERY_INTERVAL_MS:'NaN'}])expect(()=>new SqlLocalAdmission({} as DataSource,new ConfigService({...base,...timing}))).toThrow();
});
it.each([[new AiEndpointDeniedError(),false,'AI_ENDPOINT_DENIED'],[new AiProviderError('network','Synthetic ambiguous network failure'),true,'AI_PROVIDER_UNAVAILABLE']] as const)('releases capacity only for proven endpoint policy rejection and preserves ambiguous transport holds',async(error,uncertain,code)=>{
 const service=new SqlLocalAdmission({} as DataSource,new ConfigService({OLLAMA_GLOBAL_CONCURRENCY:1,OLLAMA_MODEL_CONCURRENCY:1,OLLAMA_FEATURE_CONCURRENCY:1,OLLAMA_QUEUE_LIMIT:10,OLLAMA_ADMISSION_TIMEOUT_MS:1000}));
 jest.spyOn(service,'enqueue').mockResolvedValue(undefined);jest.spyOn(service,'claim').mockResolvedValue(true);jest.spyOn(service,'dispatch').mockResolvedValue(undefined);const finish=jest.spyOn(service,'finish').mockResolvedValue(undefined);
 await expect(service.run({requestId:null,actorId:null,feature:'fixture',model:'fixture',priority:0},undefined,async(_signal,dispatch)=>{await dispatch();throw error;})).rejects.toBe(error);
 expect(finish).toHaveBeenCalledWith(expect.any(Object),'FAILED',uncertain,code);expect(finish).toHaveBeenCalledTimes(1);
});
