import { ConfigService } from '@nestjs/config';
import { MockAiProvider } from './mock.provider';
import { AiExecutionEnvelope } from '../execution/execution-contracts';
const setup={NODE_ENV:'development',DB_NAME:'VIntern_Sandbox_Test',AI_MOCK_ENABLED:'true',AI_MOCK_RESPONSES_JSON:'{"fixture":{"ok":true}}'};
const request={task:'fixture',systemPrompt:'synthetic',input:{},schemaName:'fixture',validate:(raw:unknown)=>raw};
it.each([{NODE_ENV:'production'},{DB_NAME:'VIntern_M2_BROWSER'},{AI_MOCK_ENABLED:'false'}])('forbids mock outside explicitly opted-in synthetic DB: %j',extra=>{expect(()=>new MockAiProvider(new ConfigService({...setup,...extra}))).toThrow();});
it('labels synthetic usage and does not fabricate token counts',async()=>{await expect(new MockAiProvider(new ConfigService(setup)).generateStructured(request)).resolves.toMatchObject({provider:'mock',simulated:true,inputTokens:null,outputTokens:null,data:{ok:true}});});
it('simulates transient failure, timeout and cancellation through the same contract',async()=>{
 const provider=new MockAiProvider(new ConfigService({...setup,AI_MOCK_FAILURES_BEFORE_SUCCESS:1}));await expect(provider.generateStructured(request)).rejects.toMatchObject({retryable:true});await expect(provider.generateStructured(request)).resolves.toMatchObject({simulated:true});
 await expect(new MockAiProvider(new ConfigService({...setup,AI_MOCK_SCENARIO:'timeout'})).generateStructured(request)).rejects.toMatchObject({code:'AI_PROVIDER_TIMEOUT'});
 const c=new AbortController();c.abort();await expect(provider.generateStructured(request,c.signal)).rejects.toBeDefined();
});
it('does not invent payloads for an unconfigured task or bypass domain validation',async()=>{
 const provider=new MockAiProvider(new ConfigService(setup));await expect(provider.generateStructured({...request,task:'unknown'})).rejects.toThrow('No synthetic fixture');await expect(provider.generateStructured({...request,validate:()=>{throw Error('domain rejected');}})).rejects.toMatchObject({code:'AI_INVALID_RESPONSE',reason:'MOCK_SCHEMA_INVALID'});
});
it('keeps the requested failure count deterministic across concurrent synthetic calls',async()=>{
 const provider=new MockAiProvider(new ConfigService({...setup,AI_MOCK_FAILURES_BEFORE_SUCCESS:1,AI_MOCK_LATENCY_MS:5}));
 const results=await Promise.allSettled([provider.generateStructured(request),provider.generateStructured(request)]);
 expect(results.filter(r=>r.status==='rejected')).toHaveLength(1);expect(results.filter(r=>r.status==='fulfilled')).toHaveLength(1);
});
it('isolates agent-qualified fixtures and indexes explicit graph sequences by prepared observations, not global call order',async()=>{
 const provider=new MockAiProvider(new ConfigService({...setup,AI_MOCK_RESPONSES_JSON:JSON.stringify({'cv-analyst:fixture':{$mockSequence:[{action:'tool'},{action:'final'}]},'role-matcher:fixture':{role:'synthetic'}})}));
 const cv={...request,execution:{mode:'off' as const,root:{agentId:'cv-analyst',featureId:'cv-analysis'} as AiExecutionEnvelope,attempt:jest.fn()}};
 const initial=await Promise.all([provider.generateStructured(cv),provider.generateStructured(cv)]);expect(initial.map(r=>r.data)).toEqual([{action:'tool'},{action:'tool'}]);
 await expect(provider.generateStructured({...cv,input:{observations:[{synthetic:true}]}})).resolves.toMatchObject({data:{action:'final'},simulated:true});
 await expect(provider.generateStructured({...cv,input:{observations:[{},{}]}})).rejects.toThrow('sequence exhausted');
 await expect(provider.generateStructured({...cv,execution:{...cv.execution,root:{agentId:'role-matcher'} as AiExecutionEnvelope}})).resolves.toMatchObject({data:{role:'synthetic'}});
});
