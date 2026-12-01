import {ConfigService}from'@nestjs/config';
import {AiExecutionService}from'./ai-execution.service';
describe('bounded synthetic provider burst qualification',()=>{
 it('limits concurrent dispatch, bounds queue admission and drains without leaking slots',async()=>{
  const service=new AiExecutionService(new ConfigService({AI_EXECUTION_CONCURRENCY:3,AI_EXECUTION_QUEUE_LIMIT:8}));
  const invocation={feature:'fixture',userId:null,resourceId:'fixture',resourceType:'fixture',promptVersion:'fixture-v1',request:{task:'fixture',systemPrompt:'Synthetic',input:{},schemaName:'fixture',validate:(x:unknown)=>x,modelOptions:{maxOutputTokens:10}}};
  const roots=await Promise.all(Array.from({length:20},()=>service.prepare({...invocation})));
  let active=0,peak=0,dispatched=0,release!:()=>void;
  const gate=new Promise<void>(resolve=>{release=resolve;});
  const operation=async()=>{active++;dispatched++;peak=Math.max(peak,active);try{await gate;return {data:{},provider:'fixture',model:'fixture',latencyMs:0,inputTokens:1,outputTokens:1};}finally{active--;}};
  const began=Date.now();
  const promises=roots.map(root=>service.attempt(root,{provider:'fixture',model:'fixture',phase:'initial'},invocation.request,operation));
  // Attach rejection handlers before opening the controlled provider gate.
  const result=Promise.allSettled(promises);await Promise.resolve();release();const outcomes=await result;
  const accepted=outcomes.filter(x=>x.status==='fulfilled').length,rejected=outcomes.length-accepted;
  expect(peak).toBe(3);expect(accepted).toBe(11);expect(rejected).toBe(9);expect(active).toBe(0);expect(dispatched).toBe(accepted);
  const next=await service.prepare({...invocation});await expect(service.attempt(next,{provider:'fixture',model:'fixture',phase:'initial'},invocation.request,operation)).resolves.toMatchObject({provider:'fixture'});
  process.stdout.write('AI_SYNTHETIC_BURST '+JSON.stringify({requests:20,accepted,rejected,peakConcurrent:peak,elapsedMs:Date.now()-began,realProviderCalls:0,scope:'Controlled fake provider and one process; no production throughput or latency SLA claim.'})+'\n');
 });
});
