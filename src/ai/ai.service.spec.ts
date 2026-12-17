import { ConfigService } from '@nestjs/config';
import type { DataSource, Repository } from 'typeorm';
import type { BusinessAgentEngine } from '../agents/runtime/business-agent-engine';
import type { AiProvider } from './ai-provider.interface';
import type { AiRuntimeService } from './ai-runtime.service';
import { AiService } from './ai.service';
import type { AiRun } from './entities/ai-run.entity';
import {AiExecutionService} from './execution/ai-execution.service';
import { OllamaProvider } from './providers/ollama.provider';

describe('AiService', () => {
  it('records a failed run and never dispatches when its durable domain correlation callback cannot commit',async()=>{
    const observer=jest.fn().mockRejectedValue(Error('PRIVATE_SQL_CANARY')),update=jest.fn().mockResolvedValue({affected:1});
    const provider:AiProvider={name:'fixture',model:'fixture',generateStructured:jest.fn()};
    const db={transaction:async(work:(em:object)=>Promise<unknown>)=>work({create:jest.fn(),save:async()=>({id:'observed-run'})})}as unknown as DataSource;
    const ai=new AiService({update}as unknown as Repository<AiRun>,db,new ConfigService(),provider,{}as AiRuntimeService,{}as BusinessAgentEngine);
    await expect(ai.generateStructuredWithRun({feature:'unit.correlation',userId:null,resourceType:'unit',resourceId:'fixture',promptVersion:'v1',onRunPersisted:observer,request:{task:'fixture',systemPrompt:'Synthetic only.',input:{},schemaName:'fixture',validate:raw=>raw}})).rejects.toThrow('PRIVATE_SQL_CANARY');
    expect(observer).toHaveBeenCalledWith('observed-run');expect(provider.generateStructured).not.toHaveBeenCalled();
    expect(update).toHaveBeenCalledWith({id:'observed-run',status:'running'},expect.objectContaining({status:'failed',errorCode:expect.any(String)}));
    expect(JSON.stringify(update.mock.calls)).not.toContain('PRIVATE_SQL_CANARY');
  });
  it('quotes and records the workload-mapped Ollama model before dispatch, rather than the default model',async()=>{
    const config=new ConfigService({AI_EXECUTION_MODE:'off'}),execution=new AiExecutionService(config),attempt=jest.spyOn(execution,'attempt'),create=jest.fn((_entity:unknown,value:Record<string,unknown>)=>value);
    const runs={update:jest.fn(),findOneOrFail:jest.fn().mockResolvedValue({id:'synthetic-mapped-run',status:'succeeded'})} as unknown as Repository<AiRun>;
    const db={transaction:async(work:(em:object)=>Promise<unknown>)=>work({create,save:async(value:object)=>({...value,id:'synthetic-mapped-run'})})} as unknown as DataSource;
    const fetchImpl=jest.fn(async(url:string,init?:{body?:unknown})=>new Response(JSON.stringify(url.endsWith('/api/show')?{capabilities:['completion']}:{model:JSON.parse(String(init?.body)).model,done:true,response:'{"ok":true}',prompt_eval_count:5,eval_count:3}),{headers:{'content-type':'application/json'}}));
    const provider=new OllamaProvider({endpoint:'http://127.0.0.1:11434',model:'default:local',modelMap:{'cv-quality-screening':'mapped:local'},contextTokens:4096,maxOutputTokens:128,timeoutMs:1000,keepAliveSeconds:0,fetchImpl});
    const ai=new AiService(runs,db,config,provider,{} as AiRuntimeService,{} as BusinessAgentEngine,execution);
    const outcome=await ai.generateStructuredWithRun({feature:'cv-quality-screening',userId:null,resourceType:'unit',resourceId:'synthetic',promptVersion:'fixture-v1',maxRetries:0,request:{task:'fixture',systemPrompt:'Synthetic fixture only',input:{},schemaName:'fixture',validate:value=>value}});
    expect(outcome.result.model).toBe('mapped:local');expect(create.mock.calls[0][1]).toMatchObject({provider:'ollama',model:'mapped:local'});expect(attempt.mock.calls[0][1]).toMatchObject({provider:'ollama',model:'mapped:local'});
  });
  it('propagates a later graph cancellation through an existing envelope into a direct provider attempt',async()=>{
    const config=new ConfigService(),execution=new AiExecutionService(config),controller=new AbortController();
    const params={feature:'unit.fixture',userId:null,resourceType:'unit',resourceId:'fixture',promptVersion:'fixture-v1',request:{task:'fixture',schemaName:'fixture',systemPrompt:'Synthetic.',input:{},validate:(raw:unknown)=>raw}};
    const root=await execution.prepare(params);let started!:()=>void;const reached=new Promise<void>(resolve=>{started=resolve;});
    const provider:AiProvider={name:'fixture',model:'fixture',generateStructured:jest.fn(async(_request,signal)=>{started();return new Promise((_resolve,reject)=>{signal!.addEventListener('abort',()=>reject(signal!.reason),{once:true});});})};
    const runs={update:jest.fn(),findOneOrFail:jest.fn()}as unknown as Repository<AiRun>;
    const db={transaction:async(work:(em:object)=>Promise<unknown>)=>work({create:jest.fn(),save:async()=>({id:'synthetic'})})}as unknown as DataSource;
    const ai=new AiService(runs,db,config,provider,{}as AiRuntimeService,{}as BusinessAgentEngine,execution);
    const result=ai.generateStructuredWithRun({...params,execution:root,signal:controller.signal});
    const rejected=expect(result).rejects.toThrow('Synthetic child cancellation');await reached;controller.abort(Error('Synthetic child cancellation'));await rejected;
    expect(runs.findOneOrFail).not.toHaveBeenCalled();
  });
  it('discards a late provider result after the worker reconciles the run', async () => {
    const runId = 'interrupted-ai-run';
    const update = jest.fn().mockResolvedValue({ affected: 0 });
    const ledger = {
      update,
      findOneOrFail: jest.fn().mockResolvedValue({ id: runId, status: 'failed' }),
    } as unknown as Repository<AiRun>;
    const database = {
      transaction: async (operation: (manager: object) => Promise<unknown>) => operation({
        create: jest.fn(),
        save: jest.fn().mockResolvedValue({ id: runId }),
      }),
    } as unknown as DataSource;
    const provider: AiProvider = {
      name: 'fixture',
      model: 'fixture',
      generateStructured: jest.fn().mockResolvedValue({
        data: { late: true },
        model: 'fixture',
        latencyMs: 5,
        inputTokens: 2,
        outputTokens: 1,
      }),
    };
    const ai = new AiService(ledger, database, new ConfigService(), provider,
      {} as AiRuntimeService, {} as BusinessAgentEngine);

    await expect(ai.generateStructuredWithRun({
      feature: 'unit.fixture',
      userId: null,
      resourceType: 'unit_fixture',
      resourceId: 'fixture-id',
      promptVersion: 'fixture-v1',
      request: { task: 'fixture', schemaName: 'fixture', systemPrompt: '', input: {}, validate: value => value },
    })).rejects.toMatchObject({ code: 'AI_RUN_INTERRUPTED' });
    expect(update).toHaveBeenCalledTimes(2);
    for (const [filter] of update.mock.calls) {
      expect(filter).toEqual({ id: runId, status: 'running' });
    }
  });
});
