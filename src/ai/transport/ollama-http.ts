import {request as httpRequest} from 'node:http';
import {request as httpsRequest} from 'node:https';
import {Readable} from 'node:stream';
import type {IncomingMessage} from 'node:http';
import type {RequestOptions} from 'node:https';
import {AI_REQUEST_BYTES} from './http-limits';
import {AiEndpointDeniedError,AiProviderError} from '../ai-errors';
import {ollamaNetwork,type OllamaResolver} from './ollama-network';

type Init={method?:string;headers?:Record<string,string>;body?:string;signal:AbortSignal};
const ollamaRoutes = { GET: ['/api/tags','/api/ps'], POST: ['/api/show','/api/generate'] };
/** Exact-origin, connection-time DNS validation; no redirects, proxy or cookie jar. */
export function createOllamaHttp(endpoint:string,networks:unknown=[],resolver?:OllamaResolver,routes:Readonly<Record<string,readonly string[]>>=ollamaRoutes){
 const boundary=ollamaNetwork(endpoint,networks,resolver);
 return (url:string,init:Init):Promise<Pick<Response,'status'|'ok'|'headers'|'body'>>=>{
  const target=new URL(url),method=init.method??'GET',allowed=routes[method]??[];
  if(target.origin!==boundary.origin||target.username||target.password||target.search||target.hash||!allowed.includes(target.pathname))return Promise.reject(new AiEndpointDeniedError('Invalid Ollama transport route.'));
  if(process.env.NODE_TLS_REJECT_UNAUTHORIZED==='0')return Promise.reject(new AiEndpointDeniedError('Ollama TLS verification must remain enabled.'));
  if(init.body!==undefined&&Buffer.byteLength(init.body,'utf8')>AI_REQUEST_BYTES)return Promise.reject(new AiEndpointDeniedError('AI request exceeds its payload limit.'));
  return new Promise((resolve,reject)=>{
   let incoming:IncomingMessage|undefined;
   const send=target.protocol==='https:'?httpsRequest:httpRequest;
   const options:RequestOptions={method,agent:false,rejectUnauthorized:true,headers:{...init.headers,'Accept-Encoding':'identity'},signal:init.signal,lookup:(hostname,options,callback)=>{
    if(init.signal.aborted){callback(Error('Ollama request was cancelled.'),'');return;}
    boundary.lookup(hostname,options,(error,address,family)=>{if(init.signal.aborted)callback(Error('Ollama request was cancelled.'),'');else callback(error,address,family);});
   }};
   const request=send(target,options);
   const abort=()=>{request.destroy();incoming?.destroy();},cleanup=()=>init.signal.removeEventListener('abort',abort);
   init.signal.addEventListener('abort',abort,{once:true});if(init.signal.aborted)abort();
   request.once('error',error=>{cleanup();reject(error);});request.once('close',()=>{if(!incoming)cleanup();});
   request.once('response',response=>{
    incoming=response;response.once('close',cleanup);
    if(init.signal.aborted){abort();reject(init.signal.reason);return;}
    const encoding=response.headers['content-encoding'];
    if(encoding&&encoding!=='identity'){response.destroy();reject(new AiProviderError('request','Ollama response encoding is unsupported before completion.',{retryable:false}));return;}
    const headers=new Headers();for(const name of ['content-type','content-length','content-encoding']){const value=response.headers[name];if(typeof value==='string')headers.set(name,value);}
    const status=response.statusCode??502;
    resolve({status,ok:status>=200&&status<300,headers,body:Readable.toWeb(response) as ReadableStream<Uint8Array>});
   });
   request.end(init.body);
  });
 };
}
