import type { Request, Response, NextFunction } from 'express';
import type { Server } from 'node:http';
import { OnlineUserActivity } from './online-user-activity';
/** Per-process bounded RED/activity metrics. No URLs, plaintext user IDs, headers, or payloads retained. */
export class HttpMetrics {
  private readonly observed=new WeakSet<Response>();
  private server:Server|null=null;private ambiguousServer=false;
  private readonly activity=new OnlineUserActivity();
  private active=0;private completed=0;private errors=0;private readonly began=Date.now();private readonly latencies:number[]=[];
  middleware=(req:Request,res:Response,next:NextFunction)=>{
    if(this.observed.has(res)){next();return;}this.observed.add(res);
    const began=performance.now();this.active++;let ended=false;
    const finish=(aborted:boolean)=>{if(ended)return;ended=true;this.active--;this.completed++;if(aborted||res.statusCode>=500)this.errors++;this.latencies.push(performance.now()-began);if(this.latencies.length>1000)this.latencies.shift();
      if(!aborted)this.activity.observe((req as Request & {principal?:{userId?:unknown}}).principal?.userId);
    };
    res.once('finish',()=>finish(false));res.once('close',()=>finish(!res.writableFinished));next();
  };
  attachServer(server:Server){
    if(this.server&&this.server!==server){this.ambiguousServer=true;return;}this.server=server;
  }
  async snapshotWithConnections(){
    const server=this.server;
    const activeConnections=await new Promise<number|null>(resolve=>{
      if(!server||this.ambiguousServer){resolve(null);return;}
      let done=false;const finish=(count:number|null)=>{if(done)return;done=true;clearTimeout(timer);resolve(count);};
      const timer=setTimeout(()=>finish(null),250);
      try{server.getConnections((error,count)=>finish(error||!Number.isSafeInteger(count)||count<0?null:count));}catch{finish(null);}
    });
    return {...this.snapshot(),activeConnections:this.ambiguousServer||this.server!==server?null:activeConnections};
  }
  snapshot(){const values=[...this.latencies].sort((a,b)=>a-b),p=(n:number)=>values.length?values[Math.ceil(values.length*n)-1]:null;return {scope:'api_process',window:'since_process_start; latency_last_1000',activeRequests:this.active,activeConnections:null as number|null,connectionDefinition:'Point-in-time Node getConnections reading for the configured API HTTP server; includes keep-alive/SSE/upgraded sockets; not outgoing connections',onlineUsers:this.activity.snapshot(),completedRequests:this.completed,serverErrors:this.errors,requestsPerSecondSinceStart:this.completed/Math.max(1,(Date.now()-this.began)/1000),errorRate:this.completed?this.errors/this.completed:null,p50Ms:p(.5),p95Ms:p(.95),p99Ms:p(.99)};}
}
export const processHttpMetrics = new HttpMetrics();
