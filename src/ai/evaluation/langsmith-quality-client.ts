import { Client } from 'langsmith';
import { boundedResponseText } from '../transport/bounded-http';

const endpoint='https://api.smith.langchain.com';
/** Dedicated opt-in synthetic evaluation transport; no model calls or production trace export. */
export function qualityLangsmithClient(key:string,fetchImplementation:typeof fetch=fetch){
 if(!key||key.length>1000||/[\r\n]/.test(key)||process.env.NODE_TLS_REJECT_UNAUTHORIZED==='0')throw Error('Quality export requires a credential and verified TLS');
 const safeFetch:typeof fetch=async(url,options)=>{
  try{
   const address=new URL(String(url)),method=options?.method??'GET';
   const singleDatasetRead=method==='GET'&&/^\/datasets\/[a-f0-9-]{36}$/i.test(address.pathname)&&address.search==='?limit=1';
   const permitted=address.origin===endpoint&&!address.username&&!address.password&&(!address.search||singleDatasetRead)&&!address.hash&&(
    method==='GET'&&(address.pathname==='/info'||/^\/(examples|datasets)\/[a-f0-9-]{36}$/i.test(address.pathname))||
    method==='POST'&&(['/datasets','/sessions','/runs','/feedback'].includes(address.pathname)||/^\/v1\/platform\/datasets\/[a-f0-9-]{36}\/examples$/i.test(address.pathname)));
   if(!permitted)throw Error('Forbidden quality export destination');
   let bytes=0,parts=0;
   if(typeof options?.body==='string')bytes=Buffer.byteLength(options.body);
   else if(options?.body instanceof Uint8Array)bytes=options.body.byteLength;
   else if(options?.body instanceof FormData){for(const [name,value]of options.body.entries()){parts++;bytes+=Buffer.byteLength(name)+(typeof value==='string'?Buffer.byteLength(value):value.size);}}
   else if(options?.body)throw Error('Unsupported quality export body');
   if(bytes>4194304||parts>1000)throw Error('Quality export request limit');
   const signal=options?.signal?AbortSignal.any([options.signal,AbortSignal.timeout(5000)]):AbortSignal.timeout(5000);
   const response=await fetchImplementation(url,{...options,signal,redirect:'error',credentials:'omit'});
   if(!response.ok){await response.body?.cancel();throw Object.assign(Error('Quality export failed'),{status:response.status});}
   if(address.pathname==='/runs'||response.status===204||response.headers.get('content-length')==='0'){await response.body?.cancel();return new Response(null,{status:response.status});}
   const text=await boundedResponseText(response,signal,true);
   return new Response(text,{status:response.status,headers:{'content-type':'application/json'}});
  }catch(error){
   // The installed SDK owns hidden retries even with maxRetries=0. An AbortError is terminal.
   const status=error&&typeof error==='object'&&'status'in error?Number(error.status):undefined;
   throw Object.assign(Error('AbortError: QUALITY_EXPORT_FAILED'),{name:'AbortError',...(Number.isInteger(status)?{status}:{})});
  }
 };
 return new Client({apiKey:key,apiUrl:endpoint,timeout_ms:5000,autoBatchTracing:false,callerOptions:{maxRetries:0,maxConcurrency:1},omitTracedRuntimeInfo:true,fetchOptions:{redirect:'error'},fetchImplementation:safeFetch,tracingMode:'langsmith',tracingSamplingRate:1,debug:false});
}
