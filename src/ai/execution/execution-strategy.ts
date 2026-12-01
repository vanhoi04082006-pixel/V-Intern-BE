import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { ExecutionStrategy } from './execution-contracts';

export const STRUCTURED_CANDIDATES = ['cv-analysis','cv-role-match','interview_conversation','interview_clarification','recruitment-evaluation','sprint-plan','code_review','recommendation','replacement-advice','evaluation-assistance'] as const;
export interface StrategyApproval { datasetVersion: string; approvalId: string }
@Injectable()
export class ExecutionStrategyPolicy {
  constructor(private readonly config: ConfigService) {}
  forFeature(feature:string):ExecutionStrategy {
    if(feature==='cv-quality-screening')return 'structured';
    if(feature==='ai-mentor'||feature==='agent.knowledge-assistant')return 'agentic';
    if(!STRUCTURED_CANDIDATES.includes(feature as typeof STRUCTURED_CANDIDATES[number]))return 'agentic';
    const enabled=this.config.get<string>('AI_STRUCTURED_CANDIDATES','').split(',').map(x=>x.trim());
    if(!enabled.includes(feature))return 'agentic';
    const raw=this.config.get<string>('AI_STRATEGY_APPROVALS_JSON');if(!raw)return 'agentic';
    let approvals:unknown;try{approvals=JSON.parse(raw);}catch{throw new Error('Invalid AI_STRATEGY_APPROVALS_JSON.');}
    if(!approvals||typeof approvals!=='object'||Array.isArray(approvals))throw new Error('Invalid AI strategy approvals.');
    const approval=(approvals as Record<string,StrategyApproval>)[feature];
    if(!approval||typeof approval.datasetVersion!=='string'||typeof approval.approvalId!=='string'||!/^[a-zA-Z0-9._-]{1,100}$/.test(approval.datasetVersion)||!/^[a-zA-Z0-9._-]{1,100}$/.test(approval.approvalId))return 'agentic';
    return 'structured';
  }
}
/** Candidate receives only already-open server-qualified slots. Capacity is rechecked by the existing booking transaction. */
export function earliestFeasibleSlot<T extends {id:string;startsAt:Date;endsAt:Date;credentialsLeadMinutes?:number;minimumPreparationMinutes?:number}>(slots:readonly T[],now:Date):T|null{
  return [...slots].filter(s=>Number.isFinite(s.startsAt.getTime())&&Number.isFinite(s.endsAt.getTime())&&s.endsAt>s.startsAt&&s.startsAt.getTime()>=now.getTime()+Math.max(s.credentialsLeadMinutes??0,s.minimumPreparationMinutes??0)*60000)
    .sort((a,b)=>a.startsAt.getTime()-b.startsAt.getTime()||a.id.localeCompare(b.id))[0]??null;
}
