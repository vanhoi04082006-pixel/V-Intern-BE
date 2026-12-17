import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import { AgentStateStore } from '../runtime/agent-state.store';
import { buildSafeExportEvent,exportDestination,sampledWorkflow,type SafeExportEvent,type ExportEnvironment } from './safe-agent-event';
import { AgentTelemetryMetrics } from './agent-telemetry.metrics';
import { safeAgentEvent } from './safe-local-agent-event';
import { DomainWorkers } from '../../operations/domain-workers.service';
export interface ExportLease{id:string;runId:string;sequence:number;generation:number;attempts:number;owner:string;environment:ExportEnvironment;project:string;createdAt:Date;rootCreatedAt:Date;rootExported:boolean;eventType:string;payload:SafeExportEvent}
@Injectable()
export class SafeAgentEventOutbox{
 readonly metrics=new AgentTelemetryMetrics();readonly destination:ReturnType<typeof exportDestination>;readonly enabled:boolean;
 readonly options:{batchSize:number;pollMs:number;shutdownMs:number;deliveryTimeoutMs:number};
 constructor(private readonly state:AgentStateStore,private readonly config:ConfigService,private readonly workers:DomainWorkers=new DomainWorkers(state.db,config)){
  this.destination=exportDestination(config);this.enabled=Boolean(this.destination);this.options={batchSize:10,pollMs:1000,shutdownMs:4000,deliveryTimeoutMs:2000};
  this.workers.register('telemetry_export',this.enabled&&config.get('NODE_ENV')!=='test',1);
 }
 observeWorker(active:number,stopping=false,tick=false){this.workers.observe('telemetry_export',active,stopping,tick);}
 async record(runId:string,event:string,input:Record<string,unknown>={}){
  const id=randomUUID(),safe=safeAgentEvent(input);
  try{
   if(!this.destination){await this.state.db.query('INSERT INTO agent_events(id,runId,eventType,metadataJson) VALUES(@0,@1,@2,@3)',[id,runId,event,JSON.stringify(safe)]);return;}
   const rate=Number(this.config.get('LANGSMITH_SAMPLE_RATE',1));if(!sampledWorkflow(this.destination.environment,runId,rate)){await this.state.db.query('INSERT INTO agent_events(id,runId,eventType,metadataJson) VALUES(@0,@1,@2,@3)',[id,runId,event,JSON.stringify(safe)]);return;}
   const [root]:Array<{agentId:string;promptVersion:string;policyVersion:string;createdAt:Date;requestId:string;executionId:string|null}>=await this.state.db.query('SELECT agentId,promptVersion,policyVersion,createdAt,requestId,executionId FROM agent_runs WHERE id=@0',[runId]);
   if(!root){this.metrics.increment('sqlFailures');return;}
   const payload=buildSafeExportEvent({runId,eventId:id,event,environment:this.destination.environment,createdAt:root.createdAt,agentId:root.agentId,promptVersion:root.promptVersion,policyVersion:root.policyVersion,requestId:root.requestId,executionId:root.executionId??undefined},input);
   const [result]:Array<{accepted:boolean}>=await this.state.db.query(`SET XACT_ABORT ON; BEGIN TRANSACTION;
    DECLARE @lock int; EXEC @lock=sys.sp_getapplock @Resource=N'vintern-safe-event-outbox',@LockMode='Exclusive',@LockOwner='Transaction',@LockTimeout=1000;
    IF @lock<0 BEGIN ROLLBACK;THROW 51000,N'Outbox admission unavailable',1;END;
    IF (SELECT COUNT(*) FROM agent_events WHERE exportStatus IN('pending','leased'))>=10000 OR (SELECT COALESCE(SUM(DATALENGTH(exportPayload)),0) FROM agent_events WHERE exportStatus IN('pending','leased'))+DATALENGTH(@4)>16777216 BEGIN INSERT INTO agent_events(id,runId,eventType,metadataJson) VALUES(@0,@1,@2,@3);COMMIT;SELECT CAST(0 AS bit) accepted;RETURN;END;
    INSERT INTO agent_events(id,runId,eventType,metadataJson,exportPayload,exportEnvironment,exportProject,exportStatus,exportSequence,exportAvailableAt)
    VALUES(@0,@1,@2,@3,@4,@5,@6,'pending',(SELECT COALESCE(MAX(exportSequence),0)+1 FROM agent_events WHERE runId=@1),SYSUTCDATETIME());COMMIT;SELECT CAST(1 AS bit) accepted;`,[id,runId,event,JSON.stringify(safe),JSON.stringify(payload),this.destination.environment,this.destination.project]);
   if(result?.accepted===false)this.metrics.increment('droppedCapacity');
  }catch{this.metrics.increment('sqlFailures');}
 }
 async claim():Promise<ExportLease[]>{
  if(!this.destination||!await this.workers.canPoll('telemetry_export'))return [];const owner=randomUUID();
  const rows=await this.state.db.transaction(async em=>{
   if(!await this.workers.beforeClaim(em,'telemetry_export'))return [];
   // A process crash consumes a dispatch attempt too; never issue a ninth lease.
   await em.query(`UPDATE agent_events SET exportStatus='dead',exportErrorCode='EXPORT_RETRY_EXHAUSTED',exportOwner=NULL,exportLeaseUntil=NULL
    WHERE exportEnvironment=@0 AND exportProject=@1 AND exportAttempts>=8
    AND (exportStatus='pending' OR (exportStatus='leased' AND exportLeaseUntil<=SYSUTCDATETIME()))`,[this.destination!.environment,this.destination!.project]);
   return em.query(`;WITH ready AS(SELECT TOP(10) e.id FROM agent_events e WITH(UPDLOCK,READPAST,ROWLOCK)
    WHERE e.exportEnvironment=@0 AND e.exportProject=@1 AND e.exportAvailableAt<=SYSUTCDATETIME() AND e.exportAttempts<8
    AND (e.exportStatus='pending' OR (e.exportStatus='leased' AND e.exportLeaseUntil<=SYSUTCDATETIME()))
    AND NOT EXISTS(SELECT 1 FROM agent_events prior WHERE prior.runId=e.runId AND prior.exportSequence<e.exportSequence AND prior.exportStatus IN('pending','leased','dead'))
    ORDER BY e.createdAt,e.exportSequence)
   UPDATE e SET exportStatus='leased',exportOwner=@2,exportGeneration=exportGeneration+1,exportAttempts=exportAttempts+1,exportLeaseUntil=DATEADD(second,30,SYSUTCDATETIME())
   OUTPUT inserted.*,r.createdAt AS rootCreatedAt
   FROM agent_events e INNER JOIN ready ON ready.id=e.id INNER JOIN agent_runs r ON r.id=e.runId;`,[this.destination!.environment,this.destination!.project,owner])as Promise<Array<Record<string,unknown>>>;
  });
  const date=(value:unknown)=>value instanceof Date?new Date(value.getTime()):new Date(String(value));
  return rows.map(row=>({id:String(row.id).toLowerCase(),runId:String(row.runId).toLowerCase(),sequence:Number(row.exportSequence),generation:Number(row.exportGeneration),attempts:Number(row.exportAttempts),owner,environment:this.destination!.environment,project:this.destination!.project,createdAt:date(row.createdAt),rootCreatedAt:date(row.rootCreatedAt),rootExported:Number(row.exportSequence)>1,eventType:String(row.eventType),payload:JSON.parse(String(row.exportPayload))as SafeExportEvent}));
 }
 async ack(row:ExportLease){const [r]:Array<{changed:number}>=await this.state.db.query("UPDATE agent_events SET exportStatus='sent',exportSentAt=SYSUTCDATETIME(),exportOwner=NULL,exportLeaseUntil=NULL WHERE id=@0 AND exportOwner=@1 AND exportGeneration=@2 AND exportStatus='leased' AND exportLeaseUntil>SYSUTCDATETIME();SELECT @@ROWCOUNT changed",[row.id,row.owner,row.generation]);return r?.changed===1;}
 async retry(row:ExportLease,code:string){const safe=/^(HTTP_\d{3}|EXPORT_TIMEOUT|EXPORT_UNAVAILABLE)$/.test(code)?code:'EXPORT_UNAVAILABLE';const [r]:Array<{changed:number}>=await this.state.db.query("UPDATE agent_events SET exportStatus=CASE WHEN exportAttempts>=8 THEN 'dead' ELSE 'pending' END,exportAvailableAt=DATEADD(second,@3,SYSUTCDATETIME()),exportErrorCode=@4,exportOwner=NULL,exportLeaseUntil=NULL WHERE id=@0 AND exportOwner=@1 AND exportGeneration=@2 AND exportStatus='leased' AND exportLeaseUntil>SYSUTCDATETIME();SELECT @@ROWCOUNT changed",[row.id,row.owner,row.generation,Math.min(300,2**Math.min(row.attempts,8)),safe]);return r?.changed===1;}
 async release(row:ExportLease){await this.state.db.query("UPDATE agent_events SET exportStatus='pending',exportOwner=NULL,exportLeaseUntil=NULL WHERE id=@0 AND exportOwner=@1 AND exportGeneration=@2 AND exportStatus='leased' AND exportLeaseUntil>SYSUTCDATETIME()",[row.id,row.owner,row.generation]);}
 async refreshMetrics(){try{const [r]:Array<{n:number;lag:number}>=await this.state.db.query("SELECT COUNT(*) n,COALESCE(DATEDIFF_BIG(millisecond,MIN(createdAt),SYSUTCDATETIME()),0) lag FROM agent_events WHERE exportStatus IN('pending','leased')");this.metrics.set('pending',r.n);this.metrics.set('oldestLagMs',Number(r.lag));}catch{this.metrics.increment('sqlFailures');}}
}
