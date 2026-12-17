import { OllamaProvider } from './ollama.provider';
import { AiStructuredRequest } from '../ai-provider.interface';
const request: AiStructuredRequest<unknown> = { task:'fixture',systemPrompt:'Synthetic',input:{question:'fixture'},schemaName:'fixture',outputSchema:{type:'object'},validate:raw=>raw,modelOptions:{maxOutputTokens:64} };
const options = { endpoint:'http://127.0.0.1:11434',model:'fixture:small',timeoutMs:1000,contextTokens:4096,maxOutputTokens:128,keepAliveSeconds:30 };
const response=(data:unknown,status=200)=>new Response(JSON.stringify(data),{status,headers:{'content-type':'application/json'}});
const envelope={model:'fixture:small',response:'{"ok":true}',done:true,done_reason:'stop',prompt_eval_count:12,eval_count:5};
const fetcher=(value:unknown=envelope)=>jest.fn(async(url:string,_init?:unknown)=>response(url.endsWith('/api/show')?{capabilities:['completion']}:value));
describe('local Ollama structured provider',()=>{
 it.each(['https://ollama.com','http://192.168.1.2:11434','http://user:pass@localhost:11434','http://localhost:11434/path'])('rejects unsafe endpoint %s',endpoint=>{expect(()=>new OllamaProvider({...options,endpoint})).toThrow();});
 it('rejects cloud or missing models',()=>{expect(()=>new OllamaProvider({...options,model:'model:cloud'})).toThrow();expect(()=>new OllamaProvider({...options,model:''})).toThrow();});
 it('requires a string model at the runtime boundary and ignores inherited map properties',async()=>{
  expect(()=>new OllamaProvider({...options,model:undefined as unknown as string})).toThrow('explicit local');
  await expect(new OllamaProvider({...options,modelMap:{},fetchImpl:fetcher()}).generateStructured({...request,task:'toString'})).resolves.toMatchObject({model:options.model});
 });
 it('allows explicitly approved private container DNS without allowing public HTTP hostnames',()=>{
  expect(()=>new OllamaProvider({...options,endpoint:'http://ollama-runtime:11434',allowedOrigins:['http://ollama-runtime:11434'],allowPrivateHttp:true,allowedNetworks:['10.20.0.0/16']})).not.toThrow();
  expect(()=>new OllamaProvider({...options,endpoint:'http://ollama-runtime:11434',allowedOrigins:['http://ollama-runtime:11434'],allowPrivateHttp:true})).toThrow('OLLAMA_ALLOWED_NETWORKS_JSON');
  expect(()=>new OllamaProvider({...options,endpoint:'http://ollama-runtime:11434',allowedOrigins:['http://ollama-runtime:11434']})).toThrow();
  expect(()=>new OllamaProvider({...options,endpoint:'http://public.example:11434',allowedOrigins:['http://public.example:11434'],allowPrivateHttp:true})).toThrow();
 });
 it('freezes a mapped model for the entire attempt while sharing the provider transport',async()=>{
  const fetchImpl=jest.fn(async(url:string,init?:{body?:unknown})=>response(url.endsWith('/api/show')?{capabilities:['completion']}:{...envelope,model:JSON.parse(String(init?.body)).model}));
  const provider=new OllamaProvider({...options,modelMap:{'cv-analyst':'mapped:local','role-matcher':'other:local'},fetchImpl}),context={agentId:'cv-analyst',featureId:'cv-analysis'},bound=provider.forRequest('fixture',context);
  context.agentId='role-matcher';expect(bound.model).toBe('mapped:local');await expect(bound.generateStructured(request)).resolves.toMatchObject({model:'mapped:local',reportedModel:'mapped:local'});
 });
 it('accepts the canonical :latest tag without accepting a different model',async()=>{
  const p=new OllamaProvider({...options,model:'fixture',fetchImpl:fetcher({...envelope,model:'fixture:latest'})});
  await expect(p.generateStructured(request)).resolves.toMatchObject({model:'fixture',reportedModel:'fixture:latest'});
 });
 it('sends schema and resource caps and records actual usage',async()=>{const fetchImpl=fetcher(),observeUsage=jest.fn();await expect(new OllamaProvider({...options,fetchImpl}).generateStructured({...request,observeUsage})).resolves.toMatchObject({provider:'ollama',data:{ok:true},inputTokens:12,outputTokens:5});const call=fetchImpl.mock.calls.find(([url])=>url.endsWith('/api/generate'));expect(call).toBeDefined();const [url,init]=call!;expect(url).toBe('http://127.0.0.1:11434/api/generate');expect(JSON.parse((init as {body:string}).body)).toMatchObject({stream:false,format:request.outputSchema,keep_alive:30,options:{num_ctx:4096,num_predict:64}});expect((init as {headers:Record<string,string>}).headers).not.toHaveProperty('Authorization');expect(observeUsage).toHaveBeenCalledWith({actualModel:'fixture:small',inputTokens:12,outputTokens:5});});
 it.each([{...envelope,done:false},{...envelope,model:'other:model'},{...envelope,response:'not json'},{...envelope,done_reason:'length'}])('rejects incomplete or invalid output',async value=>{await expect(new OllamaProvider({...options,fetchImpl:fetcher(value)}).generateStructured(request)).rejects.toBeDefined();});
 it('never sends unsupported PDFs or excessive context',async()=>{const fetchImpl=jest.fn(),p=new OllamaProvider({...options,fetchImpl});await expect(p.generateStructured({...request,document:{mimeType:'application/pdf',data:Buffer.from('fixture')}})).rejects.toBeDefined();await expect(p.generateStructured({...request,input:{text:'x'.repeat(8000)}})).rejects.toBeDefined();expect(fetchImpl).not.toHaveBeenCalled();});
 it('propagates validation and cancellation',async()=>{const fetchImpl=fetcher(),controller=new AbortController();controller.abort();await expect(new OllamaProvider({...options,fetchImpl}).generateStructured(request,controller.signal)).rejects.toBeDefined();expect(fetchImpl).not.toHaveBeenCalled();await expect(new OllamaProvider({...options,fetchImpl}).generateStructured({...request,validate:()=>{throw Error('domain rejected');}})).rejects.toMatchObject({code:'AI_INVALID_RESPONSE',reason:'OLLAMA_SCHEMA_INVALID'});});
 it('does not expose error bodies or fall back to cloud',async()=>{const fetchImpl=jest.fn().mockResolvedValue(response({error:'synthetic-private-value'},503));await expect(new OllamaProvider({...options,fetchImpl}).generateStructured(request)).rejects.toThrow('Ollama request failed');expect(fetchImpl).toHaveBeenCalledTimes(1);});
});
