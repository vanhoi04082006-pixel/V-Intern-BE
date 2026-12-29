/** Metadata lives centrally; executable domain instructions remain beside their business validators. */
export interface PromptDescriptor {id:string;version:string;feature:string;owner:string;source:string;context:string[];output:string;capabilities:readonly ('text'|'pdf'|'json')[];safety:readonly string[]}
const safety=['server-owned authorization','untrusted input/reference data','domain output validation','no autonomous business mutations'] as const;
const prompt=(id:string,version:string,feature:string,source:string,context:string[],output:string,pdf=false):PromptDescriptor=>Object.freeze({id,version,feature,owner:source.split('/')[0],source,context,output,capabilities:pdf?['pdf','json']as const:['text','json']as const,safety});
export const AI_PROMPT_REGISTRY:readonly PromptDescriptor[]=Object.freeze([
 prompt('cv-quality','cv-quality-v2','cv-quality-screening','applications/cv-screening.service.ts',['PDF','segments','public rubric'],'four bounded criteria and evidence',true),
 prompt('cv-facts','cv-analysis-v3','cv-analysis','applications/intake-agents.service.ts',['authorized CV segments'],'facts with valid evidence indices'),
 prompt('role-match','cv-role-match-v2','cv-role-match','applications/intake-agents.service.ts',['facts','published open role catalog'],'allowed role and fact indices'),
 prompt('slot-selection','interview-coordination-v1','interview-coordination','applications/intake-agents.service.ts',['qualified open slots'],'allowed slot or null'),
 prompt('interview-next','interview-chat-v3','interview_conversation','recruitment/interview-conversation.service.ts',['current question','authorized interview'],'question without answer leakage'),
 prompt('interview-clarify','interview-clarify-v4','interview_clarification','recruitment/interview-conversation.service.ts',['current question','clarification'],'bounded clarification'),
 prompt('interview-follow-up','interview-follow-up-v2','interview_conversation','recruitment/interview-follow-up.service.ts',['current answer','question rubric'],'one relevant follow-up or skip'),
 prompt('recruitment-evaluation','recruitment-evaluation-v6','recruitment-evaluation','recruitment/recruitment-prompt.ts',['answers','rubric','CV facts'],'validated rubric assessment'),
 prompt('sprint-plan','sprint-plan-v4','sprint-plan','ai-generation/ai-generation.service.ts',['blueprint','session','team'],'validated sprint/milestone draft'),
 prompt('code-review','code-review-v5','code_review','code-review/code-review.service.ts',['immutable SHA source','signed trusted runner'],'rubric/findings/limitations'),
 prompt('mentor','ai-mentor-v3','ai-mentor','ai/mentor/ai-mentor-prompt.ts',['own workspace','bounded own history'],'answer/summary/followUps'),
 prompt('performance-advice','performance-recommendation-v2','recommendation','ai/recommendations/recommendations-prompt.ts',['deterministic metrics'],'advisory recommendations'),
 prompt('replacement-advice','replacement-advice-v1','replacement-advice','participation/replacement-advice.service.ts',['eligible candidates','incident evidence'],'allowed candidate or null'),
 prompt('instructor-assistance','evaluation-assistance-v2','evaluation-assistance','ai/evaluation-assistance/evaluation-assistance-prompt.ts',['criteria','own intern metrics'],'draft criterion suggestions'),
 prompt('report-suggestions','report-suggestion-v1','report-suggestions','reports/report-suggestions.ts',['audience','allowed indicator titles'],'short report outlines without personal data or counts'),
 prompt('business-decision','business-{agentId}-v1','agent.business.decision','agents/definitions/business-agents.ts',['task hint','scoped observations'],'tool/final with bounded query'),
 prompt('knowledge-decision','knowledge-assistant-v1','agent.knowledge-assistant','agents/definitions/knowledge-assistant.definition.ts',['question','authorized observations'],'strict flat decision and allowed citations'),
 prompt('domain-repair','{domainPromptVersion}-repair1','schema-repair','ai/schema-repair.ts',['original authorized context','bounded validation feedback'],'same original domain schema'),
 prompt('knowledge-repair','knowledge-assistant-v1-repair1','agent.knowledge-assistant','agents/runtime/agent-runtime.service.ts',['same observations','shape diagnostic'],'same strict decision schema'),
 prompt('pilot-cv','script-local-v1','evaluation.pilot.cv','../scripts/shopaikey-text-pilot.ts',['synthetic segments'],'exact evidence oracle'),
 prompt('pilot-replacement','script-local-v1','evaluation.pilot.replacement','../scripts/shopaikey-text-pilot.ts',['synthetic candidates'],'exact eligible candidate oracle'),
 prompt('pilot-review','script-local-v1','evaluation.pilot.review','../scripts/shopaikey-text-pilot.ts',['synthetic comparison bug'],'exact line/value oracle'),
 prompt('readiness-smoke','script-local-v1','evaluation.readiness','../scripts/shopaikey-readiness.ts',['synthetic given word'],'one-field reply'),
 prompt('live-holdout','script-local-v1','evaluation.business-holdout','../test/business-agent-live.cjs',['synthetic holdout question','scoped references'],'answer/limitations/sourceCodes'),
]);
export function promptLineage(feature:string,domainVersion:string){return {domainPromptVersion:domainVersion,promptIds:AI_PROMPT_REGISTRY.filter(p=>p.feature===feature).map(p=>p.id)};}
