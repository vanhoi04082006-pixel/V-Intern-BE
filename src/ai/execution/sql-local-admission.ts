import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { ConfigService } from '@nestjs/config';
import { DataSource, EntityManager } from 'typeorm';
import { aiErrorCode,AiGatewayBudgetError, AiInvalidResponseError, AiProviderError, AiRunInterruptedError,AiEndpointDeniedError,AiEndpointNotSentError } from '../ai-errors';

type Job = { id:string; owner:string; requestId:string|null; actorId:string|null; feature:string; model:string; priority:number; deadline:Date;resourceType?:string|null;resourceId?:string|null;agentId?:string|null;aiRunId?:string|null };
type Control = { globalLimit:number; modelLimit:number; featureLimit:number; queueLimit:number; paused:boolean; initialized:boolean };
/** Persistent admission receipts, not a serializable domain-workflow queue. Never replays business mutations. */
export class SqlLocalAdmission {
  private readonly stop = new AbortController();
  private recovery?:ReturnType<typeof setInterval>;private recovering=false;
  private readonly leaseMs:number;private readonly heartbeatMs:number;private readonly pollMs:number;private readonly recoveryMs:number;
  constructor(private readonly db:DataSource,private readonly config:ConfigService){
    for(const key of ['OLLAMA_GLOBAL_CONCURRENCY','OLLAMA_MODEL_CONCURRENCY','OLLAMA_FEATURE_CONCURRENCY'])this.number(key,64);
    this.number('OLLAMA_QUEUE_LIMIT',10000);this.number('OLLAMA_ADMISSION_TIMEOUT_MS',600000);
    const timing=(key:string,fallback:number,min:number,max:number)=>{const n=Number(config.get(key,fallback));if(!Number.isSafeInteger(n)||n<min||n>max)throw Error(`Invalid ${key}`);return n;};
    this.leaseMs=timing('OLLAMA_LEASE_MS',15000,5000,120000);this.heartbeatMs=timing('OLLAMA_HEARTBEAT_MS',3000,500,30000);this.pollMs=timing('OLLAMA_QUEUE_POLL_MS',200,100,5000);this.recoveryMs=timing('OLLAMA_RECOVERY_INTERVAL_MS',5000,1000,60000);
    if(this.heartbeatMs*3>this.leaseMs)throw Error('OLLAMA_HEARTBEAT_MS must be at most one third of OLLAMA_LEASE_MS');
  }
  start(){if(this.recovery)return;this.recovery=setInterval(()=>{if(this.recovering)return;this.recovering=true;void this.recover().catch(()=>undefined).finally(()=>{this.recovering=false;});},this.recoveryMs);this.recovery.unref();}
  recover(){return this.locked(async()=>undefined);}
  shutdown(){if(this.recovery)clearInterval(this.recovery);this.stop.abort(new AiRunInterruptedError());}
  private number(key:string,max:number){const n=Number(this.config.get(key));if(!Number.isSafeInteger(n)||n<1||n>max)throw Error(`Explicit calibrated ${key} is required.`);return n;}
  private async locked<T>(work:(em:EntityManager,c:Control)=>Promise<T>,sweep=true):Promise<T>{
    return this.db.transaction(async em=>{
      const [control]:Control[]=await em.query('SELECT * FROM ai_local_control WITH(UPDLOCK,HOLDLOCK) WHERE id=1');
      if(!control)throw Error('Local AI admission migration is required.');
      if(!control.initialized){
        const values=[this.number('OLLAMA_GLOBAL_CONCURRENCY',64),this.number('OLLAMA_MODEL_CONCURRENCY',64),this.number('OLLAMA_FEATURE_CONCURRENCY',64),this.number('OLLAMA_QUEUE_LIMIT',10000)];
        await em.query('UPDATE ai_local_control SET globalLimit=@0,modelLimit=@1,featureLimit=@2,queueLimit=@3,initialized=1 WHERE id=1',values);
        [control.globalLimit,control.modelLimit,control.featureLimit,control.queueLimit]=values;
      }
      // Enqueue only admits metadata. Recovery runs on claims and the bounded background sweep,
      // avoiding three recovery UPDATEs for every arrival while preserving the serialized capacity check.
      if(sweep){
      // Expired workers keep reservations: a disconnected provider may still be consuming CPU/GPU.
      await em.query("UPDATE ai_local_jobs SET status='FAILED',completedAt=SYSUTCDATETIME(),capacityHeld=dispatched,errorCode=CASE WHEN dispatched=1 THEN 'LEASE_OUTCOME_UNKNOWN' ELSE 'PREPARATION_INTERRUPTED' END WHERE status='PROCESSING' AND leaseUntil<=SYSUTCDATETIME()");
      await em.query("UPDATE ai_local_jobs SET status='TIMED_OUT',completedAt=SYSUTCDATETIME(),errorCode='QUEUE_DEADLINE' WHERE status='QUEUED' AND deadlineAt<=SYSUTCDATETIME()");
      await em.query("UPDATE a SET status='failed',completedAt=SYSUTCDATETIME(),errorCode='AI_RUN_INTERRUPTED' FROM ai_runs a JOIN ai_local_jobs j ON j.aiRunId=a.id WHERE a.status='running' AND j.status IN('FAILED','CANCELLED','TIMED_OUT') AND (j.capacityHeld=1 OR j.errorCode IN('PREPARATION_INTERRUPTED','QUEUE_DEADLINE','OPERATOR_CANCELLED'))");
      }
      return work(em,control);
    });
  }
  async enqueue(job:Job):Promise<void>{
    await this.locked(async(em,c)=>{
      const [count]=await em.query("SELECT COUNT(*) n FROM ai_local_jobs WHERE status='QUEUED'");
      if(Number(count.n)>=c.queueLimit)throw new AiGatewayBudgetError();
      await em.query("INSERT INTO ai_local_jobs(id,requestId,actorId,feature,model,status,owner,priority,deadlineAt,resourceType,resourceId,agentId,aiRunId) VALUES(@0,@1,@2,@3,@4,'QUEUED',@5,@6,@7,@8,@9,@10,@11)",[job.id,job.requestId,job.actorId,job.feature,job.model,job.owner,job.priority,job.deadline,job.resourceType??null,job.resourceId??null,job.agentId??null,job.aiRunId??null]);
    },false);
  }
  async claim(job:Job):Promise<boolean>{
    return this.locked(async(em,c)=>{
      const [own]=await em.query('SELECT status,owner FROM ai_local_jobs WHERE id=@0',[job.id]);
      if(!own||own.status!=='QUEUED'||own.owner.toLowerCase()!==job.owner.toLowerCase())throw new AiRunInterruptedError();
      if(c.paused)return false;
      const [count]=await em.query('SELECT COUNT(*) n FROM ai_local_jobs WHERE capacityHeld=1');
      if(Number(count.n)>=c.globalLimit)return false;
      const rows:Array<{id:string}>=await em.query(`SELECT TOP(1) j.id FROM ai_local_jobs j WHERE j.status='QUEUED' AND j.deadlineAt>SYSUTCDATETIME()
        AND (SELECT COUNT(*) FROM ai_local_jobs x WHERE x.capacityHeld=1 AND x.model=j.model)<@0
        AND (SELECT COUNT(*) FROM ai_local_jobs x WHERE x.capacityHeld=1 AND x.feature=j.feature)<@1
        ORDER BY j.priority+DATEDIFF(second,j.createdAt,SYSUTCDATETIME())/10 DESC,j.createdAt,j.id`,[c.modelLimit,c.featureLimit]);
      if(rows[0]?.id.toLowerCase()!==job.id.toLowerCase())return false;
      const changed=await em.query("UPDATE ai_local_jobs SET status='PROCESSING',startedAt=SYSUTCDATETIME(),capacityHeld=1,leaseUntil=DATEADD(millisecond,@2,SYSUTCDATETIME()) OUTPUT INSERTED.id WHERE id=@0 AND owner=@1 AND status='QUEUED'",[job.id,job.owner,this.leaseMs]);
      return changed.length===1;
    });
  }
  async heartbeat(job:Job):Promise<void>{
    const rows=await this.db.query("UPDATE ai_local_jobs SET leaseUntil=DATEADD(millisecond,@2,SYSUTCDATETIME()) OUTPUT INSERTED.id WHERE id=@0 AND owner=@1 AND status='PROCESSING' AND leaseUntil>SYSUTCDATETIME() AND deadlineAt>SYSUTCDATETIME()",[job.id,job.owner,this.leaseMs]);
    if(rows.length!==1)throw new AiRunInterruptedError();
  }
  async dispatch(job:Job):Promise<void>{
    const rows=await this.db.query("UPDATE ai_local_jobs SET dispatched=1 OUTPUT INSERTED.id WHERE id=@0 AND owner=@1 AND status='PROCESSING' AND leaseUntil>SYSUTCDATETIME() AND deadlineAt>SYSUTCDATETIME()",[job.id,job.owner]);
    if(rows.length!==1)throw new AiRunInterruptedError();
  }
  async finish(job:Job,status:'COMPLETED'|'FAILED'|'CANCELLED'|'TIMED_OUT',uncertain=false,errorCode:string|null=null):Promise<void>{
    const rows=await this.db.query(`UPDATE ai_local_jobs SET status=@2,completedAt=SYSUTCDATETIME(),capacityHeld=@3,errorCode=@4 OUTPUT INSERTED.id WHERE id=@0 AND owner=@1 AND (status='QUEUED' OR(status='PROCESSING' AND leaseUntil>SYSUTCDATETIME()))`,[job.id,job.owner,status,uncertain?1:0,uncertain?'PROVIDER_OUTCOME_UNKNOWN':errorCode]);
    if(rows.length!==1)throw new AiRunInterruptedError();
  }
  async run<T>(input:Omit<Job,'id'|'owner'|'deadline'>,parent:AbortSignal|undefined,operation:(signal:AbortSignal,markDispatched:()=>Promise<void>)=>Promise<T>):Promise<T>{
    const maximum=this.number('OLLAMA_ADMISSION_TIMEOUT_MS',600000);
    const local=new AbortController(),deadline=AbortSignal.timeout(maximum),signal=AbortSignal.any([local.signal,this.stop.signal,deadline,...(parent?[parent]:[])]);
    const job:Job={...input,id:randomUUID(),owner:randomUUID(),deadline:new Date(Date.now()+maximum)};
    signal.throwIfAborted();await this.enqueue(job);let dispatched=false,busy=false,completedOperation=false;
    let timer:ReturnType<typeof setInterval>|undefined;
    try{
      while(!await this.claim(job)){signal.throwIfAborted();await delay(this.pollMs,undefined,{signal});}
      signal.throwIfAborted();
      timer=setInterval(()=>{if(busy)return;busy=true;void this.heartbeat(job).catch(()=>local.abort(new AiRunInterruptedError())).finally(()=>{busy=false;});},this.heartbeatMs);timer.unref();
      const result=await operation(signal,async()=>{signal.throwIfAborted();await this.dispatch(job);dispatched=true;});completedOperation=true;signal.throwIfAborted();await this.finish(job,'COMPLETED');return result;
    }catch(error){
      // Cancellation/transport failure after dispatch does not prove that Ollama stopped inference.
      const rejected = error instanceof AiEndpointDeniedError || error instanceof AiEndpointNotSentError || error instanceof AiInvalidResponseError&&error.responseComplete || error instanceof AiProviderError && error.status!==null;
      await this.finish(job,signal.aborted?(deadline.aborted?'TIMED_OUT':'CANCELLED'):'FAILED',dispatched&&!completedOperation&&!rejected,aiErrorCode(error)).catch(()=>undefined);throw error;
    }finally{if(timer)clearInterval(timer);}
  }
}
