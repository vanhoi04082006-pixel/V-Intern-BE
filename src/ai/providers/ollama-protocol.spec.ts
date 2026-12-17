import { ConfigService } from '@nestjs/config';
import { ollamaProtocolFixture } from '../../../test/fixtures/ollama-protocol';
import { OllamaProvider } from './ollama.provider';
import { OllamaAvailability } from './ollama-availability';
import { BUSINESS_AGENTS } from '../../agents/definitions/business-agents';

describe('Ollama real HTTP protocol fixture (no runtime/model)',()=>{
 let fixture:Awaited<ReturnType<typeof ollamaProtocolFixture>>;
 beforeEach(async()=>{fixture=await ollamaProtocolFixture();});
 afterEach(async()=>{await fixture.close();});
 const request={task:'fixture',systemPrompt:'Synthetic protocol qualification',input:{synthetic:true},schemaName:'Fixture',outputSchema:{type:'object',properties:{ok:{const:true}},required:['ok']},validate:(raw:unknown)=>{if(!raw||typeof raw!=='object'||(raw as {ok?:unknown}).ok!==true)throw Error('Invalid');return {ok:true};}};
 function provider(extra:Partial<ConstructorParameters<typeof OllamaProvider>[0]>={}){return new OllamaProvider({endpoint:fixture.endpoint,model:'fixture:local',timeoutMs:1000,contextTokens:4096,maxOutputTokens:128,keepAliveSeconds:0,...extra});}
 it('discovers capabilities and sends actual bounded structured HTTP requests without credentials',async()=>{
  const available=new OllamaAvailability(new ConfigService({AI_PROVIDER:'ollama',OLLAMA_BASE_URL:fixture.endpoint,OLLAMA_MODEL:'fixture:local'}));
  expect(await available.available()).toBe(true);
  const p=provider();expect(await p.inspectLocalModel('fixture:local')).toContain('vision');
  await expect(p.generateStructured(request)).resolves.toMatchObject({provider:'ollama',model:'fixture:local',data:{ok:true},inputTokens:5,outputTokens:3});
  expect(fixture.calls.map(call=>call.path)).toEqual(['/api/tags','/api/show','/api/generate']);
  expect(fixture.calls[2]).toMatchObject({stream:false,format:request.outputSchema,hasAuthorization:false});
 });
 it.each(['malformed','invalid-output','cut','redirect'])('rejects %s transport/response and never follows redirects or falls back',async mode=>{
  fixture.setMode(mode);await expect(provider().generateStructured(request)).rejects.toBeDefined();
  expect(fixture.calls.map(call=>call.path)).toEqual(['/api/show','/api/generate']);
 });
 it.each([['rate',429],['unavailable',503]] as const)('classifies %s and recovers the same adapter after endpoint recovery',async(mode,status)=>{
  const p=provider();fixture.setMode(mode);await expect(p.generateStructured(request)).rejects.toMatchObject({status,retryable:true});
  fixture.setMode('normal');await expect(p.generateStructured(request)).resolves.toMatchObject({data:{ok:true}});
 });
 it('bounds slow network work by timeout and supports parent cancellation',async()=>{
  fixture.setMode('slow');const p=provider({timeoutMs:100});
  await expect(p.generateStructured(request)).rejects.toMatchObject({code:'AI_PROVIDER_TIMEOUT'});
  const controller=new AbortController(),pending=provider().generateStructured(request,controller.signal);
  const timer=setTimeout(()=>controller.abort(),30);
  try{await expect(pending).rejects.toBeDefined();}finally{clearTimeout(timer);}
 });
 it('refuses remote aliases before sending prompts or documents',async()=>{
  fixture.setMode('remote');await expect(provider().generateStructured(request)).rejects.toThrow('must be local');
  expect(fixture.calls.map(call=>call.path)).toEqual(['/api/show']);
 });
 it('exercises vision gating over real HTTP with a bounded renderer fixture',async()=>{
  const renderPdf=jest.fn().mockResolvedValue(['synthetic-image']),pdf={executable:'E:/fixture/renderer.exe',storageRoot:'E:/fixture',maxPages:1,maxBytes:1024,scalePixels:256,timeoutMs:1000};
  const document={mimeType:'application/pdf' as const,data:Buffer.from('fixture'),pageCount:1};
  fixture.setMode('text-only');await expect(provider({pdf,renderPdf}).generateStructured({...request,document})).rejects.toThrow('does not support');expect(renderPdf).not.toHaveBeenCalled();
  fixture.setMode('normal');await expect(provider({pdf,renderPdf}).generateStructured({...request,document})).resolves.toMatchObject({data:{ok:true}});
  expect(fixture.calls.at(-1)?.hasImages).toBe(true);
 });
 it('routes all 12 Agents and CV screening by configuration over the same HTTP adapter',async()=>{
  const agents=[...BUSINESS_AGENTS.map(a=>a.id),'knowledge-assistant','cv-quality-screening'];
  const p=provider({modelMap:Object.fromEntries(agents.map(agent=>[agent,'fixture:local']))});
  for(const agentId of agents)await expect(p.forRequest(request.task,{agentId,featureId:agentId}).generateStructured(request)).resolves.toMatchObject({provider:'ollama',model:'fixture:local'});
  expect(fixture.calls.filter(call=>call.path==='/api/generate')).toHaveLength(13);
 });
 it('fails when the endpoint is absent and recovers after a new fixture is configured',async()=>{
  const endpoint=fixture.endpoint;await fixture.close();
  fixture=await ollamaProtocolFixture();
  await expect(new OllamaProvider({endpoint,model:'fixture:local',timeoutMs:100,contextTokens:1024,maxOutputTokens:64,keepAliveSeconds:0}).generateStructured(request)).rejects.toBeDefined();
  await expect(provider().generateStructured(request)).resolves.toMatchObject({data:{ok:true}});
 });
});
