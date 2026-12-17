import { ConflictException,ForbiddenException,Injectable,Logger,NotFoundException,OnModuleDestroy,OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { DomainWorkers } from '../operations/domain-workers.service';
import { OllamaAvailability } from '../ai/providers/ollama-availability';
import { CodeReviewService } from './code-review.service';
import { claimReviewJob,failReviewAdmission,heartbeatReviewJob,waitForReviewAi } from './code-review-job-state';

interface Metadata {id:string;submissionId:string;requestedById:string|null;jobPhase:string|null;status:string;contextHash:string|null;deadlineAt:Date;expired:boolean;leaseExpired:boolean}
@Injectable()
export class CodeReviewWorker implements OnModuleInit,OnModuleDestroy {
 private readonly active=new Map<string,AbortController>();
 private stopping=false;
 private scanning=false;
 private timer?:ReturnType<typeof setInterval>;
 private readonly concurrency:number;
 private readonly enabled:boolean;
 private readonly availability:OllamaAvailability;
 private readonly logger=new Logger(CodeReviewWorker.name);
 constructor(private readonly db:DataSource,private readonly service:CodeReviewService,private readonly config:ConfigService,private readonly workers:DomainWorkers){
  this.concurrency=Number(config.get('CODE_REVIEW_WORKER_CONCURRENCY',1));
  this.enabled=config.get('CODE_REVIEW_WORKER_ENABLED','true')==='true';
  if(!Number.isSafeInteger(this.concurrency)||this.concurrency<1||this.concurrency>4)throw Error('Invalid code review worker concurrency');
  this.availability=new OllamaAvailability(config);
  workers.register('code_review',config.get('NODE_ENV')!=='test'&&this.enabled,this.concurrency);
  service.registerDurableDispatcher(id=>this.process(id));
 }
 onModuleInit(){
  if(this.config.get('NODE_ENV')==='test'||!this.enabled)return;
  this.timer=setInterval(()=>void this.scan().catch(()=>this.logger.warn('REVIEW_WORKER_SCAN_UNAVAILABLE')),15000);this.timer.unref();
  void this.scan().catch(()=>this.logger.warn('REVIEW_WORKER_SCAN_UNAVAILABLE'));
 }
 async onModuleDestroy(){
  this.stopping=true;if(this.timer)clearInterval(this.timer);this.workers.observe('code_review',this.active.size,true);
  const deadline=Date.now()+25000;while((this.active.size||this.scanning)&&Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,100));
  for(const controller of this.active.values())controller.abort(new Error('REVIEW_WORKER_SHUTDOWN'));
 }
 async scan(){
  if(!this.enabled||this.stopping||this.scanning)return;this.scanning=true;
  try{
   const ids:Array<{id:string}>=await this.db.query(`SELECT TOP(25) id FROM submission_code_reviews WHERE jobPhase IS NOT NULL
    AND status IN('queued','waiting_ai','running') AND ((status IN('queued','waiting_ai') AND (nextAttemptAt IS NULL OR nextAttemptAt<=SYSUTCDATETIME()))
     OR leaseUntil<=SYSUTCDATETIME() OR deadlineAt<=SYSUTCDATETIME())
    ORDER BY CASE WHEN leaseUntil<=SYSUTCDATETIME() OR deadlineAt<=SYSUTCDATETIME() THEN 0 ELSE 1 END,
     COALESCE(nextAttemptAt,createdAt),createdAt,id`);
   for(const row of ids){if(this.stopping)break;void this.process(row.id);}
  }finally{this.scanning=false;}
 }
 async process(id:string){
  const key=id.toLowerCase();if(!this.enabled||this.stopping||this.active.has(key)||this.active.size>=this.concurrency)return;
  const controller=new AbortController();this.active.set(key,controller);this.workers.observe('code_review',this.active.size,false,true);
  let heartbeat:ReturnType<typeof setInterval>|undefined;
  try{
   const canAdmit=await this.workers.canPoll('code_review');
   const [row]:Metadata[]=await this.db.query(`SELECT id,submissionId,requestedById,jobPhase,status,contextHash,deadlineAt,
    CAST(CASE WHEN deadlineAt<=SYSUTCDATETIME() THEN 1 ELSE 0 END AS bit) expired,
    CAST(CASE WHEN leaseUntil<=SYSUTCDATETIME() THEN 1 ELSE 0 END AS bit) leaseExpired FROM submission_code_reviews WHERE id=@0`,[id]);
   if(!row?.jobPhase||!['queued','waiting_ai','running'].includes(row.status))return;
   if(!canAdmit||row.expired||row.leaseExpired){
    if(row.expired||row.leaseExpired)await this.db.transaction(async em=>{await this.workers.beforeClaim(em,'code_review');await claimReviewJob(em,id,row.contextHash??'0'.repeat(64),false);});
    return;
   }
   if(!row.requestedById){await this.db.transaction(em=>failReviewAdmission(em,id,'REVIEW_REQUESTER_UNKNOWN'));return;}
   let context:Awaited<ReturnType<CodeReviewService['prepareDurableReview']>>;
   try{context=await this.service.prepareDurableReview(row.submissionId,row.requestedById);}
   catch(error){
    if(error instanceof ForbiddenException||error instanceof ConflictException||error instanceof NotFoundException){
     await this.db.transaction(async em=>{await this.workers.beforeClaim(em,'code_review');await failReviewAdmission(em,id,error instanceof ForbiddenException?'AI_REVIEWER_UNAVAILABLE':'REVIEW_CONTEXT_CHANGED');});return;
    }throw error;
   }
   const lease=await this.db.transaction(async em=>{const allowed=await this.workers.beforeClaim(em,'code_review');return claimReviewJob(em,id,context.contextHash,allowed);});
   if(!lease)return;
   heartbeat=setInterval(()=>void heartbeatReviewJob(this.db,lease).then(current=>{if(!current)controller.abort(new Error('REVIEW_LEASE_LOST'));}).catch(()=>controller.abort(new Error('REVIEW_HEARTBEAT_UNVERIFIABLE'))),15000);heartbeat.unref();
   if(!this.service.reviewProviderConfigured||!await this.availability.available(false,['code-reviewer','agent.business.decision'])){
    await this.db.transaction(em=>waitForReviewAi(em,lease));return;
   }
   const remaining=new Date(row.deadlineAt).getTime()-Date.now();
   if(!Number.isFinite(remaining)||remaining<=0){controller.abort(new Error('REVIEW_DEADLINE_EXPIRED'));return;}
   const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(Math.max(1,Math.min(1800000,remaining)))]);
   await this.service.executeReservedReview(id,lease.token,context.submission,context.task,{userId:lease.requestedById,email:''},{lease,signal,deadline:new Date(row.deadlineAt).toISOString(),
    revalidate:async em=>{const fresh=await this.service.prepareDurableReview(row.submissionId,lease.requestedById,em);if(fresh.contextHash!==context.contextHash)throw new ConflictException('REVIEW_CONTEXT_CHANGED');}});
  }catch{this.logger.warn({code:'REVIEW_WORKER_PROCESS_UNAVAILABLE',reviewId:id});}
  finally{if(heartbeat)clearInterval(heartbeat);this.active.delete(key);this.workers.observe('code_review',this.active.size,this.stopping);}
 }
}
