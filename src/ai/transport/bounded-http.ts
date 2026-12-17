import { AiInvalidResponseError,AiProviderError } from '../ai-errors';
import { withTimeout } from '../ai-retry';
import type { AiFetchLike } from '../ai-provider.interface';

import {AI_REQUEST_BYTES,AI_RESPONSE_BYTES,AI_ERROR_BYTES} from './http-limits';
export {AI_REQUEST_BYTES,AI_RESPONSE_BYTES,AI_ERROR_BYTES} from './http-limits';
export function boundedRequestBody(value:unknown):string{
 const text=JSON.stringify(value);
 if(Buffer.byteLength(text,'utf8')>AI_REQUEST_BYTES)throw new AiProviderError('request','AI request exceeds its payload limit.',{retryable:false});
 return text;
}
async function read<T>(operation:Promise<T>,signal:AbortSignal,cancel:()=>void):Promise<T>{
 signal.throwIfAborted();let listener:(()=>void)|undefined;
 try{return await Promise.race([operation,new Promise<never>((_resolve,reject)=>{listener=()=>{cancel();reject(signal.reason);};signal.addEventListener('abort',listener,{once:true});if(signal.aborted)listener();})]);}
 finally{if(listener)signal.removeEventListener('abort',listener);}
}
/** Counts actual decoded stream bytes; Content-Length is supplementary, never trusted as the only bound. */
export async function boundedResponseText(response:Pick<Response,'body'|'headers'>,signal:AbortSignal,success:boolean):Promise<string>{
 const limit=success?AI_RESPONSE_BYTES:AI_ERROR_BYTES,reader=response.body?.getReader();
 if(!reader)throw new AiInvalidResponseError('AI_HTTP_EMPTY_BODY',false);
 const cancel=()=>{void reader.cancel().catch(()=>undefined);};
 let completed=false,bodyComplete=false;
 const invalid=(code:string):never=>{throw new AiInvalidResponseError(code,bodyComplete);};
 try{
  const type=response.headers.get('content-type');
  if(success&&(!type||!/^application\/(?:[a-z0-9.+_-]+\+)?json(?:\s*;|$)/i.test(type)))invalid('AI_HTTP_CONTENT_TYPE_INVALID');
  const rawLength=response.headers.get('content-length');let declared:number|null=null;
  if(rawLength!==null){if(!/^\d+$/.test(rawLength)||!Number.isSafeInteger(Number(rawLength)))invalid('AI_HTTP_CONTENT_LENGTH_INVALID');declared=Number(rawLength);if(declared>limit)invalid('AI_HTTP_RESPONSE_TOO_LARGE');}
  let bytes=0,text='';const decoder=new TextDecoder('utf-8',{fatal:true});
  for(;;){const chunk=await read(reader.read(),signal,cancel);if(chunk.done){bodyComplete=true;break;}bytes+=chunk.value.byteLength;if(bytes>limit)invalid('AI_HTTP_RESPONSE_TOO_LARGE');try{text+=decoder.decode(chunk.value,{stream:true});}catch{invalid('AI_HTTP_UTF8_INVALID');}}
  try{text+=decoder.decode();}catch{invalid('AI_HTTP_UTF8_INVALID');}
  const encoding=response.headers.get('content-encoding');
  if(declared!==null&&(!encoding||encoding==='identity')&&declared!==bytes)invalid('AI_HTTP_CONTENT_LENGTH_MISMATCH');
  signal.throwIfAborted();completed=true;return text;
 }finally{
  if(!completed)cancel();
  reader.releaseLock();
 }
}
export async function boundedHttp(fetcher:AiFetchLike,url:string,init:{method:string;headers:Record<string,string>;body:string},timeoutMs:number,parent?:AbortSignal){
 if(Buffer.byteLength(init.body,'utf8')>AI_REQUEST_BYTES)throw new AiProviderError('request','AI request exceeds its payload limit.',{retryable:false});
 return withTimeout(async signal=>{
  const pending=fetcher(url,{...init,signal});
  // Even a custom fetcher that ignores cancellation must not retain its late body.
  void pending.then(response=>{if(signal.aborted)void response.body?.cancel().catch(()=>undefined);},()=>undefined);
  const response=await read(pending,signal,()=>undefined);
  const text=await boundedResponseText(response,signal,response.ok);
  return {status:response.status,ok:response.ok,text};
 },timeoutMs,parent);
}
