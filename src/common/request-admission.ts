import type { Request,Response,NextFunction } from 'express';
/** Process-local pre-body admission. Reverse-proxy limits are still required for public traffic. */
export function requestAdmission(env:NodeJS.ProcessEnv){
 const setting=(key:string,fallback:number,max:number)=>{const n=Number(env[key]??fallback);if(!Number.isSafeInteger(n)||n<1||n>max)throw Error(`Invalid ${key}.`);return n;};
 const maximum=setting('API_MAX_IN_FLIGHT',64,10000),uploads=setting('API_MAX_CONCURRENT_UPLOADS',2,64);
 let active=0,activeUploads=0;
 return (req:Request,res:Response,next:NextFunction)=>{
  const upload=req.method==='POST'&&/^\/api\/v1\/applications(?:\/me\/cv)?\/?(?:\?|$)/.test(req.originalUrl);
  if(active>=maximum||upload&&activeUploads>=uploads){res.statusCode=503;res.setHeader('Content-Type','application/json');res.setHeader('Retry-After','5');res.setHeader('Connection','close');res.end(JSON.stringify({statusCode:503,code:'API_OVERLOADED',message:'Máy chủ đang bận. Vui lòng thử lại sau.'}));return;}
  active++;if(upload)activeUploads++;let released=false;
  const release=()=>{if(released)return;released=true;active--;if(upload)activeUploads--;};
  res.once('finish',release);res.once('close',release);next();
 };
}
