import { ConflictException,ForbiddenException,Inject,Injectable,Logger,NotFoundException,OnApplicationBootstrap,OnModuleDestroy,Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash,randomUUID } from 'node:crypto';
import { DataSource,EntityManager } from 'typeorm';
import { PermissionsService } from '../rbac/permissions.service';
import { lockActiveAdmin } from '../rbac/active-admin';
import { localAiOverview } from '../ai/operations/local-ai-operations';
import { alertAcknowledgement,alertFilters,alertObservation,alertSource } from './operational-alert.policy';
import { withTimeout } from '../ai/ai-retry';
export const OPERATIONAL_ALERT_SAMPLER=Symbol('OPERATIONAL_ALERT_SAMPLER');
export type AlertSampler=(signal:AbortSignal)=>Promise<unknown>;
export interface AlertLease {sourceId:string;ownerId:string;fencingToken:number}
const count=(value:unknown):number=>{const n=typeof value==='string'&&/^\d+$/.test(value)?Number(value):value;if(typeof n!=='number'||!Number.isSafeInteger(n)||n<0)throw Error('OPERATIONAL_ALERT_NUMERIC_CONTRACT');return n;};
@Injectable()
export class OperationalAlertsService implements OnApplicationBootstrap,OnModuleDestroy {
 private readonly logger=new Logger(OperationalAlertsService.name);
 private readonly ownerId=randomUUID();
 private timer?:ReturnType<typeof setInterval>;
 private running?:Promise<void>;
 private stopping=false;
 private readonly abort=new AbortController();
 private errorCode:string|null=null;
 private lastScanAt:string|null=null;
 private readonly sampler:AlertSampler;
 constructor(private readonly db:DataSource,private readonly config:ConfigService,private readonly permissions:PermissionsService,@Optional() @Inject(OPERATIONAL_ALERT_SAMPLER) sampler?:AlertSampler){this.sampler=sampler??(async()=> (await localAiOverview(db,config)).alerts);}
 status(){return {enabled:this.config.get('OPERATIONS_ALERTS_MONITOR_ENABLED')==='true',sourceId:alertSource(this.config.get('OPERATIONS_ALERTS_SOURCE_ID','api-local')),running:Boolean(this.running),lastScanAt:this.lastScanAt,errorCode:this.errorCode,intervalSeconds:30,staleAfterSeconds:90,scope:'One lease-owning API process per configured logical source; not a cluster-wide metric aggregate',externalDelivery:'not_configured'};}
 onApplicationBootstrap(){if(!this.status().enabled||this.config.get('NODE_ENV')==='test')return;const tick=()=>void this.scan().catch(()=>this.logger.error('Operational alert collection failed; inspect private service configuration and SQL connectivity.'));this.timer=setInterval(tick,30000);this.timer.unref();tick();}
 async onModuleDestroy(){this.stopping=true;this.abort.abort();if(this.timer)clearInterval(this.timer);await this.running?.catch(()=>undefined);await this.db.query('UPDATE operational_alert_sources SET leaseUntil=SYSUTCDATETIME(),updatedAt=SYSUTCDATETIME() WHERE sourceId=@0 AND ownerId=@1',[this.status().sourceId,this.ownerId]).catch(()=>undefined);}
 scan():Promise<void>{if(this.running)return this.running;if(this.stopping||!this.status().enabled)return Promise.resolve();this.running=this.sample().finally(()=>{this.running=undefined;});return this.running;}
 private async sample(){let lease:AlertLease|null=null;try{lease=await this.acquire(this.status().sourceId,this.ownerId);if(!lease)return;const snapshot=await withTimeout(signal=>this.sampler(signal),10000,this.abort.signal);if(this.stopping)return;await this.persist(lease,snapshot);this.errorCode=null;this.lastScanAt=new Date().toISOString();}catch(error){if(this.stopping)return;this.errorCode='OPERATIONAL_ALERT_SOURCE_UNAVAILABLE';if(lease)await this.db.query('UPDATE operational_alert_sources SET lastErrorCode=@3,updatedAt=SYSUTCDATETIME() WHERE sourceId=@0 AND ownerId=@1 AND fencingToken=@2 AND leaseUntil>SYSUTCDATETIME()',[lease.sourceId,lease.ownerId,lease.fencingToken,this.errorCode]).catch(()=>undefined);throw error;}}
 async acquire(source:string,ownerId:string):Promise<AlertLease|null>{
  const sourceId=alertSource(source);
  return this.db.transaction(async em=>{
   const [row]=await em.query(`SELECT ownerId,fencingToken,CASE WHEN leaseUntil>SYSUTCDATETIME() THEN 1 ELSE 0 END active FROM operational_alert_sources WITH(UPDLOCK,HOLDLOCK) WHERE sourceId=@0`,[sourceId]);
   if(row&&row.ownerId.toLowerCase()!==ownerId.toLowerCase()&&row.active===1)return null;
   const fencingToken=row?count(row.fencingToken)+(row.active===1?0:1):1;
   if(row)await em.query('UPDATE operational_alert_sources SET ownerId=@1,fencingToken=@2,leaseUntil=DATEADD(second,90,SYSUTCDATETIME()),updatedAt=SYSUTCDATETIME() WHERE sourceId=@0',[sourceId,ownerId,fencingToken]);
   else await em.query('INSERT INTO operational_alert_sources(sourceId,ownerId,fencingToken,leaseUntil) VALUES(@0,@1,1,DATEADD(second,90,SYSUTCDATETIME()))',[sourceId,ownerId]);
   return {sourceId,ownerId,fencingToken};
  });
 }
 private async assertLease(em:EntityManager,lease:AlertLease){const [row]=await em.query('SELECT sourceId,lastSampleAt FROM operational_alert_sources WITH(UPDLOCK,HOLDLOCK) WHERE sourceId=@0 AND ownerId=@1 AND fencingToken=@2 AND leaseUntil>SYSUTCDATETIME()',[lease.sourceId,lease.ownerId,lease.fencingToken]);if(!row)throw new ConflictException('OPERATIONAL_ALERT_LEASE_LOST');return row as {sourceId:string;lastSampleAt:Date|null};}
 async persist(lease:AlertLease,raw:unknown){
  alertSource(lease.sourceId);const snapshot=alertObservation(raw);
  return this.db.transaction(async em=>{
   const source=await this.assertLease(em,lease);if(source.lastSampleAt&&new Date(source.lastSampleAt).getTime()>=snapshot.observedAt.getTime())return {transitions:0};let transitions=0;
   for(const check of snapshot.checks){
    const [prior]=await em.query('SELECT eventId,state,policyVersion,observedAt FROM operational_alert_current WITH(UPDLOCK,HOLDLOCK) WHERE sourceId=@0 AND code=@1',[lease.sourceId,check.code]);
    if(prior&&new Date(prior.observedAt).getTime()>=snapshot.observedAt.getTime())continue;
    const changed=!prior||prior.state!==check.state||prior.policyVersion!==snapshot.policyVersion,eventId=changed?randomUUID():prior.eventId;
    const values=[lease.sourceId,check.code,eventId,snapshot.policyVersion,check.state,check.severity,check.observedValue,check.threshold,check.unit,check.window,snapshot.observedAt];
    if(changed){await em.query('INSERT INTO operational_alert_events(sourceId,code,id,policyVersion,state,severity,observedValue,threshold,unit,windowCode,observedAt) VALUES(@0,@1,@2,@3,@4,@5,@6,@7,@8,@9,@10)',values);transitions++;}
    if(prior)await em.query('UPDATE operational_alert_current SET eventId=@2,policyVersion=@3,state=@4,severity=@5,observedValue=@6,threshold=@7,unit=@8,windowCode=@9,observedAt=@10 WHERE sourceId=@0 AND code=@1',values);
    else await em.query('INSERT INTO operational_alert_current(sourceId,code,eventId,policyVersion,state,severity,observedValue,threshold,unit,windowCode,observedAt) VALUES(@0,@1,@2,@3,@4,@5,@6,@7,@8,@9,@10)',values);
   }
   await this.assertLease(em,lease);await em.query('UPDATE operational_alert_sources SET lastSampleAt=CASE WHEN lastSampleAt IS NULL OR lastSampleAt<@3 THEN @3 ELSE lastSampleAt END,lastErrorCode=NULL,leaseUntil=DATEADD(second,90,SYSUTCDATETIME()),updatedAt=SYSUTCDATETIME() WHERE sourceId=@0 AND ownerId=@1 AND fencingToken=@2',[lease.sourceId,lease.ownerId,lease.fencingToken,snapshot.observedAt]);
   return {transitions};
  });
 }
 private async authorize(actor:string){if(!await this.permissions.hasRole(actor,'admin'))throw new ForbiddenException();}
 async history(actor:string,raw:unknown={}){
  await this.authorize(actor);const f=alertFilters(raw),search=f.search?'%'+f.search.replace(/[!%_\[]/g,character=>'!'+character)+'%':null;
  return this.db.transaction('SERIALIZABLE',async em=>{
   await lockActiveAdmin(em,actor,'settings.read');
   const where=`FROM operational_alert_events e WHERE (@0='' OR e.sourceId=@0) AND (@1='' OR e.state=@1) AND (@2='' OR e.code=@2)
    AND (@3 IS NULL OR e.sourceId LIKE @3 ESCAPE '!' OR e.code LIKE @3 ESCAPE '!' OR CONVERT(varchar(36),e.id) LIKE @3 ESCAPE '!')
    AND (@4='' OR (@4='true' AND EXISTS(SELECT 1 FROM operational_alert_acknowledgements a WHERE a.eventId=e.id)) OR (@4='false' AND NOT EXISTS(SELECT 1 FROM operational_alert_acknowledgements a WHERE a.eventId=e.id)))`,params=[f.sourceId,f.state,f.code,search,f.acknowledged];
   const [total]=await em.query('SELECT COUNT_BIG(*) total '+where,params),items=await em.query(`SELECT e.*,(SELECT COUNT(*) FROM operational_alert_acknowledgements a WHERE a.eventId=e.id) acknowledgementCount ${where} ORDER BY e.observedAt DESC,e.id OFFSET @5 ROWS FETCH NEXT @6 ROWS ONLY`,[...params,f.offset,f.pageSize]);
   return {items,total:count(total.total),page:f.page,pageSize:f.pageSize,monitor:this.status()};
  });
 }
 async latest(actor:string,raw:unknown={}){
  await this.authorize(actor);const f=alertFilters(raw);if(f.state||f.code||f.search||f.acknowledged)throw new ConflictException('Use history for event filters.');
  return this.db.transaction('SERIALIZABLE',async em=>{await lockActiveAdmin(em,actor,'settings.read');const [total]=await em.query("SELECT COUNT_BIG(*) total FROM operational_alert_current WHERE (@0='' OR sourceId=@0)",[f.sourceId]);
   const items=await em.query(`SELECT c.sourceId,c.code,c.eventId,c.policyVersion,c.state recordedState,
    CASE WHEN c.observedAt<DATEADD(second,-90,SYSUTCDATETIME()) OR s.lastErrorCode IS NOT NULL THEN 'unknown' ELSE c.state END state,
    CASE WHEN c.observedAt<DATEADD(second,-90,SYSUTCDATETIME()) OR s.lastErrorCode IS NOT NULL THEN NULL ELSE c.observedValue END observedValue,
    c.threshold,c.unit,c.windowCode,c.severity,c.observedAt,s.lastErrorCode,
    CASE WHEN c.observedAt<DATEADD(second,-90,SYSUTCDATETIME()) OR s.lastErrorCode IS NOT NULL THEN 0 ELSE 1 END fresh,
    (SELECT COUNT(*) FROM operational_alert_acknowledgements a WHERE a.eventId=c.eventId) acknowledgementCount
    FROM operational_alert_current c JOIN operational_alert_sources s ON s.sourceId=c.sourceId WHERE (@0='' OR c.sourceId=@0)
    ORDER BY c.sourceId,c.code OFFSET @1 ROWS FETCH NEXT @2 ROWS ONLY`,[f.sourceId,f.offset,f.pageSize]);return {items,total:count(total.total),page:f.page,pageSize:f.pageSize,monitor:this.status()};});
 }
 async acknowledge(actor:string,raw:unknown){
  await this.authorize(actor);const intent=alertAcknowledgement(raw),requestHash=createHash('sha256').update(JSON.stringify([actor.toLowerCase(),intent.eventId,intent.reason])).digest('hex');
  return this.db.transaction(async em=>{await lockActiveAdmin(em,actor,'settings.update');const [prior]=await em.query('SELECT actorId,requestHash FROM operational_alert_acknowledgements WITH(UPDLOCK,HOLDLOCK) WHERE requestId=@0',[intent.requestId]);
   if(prior){if(prior.actorId.toLowerCase()!==actor.toLowerCase()||prior.requestHash!==requestHash)throw new ConflictException('Operational acknowledgement intent changed.');return {...intent,changesState:false};}
   const [event]=await em.query('SELECT id,state FROM operational_alert_events WITH(HOLDLOCK) WHERE id=@0',[intent.eventId]);if(!event)throw new NotFoundException('Operational alert event not found.');if(!['firing','unknown'].includes(event.state))throw new ConflictException('This event has no alert to acknowledge.');
   await em.query('INSERT INTO operational_alert_acknowledgements(requestId,eventId,actorId,requestHash,reason) VALUES(@0,@1,@2,@3,@4)',[intent.requestId,intent.eventId,actor,requestHash,intent.reason]);await em.query("INSERT INTO audit_logs(actorId,action,targetType,targetId,detail) VALUES(@0,'operational.alert.acknowledge','operational_alert_event',@1,@2)",[actor,intent.eventId,JSON.stringify({...intent,changesState:false})]);return {...intent,changesState:false};
  });
 }
}
