export type RecoveryPolicy = 'durable-resume' | 'fresh-context' | 'synchronous-retry' | 'fail-safe' | 'human-review';
export interface RecoveryRequirement{policy:RecoveryPolicy;requiredVersions:readonly string[];automatic:boolean;approvalRequired:boolean}
const policies:Record<string,RecoveryRequirement>={
 'cv-quality-screening':{policy:'durable-resume',requiredVersions:['cvRevision','rubricVersion','documentHash'],automatic:true,approvalRequired:false},
 'cv-analysis':{policy:'durable-resume',requiredVersions:['cvRevision','documentHash'],automatic:true,approvalRequired:false},
 'cv-role-match':{policy:'fresh-context',requiredVersions:['cvRevision','roleCatalogHash'],automatic:false,approvalRequired:false},
 'interview-coordination':{policy:'fresh-context',requiredVersions:['applicationRevision','availability'],automatic:false,approvalRequired:false},
 'interview_conversation':{policy:'synchronous-retry',requiredVersions:['questionVersion','turnPosition'],automatic:false,approvalRequired:false},
 'interview_clarification':{policy:'synchronous-retry',requiredVersions:['questionVersion','turnPosition'],automatic:false,approvalRequired:false},
 'recruitment-evaluation':{policy:'durable-resume',requiredVersions:['answersHash','rubricHash'],automatic:true,approvalRequired:false},
 'sprint-plan':{policy:'fresh-context',requiredVersions:['sessionVersion','blueprintVersion','teamHash'],automatic:false,approvalRequired:true},
 'code_review':{policy:'human-review',requiredVersions:['headSha','suiteDigest','taskVersion'],automatic:false,approvalRequired:true},
 'ai-mentor':{policy:'fail-safe',requiredVersions:['conversationGeneration','messageSeq'],automatic:false,approvalRequired:false},
 'recommendation':{policy:'fresh-context',requiredVersions:['metricsHash','periodVersion'],automatic:false,approvalRequired:false},
 'replacement-advice':{policy:'human-review',requiredVersions:['incidentVersion','candidateSetHash'],automatic:false,approvalRequired:true},
 'evaluation-assistance':{policy:'human-review',requiredVersions:['evaluationVersion','criteriaHash'],automatic:false,approvalRequired:true},
 'agent.knowledge-assistant':{policy:'durable-resume',requiredVersions:['promptVersion','policyVersion','graphVersion'],automatic:true,approvalRequired:false},
};
export function recoveryRequirement(feature:string):RecoveryRequirement{return structuredClone(policies[feature]??{policy:'fail-safe',requiredVersions:[],automatic:false,approvalRequired:true});}
export function mayResume(input:{feature:string;cancelled:boolean;deadline:string;now:Date;previousVersions:Record<string,string>;currentVersions:Record<string,string>;remainingAttempts:number;unknownDispatchedOutcome:boolean}){
 const policy=recoveryRequirement(input.feature);
 const deadline=Date.parse(input.deadline),now=input.now.getTime();
 if(input.cancelled||!Number.isFinite(deadline)||!Number.isFinite(now)||deadline<=now||!Number.isSafeInteger(input.remainingAttempts)||input.remainingAttempts<1||input.unknownDispatchedOutcome)return {allowed:false,reason:'TERMINAL_OR_UNKNOWN_OUTCOME',policy};
 if(policy.requiredVersions.some(k=>!input.previousVersions[k]||input.previousVersions[k]!==input.currentVersions[k]))return {allowed:false,reason:'CONTEXT_VERSION_CHANGED',policy};
 return {allowed:policy.policy==='durable-resume',reason:policy.policy==='durable-resume'?'SAME_CONTEXT_RESUME':'EXPLICIT_DOMAIN_ACTION_REQUIRED',policy};
}
