import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

/** Lightweight HTTP contract fixture. No Ollama installation, model, inference or external network. */
export async function ollamaProtocolFixture(){
 let mode='normal';
 const calls:Array<{path:string;model?:string;stream?:unknown;format?:unknown;hasImages:boolean;hasAuthorization:boolean}>=[];
 const timers=new Set<ReturnType<typeof setTimeout>>();
 const server=createServer(async(req,res)=>{
  const path=req.url??'';let text='';
  for await(const part of req){text+=String(part);if(Buffer.byteLength(text)>65536){res.writeHead(413).end();return;}}
  let body:Record<string,unknown>={};try{body=text?JSON.parse(text):{};}catch{res.writeHead(400).end();return;}
  calls.push({path,model:typeof body.model==='string'?body.model:undefined,stream:body.stream,format:body.format,hasImages:Array.isArray(body.images),hasAuthorization:!!req.headers.authorization});
  res.setHeader('content-type','application/json');
  if(path==='/api/tags'){res.end(JSON.stringify({models:[{name:'fixture:local',size:1}]}));return;}
  if(path==='/api/show'){res.end(JSON.stringify({capabilities:mode==='text-only'?['completion']:['completion','vision'],...(mode==='remote'?{remote_host:'https://forbidden.invalid'}:{})}));return;}
  if(path!=='/api/generate'){res.writeHead(404).end('{}');return;}
  if(mode==='rate'){res.writeHead(429).end('{"error":"PRIVATE_PROVIDER_CANARY"}');return;}
  if(mode==='unavailable'){res.writeHead(503).end('{"error":"PRIVATE_PROVIDER_CANARY"}');return;}
  if(mode==='redirect'){res.writeHead(307,{location:'/forbidden'}).end('{}');return;}
  if(mode==='cut'){res.writeHead(200);res.write('{');res.destroy();return;}
  if(mode==='malformed'){res.end('{broken');return;}
  const respond=()=>res.end(JSON.stringify({model:body.model,done:true,done_reason:'stop',response:mode==='invalid-output'?'not JSON':'{"ok":true}',prompt_eval_count:5,eval_count:3}));
  if(mode==='slow'){const timer=setTimeout(()=>{timers.delete(timer);respond();},400);timers.add(timer);return;}
  respond();
 });
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
 const endpoint='http://127.0.0.1:'+(server.address() as AddressInfo).port;
 return {endpoint,calls,setMode:(next:string)=>{mode=next;},close:async()=>{timers.forEach(clearTimeout);server.closeAllConnections();await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));}};
}
