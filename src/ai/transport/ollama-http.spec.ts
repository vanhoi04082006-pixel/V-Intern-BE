import {createServer,type IncomingMessage,type ServerResponse} from 'node:http';
import type {Socket} from 'node:net';
import {setTimeout as delay} from 'node:timers/promises';
import {createOllamaHttp} from './ollama-http';
import {boundedResponseText} from './bounded-http';
async function fixture(handler:(request:IncomingMessage,response:ServerResponse)=>void){
 const sockets=new Set<Socket>();let calls=0;
 const server=createServer((request,response)=>{calls++;handler(request,response);});server.on('connection',socket=>{sockets.add(socket);socket.once('close',()=>sockets.delete(socket));});
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));const address=server.address();if(!address||typeof address==='string')throw Error('Loopback fixture required');
 return {endpoint:'http://model-fixture:'+address.port,calls:()=>calls,sockets,close:async()=>{server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));}};
}
it('uses the checked DNS address at connect time while preserving the configured Host and identity encoding',async()=>{
 let host:string|undefined,encoding:string|undefined;const f=await fixture((req,res)=>{host=req.headers.host;encoding=req.headers['accept-encoding'];res.setHeader('content-type','application/json');res.end('{"ok":true}');});
 const resolver=jest.fn(async()=>[{address:'127.0.0.1',family:4}]);
 try{const signal=AbortSignal.timeout(1000),fetcher=createOllamaHttp(f.endpoint,['127.0.0.1/32'],resolver),response=await fetcher(f.endpoint+'/api/tags',{signal});expect(await boundedResponseText(response,signal,true)).toBe('{"ok":true}');expect(resolver).toHaveBeenCalledTimes(1);expect(host).toBe(new URL(f.endpoint).host);expect(encoding).toBe('identity');expect(f.calls()).toBe(1);}finally{await f.close();}
});
it('refuses a rebound address on the next socket before sending any additional request',async()=>{
 const f=await fixture((_req,res)=>{res.setHeader('content-type','application/json');res.end('{}');});let address='127.0.0.1';
 try{const signal=AbortSignal.timeout(1000),fetcher=createOllamaHttp(f.endpoint,['127.0.0.1/32'],async()=>[{address,family:4}]);const response=await fetcher(f.endpoint+'/api/tags',{signal});await boundedResponseText(response,signal,true);address='169.254.169.254';await expect(fetcher(f.endpoint+'/api/tags',{signal})).rejects.toMatchObject({code:'AI_ENDPOINT_DENIED',retryable:false});expect(f.calls()).toBe(1);}finally{await f.close();}
});
it('never follows a redirect and refuses other origins or unsupported API routes',async()=>{
 const f=await fixture((_req,res)=>{res.writeHead(302,{'location':'/api/ps','content-type':'application/json'});res.end('{}');});
 try{const signal=AbortSignal.timeout(1000),fetcher=createOllamaHttp(f.endpoint,['127.0.0.1/32'],async()=>[{address:'127.0.0.1',family:4}]);const response=await fetcher(f.endpoint+'/api/tags',{signal});expect(response.status).toBe(302);await boundedResponseText(response,signal,false);for(const route of ['http://127.0.0.1:1/api/tags',f.endpoint+'/admin',f.endpoint+'/api/tags?secret=x'])await expect(fetcher(route,{signal})).rejects.toThrow('route');expect(f.calls()).toBe(1);}finally{await f.close();}
});
it('cancels DNS wait without opening a late connection',async()=>{
 const f=await fixture((_req,res)=>res.end('{}')),controller=new AbortController();
 try{const fetcher=createOllamaHttp(f.endpoint,['127.0.0.1/32'],async()=>{await delay(50);return [{address:'127.0.0.1',family:4}];}),pending=fetcher(f.endpoint+'/api/tags',{signal:controller.signal});controller.abort();await expect(pending).rejects.toBeDefined();await delay(80);expect(f.calls()).toBe(0);expect(f.sockets.size).toBe(0);}finally{await f.close();}
});
it('destroys the response socket when cancelled after headers while the body is stalled',async()=>{
 const f=await fixture((_req,res)=>{res.writeHead(200,{'content-type':'application/json'});res.write('{');}),controller=new AbortController();
 try{const fetcher=createOllamaHttp(f.endpoint,['127.0.0.1/32'],async()=>[{address:'127.0.0.1',family:4}]),response=await fetcher(f.endpoint+'/api/tags',{signal:controller.signal});controller.abort();await expect(boundedResponseText(response,controller.signal,true)).rejects.toBeDefined();for(let i=0;i<40&&f.sockets.size;i++)await delay(5);expect(f.sockets.size).toBe(0);}finally{await f.close();}
});
it('rejects content encodings that the bounded transport does not decode',async()=>{
 const f=await fixture((_req,res)=>{res.writeHead(200,{'content-type':'application/json','content-encoding':'gzip'});res.end('{}');});
  try{const fetcher=createOllamaHttp(f.endpoint,['127.0.0.1/32'],async()=>[{address:'127.0.0.1',family:4}]);await expect(fetcher(f.endpoint+'/api/tags',{signal:AbortSignal.timeout(1000)})).rejects.toMatchObject({kind:'request',status:null,retryable:false});}finally{await f.close();}
});
