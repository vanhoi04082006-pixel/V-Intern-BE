import { ConfigService } from '@nestjs/config';
import { createHash } from 'node:crypto';
import { BUSINESS_AGENTS } from '../definitions/business-agents';
import { knowledgeAssistant } from '../definitions/knowledge-assistant.definition';
import { AI_PROMPT_REGISTRY } from '../../ai/evaluation/prompt-registry';
const uuid=(x:unknown):x is string=>typeof x==='string'&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(x);
const prompts = new Set([...AI_PROMPT_REGISTRY.map(p=>p.version),...BUSINESS_AGENTS.map(p=>p.promptVersion),knowledgeAssistant.promptVersion]);
const features = new Set([...AI_PROMPT_REGISTRY.map(p=>p.feature),...BUSINESS_AGENTS.flatMap(p=>[p.id,...p.features]),knowledgeAssistant.id]);
const promptVersion=(x:unknown):x is string=>typeof x==='string'&&(prompts.has(x)||(x.endsWith('-repair1')&&prompts.has(x.slice(0,-8))));
const policyVersion=(x:unknown):x is string=>typeof x==='string'&&([knowledgeAssistant.policyVersion,'business-agent-v1'].includes(x)||/^shopv1-[a-f0-9]{24}$/.test(x));
export type ExportEnvironment='test'|'dev'|'staging'|'prod';
export interface EventContext{runId:string;eventId:string;event:string;environment:ExportEnvironment;createdAt:Date;agentId:string;promptVersion:string;policyVersion:string;requestId?:string;executionId?:string}
export interface SafeExportEvent{schemaVersion:1;eventId:string;workflowId:string;requestId:string;executionId:string;attemptId?:string;spanId:string;kind:string;environment:ExportEnvironment;featureId:string;agentId:string;domainPromptVersion:string;modelPolicyVersion:string;[key:string]:unknown}
export function buildSafeExportEvent(context:EventContext,input:Record<string,unknown>):SafeExportEvent{
 const names:Record<string,string>={started:'workflow.started',model:'llm.completed',tool:'tool.completed',retrieval:'retrieval.completed',succeeded:'workflow.completed',failed:'workflow.failed',cancelled:'workflow.cancelled'};
 const agentId=BUSINESS_AGENTS.some(a=>a.id===context.agentId)||context.agentId===knowledgeAssistant.id?context.agentId:'unavailable';
 const executionId=uuid(context.executionId)?context.executionId.toLowerCase():uuid(input.executionId)?input.executionId.toLowerCase():context.runId.toLowerCase();
 const result:SafeExportEvent={schemaVersion:1,eventId:context.eventId,workflowId:executionId,requestId:uuid(context.requestId)?context.requestId.toLowerCase():uuid(input.requestId)?input.requestId.toLowerCase():context.runId.toLowerCase(),executionId,spanId:context.eventId,kind:names[context.event]??'workflow.event',environment:context.environment,featureId:agentId,agentId,domainPromptVersion:promptVersion(context.promptVersion)?context.promptVersion:'unavailable',modelPolicyVersion:policyVersion(context.policyVersion)?context.policyVersion:'unavailable'};
 if(uuid(input.attemptId))result.attemptId=input.attemptId.toLowerCase();
 if(typeof input.featureId==='string'&&features.has(input.featureId))result.featureId=input.featureId;
 if(promptVersion(input.domainPromptVersion))result.domainPromptVersion=input.domainPromptVersion;
 for(const key of ['steps','inputTokens','outputTokens','billedOutputTokens','latencyMs','evidenceCount','estimatedMicrocredits']){const n=input[key];if(typeof n==='number'&&Number.isSafeInteger(n)&&n>=0&&n<=Number.MAX_SAFE_INTEGER)result[key]=n;}
 for(const key of ['model','requestedModel']){const x=input[key];if(typeof x==='string'&&/^(?:gemini-|gpt[-:])[a-z0-9.:-]{1,120}$/.test(x))result[key]=x;}
 if(typeof input.errorCode==='string'&&/^(AI|AGENT|KNOWLEDGE)_[A-Z_]{1,55}$/.test(input.errorCode))result.errorCode=input.errorCode;
 if(typeof input.fallbackUsed==='boolean')result.fallbackUsed=input.fallbackUsed;
 return result;
}
export function sampledWorkflow(environment:string,id:string,rate:number){if(!Number.isFinite(rate)||rate<0||rate>1)throw Error('Invalid telemetry sample rate');return parseInt(createHash('sha256').update(environment+':'+id.toLowerCase()).digest('hex').slice(0,8),16)/0x100000000<rate;}
export function exportDestination(config:ConfigService){
 const environment=config.get<string>('LANGSMITH_ENVIRONMENT'),project=environment?config.get<string>('LANGSMITH_PROJECT_'+environment.toUpperCase()):undefined;
 const endpoint=config.get<string>('LANGSMITH_ENDPOINT','https://api.smith.langchain.com'),key=config.get<string>('LANGSMITH_API_KEY');
 if(config.get<string>('AGENT_LANGSMITH_ENABLED')!=='true'||!key||!environment||!['test','dev','staging','prod'].includes(environment)||!project||!/^[a-zA-Z0-9._-]{1,100}$/.test(project)||!['https://api.smith.langchain.com','https://eu.api.smith.langchain.com','https://apac.api.smith.langchain.com','https://aws.api.smith.langchain.com'].includes(endpoint))return null;
 return {environment:environment as ExportEnvironment,project,endpoint,key};
}
