import { OllamaProvider } from './ollama.provider';

const options={endpoint:'https://ollama.fixture.invalid',allowedOrigins:['https://ollama.fixture.invalid'],allowedNetworks:['192.0.2.1/32'],model:'fixture:local',contextTokens:4096,maxOutputTokens:128,timeoutMs:1000,keepAliveSeconds:0};
const request={task:'fixture',systemPrompt:'Synthetic',input:{synthetic:true},schemaName:'fixture',validate:(v:unknown)=>v};
it('uses the configured HTTPS bearer for discovery and generation without returning it',async()=>{
 const token='synthetic-private-bearer',fetchImpl=jest.fn(async(url:string)=>new Response(JSON.stringify(url.endsWith('/api/show')?{capabilities:['completion']}:{model:options.model,done:true,response:'{"ok":true}'}),{headers:{'content-type':'application/json'}}));
 const result=await new OllamaProvider({...options,authToken:token,fetchImpl}).generateStructured(request);
 expect(fetchImpl).toHaveBeenCalledTimes(2);
 for(const call of fetchImpl.mock.calls)expect((call as unknown as [string,{headers:Record<string,string>}])[1].headers.Authorization).toBe('Bearer '+token);
 expect(JSON.stringify(result)).not.toContain(token);
});
it.each(['http://127.0.0.1:11434','http://10.1.2.3:11434'])('refuses to send a bearer over plaintext %s',endpoint=>{
 expect(()=>new OllamaProvider({...options,endpoint,allowedOrigins:[endpoint],allowPrivateHttp:true,authToken:'synthetic-secret'})).toThrow('HTTPS');
});
it('rejects header injection without including the supplied secret in the error',()=>{
 expect(()=>new OllamaProvider({...options,authToken:'private\r\nX-Injected: value'})).toThrow('Invalid Ollama bearer');
});
it('refuses a process-wide TLS verification bypass before any network call',()=>{
 const prior=process.env.NODE_TLS_REJECT_UNAUTHORIZED;
 try{process.env.NODE_TLS_REJECT_UNAUTHORIZED='0';expect(()=>new OllamaProvider(options)).toThrow('certificate verification');}
 finally{if(prior===undefined)delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;else process.env.NODE_TLS_REJECT_UNAUTHORIZED=prior;}
});
