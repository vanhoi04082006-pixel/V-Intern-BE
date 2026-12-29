import { ForbiddenException, Injectable,Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { PermissionsService } from '../../rbac/permissions.service';
import { AI_PROMPT_REGISTRY } from '../evaluation/prompt-registry';
import { STRUCTURED_CANDIDATES } from '../execution/execution-strategy';
import {SafeAgentEventOutbox} from '../../agents/telemetry/safe-agent-event.outbox';
import { localAiOverview, changeLocalAiControl } from './local-ai-operations';
import { workflowJobs } from './workflow-jobs';
import { localInferenceJobs } from './local-ai-jobs';
import { LOCAL_MODEL_KEYS,readLocalPolicy,saveLocalPolicy,checkLocalPolicyModel } from './local-ai-policy';

@Injectable()
export class AiOperationsService {
 constructor(private readonly db:DataSource,private readonly config:ConfigService,private readonly permissions:PermissionsService,@Optional()private readonly outbox?:SafeAgentEventOutbox){}
 async local(actor:string){if(!await this.permissions.hasRole(actor,'admin'))throw new ForbiddenException();return localAiOverview(this.db,this.config);}
 async localJobs(actor:string,query:unknown){if(!await this.permissions.hasRole(actor,'admin'))throw new ForbiddenException();return localInferenceJobs(this.db,query);}
 async controlLocal(actor:string,input:unknown){if(!await this.permissions.hasRole(actor,'admin'))throw new ForbiddenException();return changeLocalAiControl(this.db,actor,input);}
 async jobs(actor:string,query:unknown){if(!await this.permissions.hasRole(actor,'admin'))throw new ForbiddenException();return workflowJobs(this.db,query);}
 async configuration(actor:string){if(!await this.permissions.hasRole(actor,'admin'))throw new ForbiddenException();return {...await readLocalPolicy(this.db,this.config),activeVersion:Number(this.config.get('LOCAL_AI_POLICY_VERSION',0)),selectedProvider:this.config.get('AI_PROVIDER',''),modelKeys:LOCAL_MODEL_KEYS,appliesAfterRestart:true};}
 async saveConfiguration(actor:string,input:unknown){if(!await this.permissions.hasRole(actor,'admin'))throw new ForbiddenException();return saveLocalPolicy(this.db,this.config,actor,input);}
 async checkConfigurationModel(actor:string,input:unknown){if(!await this.permissions.hasRole(actor,'admin'))throw new ForbiddenException();return checkLocalPolicyModel(this.config,input);}
 async overview(actor:string){
  if(!await this.permissions.hasRole(actor,'admin'))throw new ForbiddenException('AI operations is restricted to administrators.');
  const provider=this.config.get<string>('AI_PROVIDER','').trim().toLowerCase(),mode=this.config.get<string>('AI_EXECUTION_MODE','off');
  const [runs]=await this.db.query(`SELECT COUNT(*) requests,SUM(CASE WHEN status='succeeded' THEN 1 ELSE 0 END) succeeded,SUM(CASE WHEN status='failed' THEN 1 ELSE 0 END) failed,
    SUM(CONVERT(bigint,inputTokens)) reportedInputTokens,SUM(CONVERT(bigint,outputTokens)) reportedOutputTokens FROM ai_runs WHERE createdAt>=DATEADD(day,-7,SYSUTCDATETIME())`);
  const latency=await this.db.query(`SELECT TOP(1) PERCENTILE_CONT(0.50) WITHIN GROUP(ORDER BY latencyMs) OVER() p50Ms,PERCENTILE_CONT(0.95) WITHIN GROUP(ORDER BY latencyMs) OVER() p95Ms,PERCENTILE_CONT(0.99) WITHIN GROUP(ORDER BY latencyMs) OVER() p99Ms FROM ai_runs WHERE createdAt>=DATEADD(day,-7,SYSUTCDATETIME()) AND latencyMs IS NOT NULL`);
  const byFeature:Array<Record<string,unknown>>=await this.db.query(`SELECT TOP(32) feature,COUNT(*) requests,AVG(CONVERT(float,latencyMs)) averageLatencyMs FROM ai_runs WHERE createdAt>=DATEADD(day,-7,SYSUTCDATETIME()) GROUP BY feature ORDER BY COUNT(*) DESC`);
  const points: { day: string; requests: number; inputTokens: number | string | null; outputTokens: number | string | null }[] = await this.db.query(`SELECT CONVERT(char(10),DATEADD(hour,7,createdAt),23) day,COUNT(*) requests,
    SUM(CONVERT(bigint,inputTokens)) inputTokens,SUM(CONVERT(bigint,outputTokens)) outputTokens
    FROM ai_runs WHERE createdAt>=DATEADD(hour,-7,CONVERT(datetime2,DATEADD(day,-6,CONVERT(date,DATEADD(hour,7,SYSUTCDATETIME())))))
    GROUP BY CONVERT(char(10),DATEADD(hour,7,createdAt),23) ORDER BY day`);
  const now = Date.now()+7*3_600_000;
  const daily = Array.from({ length: 7 }, (_, index) => {
   const day = new Date(now-(6-index)*86_400_000).toISOString().slice(0,10);
   return points.find(point => point.day===day) ?? { day, requests:0, inputTokens:null, outputTokens:null };
  });
  const [agents]=await this.db.query("SELECT SUM(CASE WHEN status='running' THEN 1 ELSE 0 END) active,SUM(CASE WHEN status='queued' THEN 1 ELSE 0 END) queued,SUM(CASE WHEN status='running' AND leaseExpiresAt<=SYSUTCDATETIME() THEN 1 ELSE 0 END) staleLeases FROM agent_runs");
  let budget:unknown={status:'disabled',costMeaning:'No universal accounting claim while execution ledger is off'};
  let dailyCosts: unknown[] = [];
  if(mode!=='off'){
   const [summary,costs,costPoints]=await Promise.all([
    this.db.query("SELECT COUNT(*) attempts,SUM(CASE WHEN status='unknown' THEN 1 ELSE 0 END) unknownReservations,SUM(CASE WHEN status='unknown' THEN quoteMicros ELSE 0 END) heldUnknownMicros,SUM(actualMicros) calculatedReportedCostMicros FROM ai_execution_attempts"),
    this.db.query("SELECT unit,CONVERT(varchar(40),SUM(CONVERT(decimal(38,0),actualMicros))) micros FROM ai_execution_attempts WHERE actualMicros IS NOT NULL AND settledAt>=DATEADD(day,-7,SYSUTCDATETIME()) GROUP BY unit"),
    this.db.query(`SELECT unit,CONVERT(char(10),DATEADD(hour,7,settledAt),23) day,
      CONVERT(varchar(40),SUM(CONVERT(decimal(38,0),actualMicros))) micros
      FROM ai_execution_attempts WHERE actualMicros IS NOT NULL
        AND settledAt>=DATEADD(hour,-7,CONVERT(datetime2,DATEADD(day,-6,CONVERT(date,DATEADD(hour,7,SYSUTCDATETIME())))))
      GROUP BY unit,CONVERT(char(10),DATEADD(hour,7,settledAt),23) ORDER BY day,unit`),
   ]);
   budget={...summary[0],costs,status:mode,costMeaning:'Estimated or provider-reported calculation; invoice confirmation is journaled separately'};
   dailyCosts=costPoints;
  }
  let telemetry:unknown={status:'disabled'};
  if(this.outbox?.enabled){const [counts]=await this.db.query("SELECT SUM(CASE WHEN exportStatus IN('pending','leased') THEN 1 ELSE 0 END) pending,SUM(CASE WHEN exportStatus='dead' THEN 1 ELSE 0 END) deadLetters,MAX(CASE WHEN exportStatus IN('pending','leased') THEN DATEDIFF_BIG(millisecond,createdAt,SYSUTCDATETIME()) ELSE NULL END) oldestLagMs FROM agent_events");telemetry={status:'enabled',...counts,process:this.outbox.metrics.snapshot()};}
  return {windowDays:7,telemetry,provider:{configured:Boolean(provider),name:['gemini','shopaikey','ollama','mock'].includes(provider)?provider:null,simulated:provider==='mock',credentialsRequired:!['ollama','mock'].includes(provider),credentialsPresent:provider==='mock'?this.config.get('AI_MOCK_ENABLED')==='true':provider==='ollama'?Boolean(this.config.get('OLLAMA_MODEL')):Boolean(this.config.get(provider==='shopaikey'?'SHOPAIKEY_API_KEY':'AI_API_KEY')),capabilityStatus:'not_runtime_verified',lastVerifiedAt:null},
   liveness:'handled_by_health',applicationReadiness:'sql_query_completed',aiState:provider?'configured_not_qualified':'unconfigured',executionMode:mode,runs,latency:latency[0]??{p50Ms:null,p95Ms:null,p99Ms:null},
   byFeature:byFeature.filter(r=>typeof r.feature==='string'&&/^[a-zA-Z0-9._-]{1,64}$/.test(r.feature)),agents,budget,daily,dailyCosts,
   strategies:{candidates:[...STRUCTURED_CANDIDATES],approvalRequired:true},promptRegistryEntries:AI_PROMPT_REGISTRY.length,streaming:false,timeToFirstTokenMs:null};
 }
}
