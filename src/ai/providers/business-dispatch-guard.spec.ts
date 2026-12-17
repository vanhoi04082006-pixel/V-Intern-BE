import { OllamaProvider } from './ollama.provider';
import { GeminiProvider } from './gemini.provider';
import { ShopAiKeyProvider } from './shopaikey.provider';
import type { AiStructuredRequest } from '../ai-provider.interface';
import type { SqlLocalAdmission } from '../execution/sql-local-admission';

const request:AiStructuredRequest<unknown>&{beforeDispatch:()=>Promise<void>}={task:'fixture',systemPrompt:'Synthetic only',input:{},schemaName:'fixture',validate:raw=>raw,beforeDispatch:async()=>undefined};
it('rechecks business authority after Ollama admission wait and refuses stale payload dispatch',async()=>{
 let allowed=true;const beforeDispatch=jest.fn(async()=>{if(!allowed)throw Error('BUSINESS_CONTEXT_CHANGED');});
 const fetchImpl=jest.fn(async(_url:string)=>new Response(JSON.stringify({capabilities:['completion']}),{status:200,headers:{'content-type':'application/json'}}));
 const dispatch=jest.fn(async()=>undefined);
 const admission={run:async(_input:unknown,_signal:unknown,operation:(signal:AbortSignal,dispatch:()=>Promise<void>)=>Promise<unknown>)=>{
  allowed=false;return operation(new AbortController().signal,dispatch);
 }} as unknown as SqlLocalAdmission;
 const provider=new OllamaProvider({endpoint:'http://127.0.0.1:11434',model:'fixture:local',timeoutMs:1000,contextTokens:4096,maxOutputTokens:128,keepAliveSeconds:0,fetchImpl},admission);
 await expect(provider.generateStructured({...request,beforeDispatch})).rejects.toThrow('BUSINESS_CONTEXT_CHANGED');
 expect(beforeDispatch).toHaveBeenCalledTimes(1);expect(dispatch).not.toHaveBeenCalled();
 expect(fetchImpl).toHaveBeenCalledTimes(1);expect(fetchImpl.mock.calls[0][0]).toMatch(/\/api\/show$/);
});
it('guards every Ollama retry and never serializes the trusted hook',async()=>{
 const beforeDispatch=jest.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(Error('BUSINESS_CONTEXT_CHANGED'));
 const bodies:string[]=[];const fetchImpl=jest.fn(async(url:string,init:{body:string})=>{
  bodies.push(init.body);return new Response(JSON.stringify(url.endsWith('/api/show')?{capabilities:['completion']}:{model:'fixture:local',done:true,response:'{}'}),{status:200,headers:{'content-type':'application/json'}});
 });
 const provider=new OllamaProvider({endpoint:'http://127.0.0.1:11434',model:'fixture:local',timeoutMs:1000,contextTokens:4096,maxOutputTokens:128,keepAliveSeconds:0,fetchImpl});
 await provider.generateStructured({...request,beforeDispatch});
 await expect(provider.generateStructured({...request,beforeDispatch})).rejects.toThrow('BUSINESS_CONTEXT_CHANGED');
 expect(fetchImpl.mock.calls.filter(([url])=>url.endsWith('/api/generate'))).toHaveLength(1);
 expect(bodies.join('')).not.toContain('beforeDispatch');
});
it('blocks Gemini and ShopAIKey transport when the business guard rejects',async()=>{
 const transport=jest.fn(),beforeDispatch=jest.fn(async()=>{throw Error('BUSINESS_CONTEXT_CHANGED');});
 const gemini=new GeminiProvider({apiKey:'fixture-key',model:'fixture-model',timeoutMs:1000,fetchImpl:transport});
 const shop=new ShopAiKeyProvider('fixture-key','fixture-model',1000,transport);
 await expect(gemini.generateStructured({...request,beforeDispatch})).rejects.toThrow('BUSINESS_CONTEXT_CHANGED');
 await expect(shop.generateStructured({...request,beforeDispatch})).rejects.toThrow('BUSINESS_CONTEXT_CHANGED');
 expect(beforeDispatch).toHaveBeenCalledTimes(2);expect(transport).not.toHaveBeenCalled();
});
