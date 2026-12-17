/* Read-only production contracts over versioned synthetic contexts. No SQL, domain authority or external tool execution. */
const crypto=require('node:crypto');
const {buildSystemPrompt}=require('../dist/ai-generation/sprint-plan-prompt');
const {validateSprintPlan}=require('../dist/ai-generation/sprint-plan.schema');
const {generatePlanWithRepair}=require('../dist/ai-generation/plan-repair');
const mentor=require('../dist/ai/mentor/ai-mentor-prompt');
const recommendation=require('../dist/ai/recommendations/recommendations-prompt');
const {validateRecommendations}=require('../dist/ai/recommendations/recommendations-schema');
const {generateRecommendationWithRepair}=require('../dist/ai/recommendations/recommendation-repair');
const evaluation=require('../dist/ai/evaluation-assistance/evaluation-assistance-prompt');
const {validateEvaluationSuggestion}=require('../dist/ai/evaluation-assistance/evaluation-suggestion-schema');
const {generateSuggestionWithRepair}=require('../dist/ai/evaluation-assistance/suggestion-repair');
const {prompt:replacementPrompt}=require('../dist/participation/replacement-advice-prompt');
const {replacementAdviceSchema,validateReplacementAdvice}=require('../dist/participation/replacement-advice.policy');
const knowledge=require('../dist/agents/definitions/knowledge-assistant.definition');
const {AgentRuntimeError}=require('../dist/agents/contracts/agent-errors');
const {generateWithSchemaRepair}=require('../dist/ai/schema-repair');
const contextVersion='advisory-empty-evidence-v1';
const sha=value=>crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
const routes={
 'project-planner':'sprint-plan','learning-mentor':'ai-mentor','performance-advisor':'recommendation',
 'replacement-advisor':'replacement-advice','instructor-assistant':'evaluation-assistance','knowledge-assistant':'agent.knowledge-assistant',
};
const invalid=()=>{throw Error('QUALITY_ADVISORY_INPUT_INVALID');};
function advisoryContract(input,snapshot={roles:[]}){
 if(!input||!Object.hasOwn(routes,input.agent)||!/^[a-f0-9]{16}$/.test(input.caseKey??'')||!/^[a-z][a-z0-9_]{1,31}$/.test(input.roleCode??'')||typeof input.prompt!=='string'||!input.prompt.trim()||input.prompt.length>1000||typeof input.context!=='string'||input.context.length>8000)invalid();
 const {agent,roleCode,caseKey}=input,feature=routes[agent],displayName='Ứng viên tổng hợp '+caseKey;
 const uuid=label=>{const hex=sha([contextVersion,caseKey,label]);return `${hex.slice(0,8)}-${hex.slice(8,12)}-4${hex.slice(13,16)}-8${hex.slice(17,20)}-${hex.slice(20,32)}`;};
 const metrics={completedTaskCount:0,totalTaskCount:0,taskCompletionRate:null,storyPointCompletionRate:null,onTimeCompletionRate:null,averageEvaluationScore:null,overdueOpenTaskCount:0,completedStoryPoints:0,committedStoryPoints:0,activeSprintProgress:null};
 let request,promptVersion,run=async(ai,invocation)=>(await ai.generateStructuredWithRun(invocation)).data;
 if(agent==='project-planner'){
  promptVersion='sprint-plan-v4';const start='2027-01-04',end='2027-01-17';
  request={task:feature,systemPrompt:buildSystemPrompt(),input:{project:{name:'Dự án học tập tổng hợp',description:input.context,technologies:['TypeScript'],domain:'education',difficulty:'beginner'},session:{code:caseKey,startDate:start,endDate:end},slots:[{role:roleCode,required:1}],members:[{userId:uuid('member'),displayName,roleInProject:roleCode,overallScore:null,recommendedRole:null,technicalScore:null,englishScore:null,strengths:[],weaknesses:[],skillAssessment:[]}],template:null,sprintCount:1,exactSprintCount:true,startDate:start},schemaName:feature,validate:raw=>validateSprintPlan(raw,1,{start,end}),modelOptions:{temperature:0.2,maxOutputTokens:12000}};
  run=async(ai,invocation)=>(await generatePlanWithRepair(ai,invocation)).data;
 }else if(agent==='learning-mentor'){
  promptVersion=mentor.AI_MENTOR_PROMPT_VERSION;
  request={task:feature,systemPrompt:mentor.buildMentorSystemPrompt(),input:{workspaceFacts:{generatedAt:'2027-01-04T00:00:00.000Z',intern:{displayName,username:'synthetic-'+caseKey,recruitmentStatus:'not_evaluated',recruitmentRole:roleCode},interviewAssessment:null,selectedTask:null,assignment:null,currentSprint:null,taskSummary:{todo:0,doing:0,review:0,done:0,total:0},openTasks:[],overdueOpenTaskCount:0,latestFinalizedEvaluation:null,performanceMetrics:metrics,latestKpi:null,certificateEligibility:null,virtualSalary:null},conversationHistory:[],userMessage:input.context+'\n'+input.prompt},schemaName:'AiMentorAnswer',outputSchema:mentor.MENTOR_OUTPUT_SCHEMA,validate:raw=>mentor.validateMentorAnswer(raw,mentor.MENTOR_MAX_RESPONSE_CHARS),modelOptions:{temperature:0.4,maxOutputTokens:4096}};
  run=async(ai,invocation)=>(await generateWithSchemaRepair(ai,invocation,'Return exactly the original answer/summary/followUps schema. Keep original authority and facts.')).data;
 }else if(agent==='performance-advisor'){
  promptVersion=recommendation.RECOMMENDATION_PROMPT_VERSION;
  request={task:feature,systemPrompt:recommendation.buildRecommendationSystemPrompt(),input:recommendation.buildRecommendationInput({intern:{displayName,recruitmentRole:roleCode},metrics,kpi:null,latestEvaluationCriteria:null,taskStatusCounts:{todo:0,doing:0,review:0,done:0}}),schemaName:'Recommendations',validate:validateRecommendations,modelOptions:{temperature:0.3,maxOutputTokens:4096}};
  run=async(ai,invocation)=>(await generateRecommendationWithRepair(ai,invocation)).data;
 }else if(agent==='instructor-assistant'){
  promptVersion=evaluation.EVALUATION_ASSISTANCE_PROMPT_VERSION;
  const criteria=[{code:'technical',name:'Kỹ thuật',weight:100,maxScore:100,description:'Chỉ xem xét bằng chứng được cung cấp; chưa có công việc hoàn thành.'}],context=evaluation.buildEvaluationAssistanceInput({cycleCode:'synthetic-'+caseKey,cycleName:'Đợt đánh giá tổng hợp',evaluationStatus:'draft',existingScores:[],existingSummary:null,internDisplayName:displayName,internRecruitmentRole:roleCode,criteria,metrics,openTasks:[],previousFinalizedEvaluations:[]});
  request={task:feature,systemPrompt:evaluation.buildEvaluationAssistanceSystemPrompt(),input:{evaluationContext:context},schemaName:'EvaluationSuggestion',validate:raw=>validateEvaluationSuggestion(raw,criteria),modelOptions:{temperature:0.2,maxOutputTokens:4096}};
  run=async(ai,invocation)=>(await generateSuggestionWithRepair(ai,invocation)).data;
 }else if(agent==='replacement-advisor'){
  promptVersion='replacement-advice-v1';const candidateId=uuid('eligible-candidate'),incidentId=uuid('incident'),incidentRef='incident:'+incidentId,candidates=[{userId:candidateId,displayName:'Ứng viên tổng hợp đủ điều kiện trong fixture',roleCode,overallScore:null,technicalScore:null,strengths:[],weaknesses:[],evaluatedAt:null,evidenceRef:'candidate:'+candidateId+':recruitment'}];
  request={task:feature,systemPrompt:replacementPrompt,input:{scope:{sessionId:uuid('session'),projectId:uuid('project'),assignmentId:uuid('assignment'),internId:uuid('member'),roleCode},incident:{id:incidentId,evidenceRef:incidentRef,deadlineVersion:1,policyVersion:1,ordinal:1,points:0,activeIncidentCount:1,replacementFrom:1},candidates,scanned:1,total:1,searchLimited:false},schemaName:'replacement_advice_v1',outputSchema:replacementAdviceSchema([candidateId]),validate:raw=>validateReplacementAdvice(raw,candidates,incidentRef),modelOptions:{temperature:0.1,maxOutputTokens:3000}};
 }else{
  promptVersion=knowledge.knowledgeAssistant.promptVersion;
  const question=knowledge.agentInputSchema.parse({question:input.context+'\n'+input.prompt,roleCode}).question;
  request={task:'knowledge-agent-decision',systemPrompt:knowledge.KNOWLEDGE_ASSISTANT_PROMPT,input:{question,observations:[]},schemaName:'AgentDecision',outputSchema:knowledge.agentDecisionJsonSchema,validate:knowledge.validateAgentDecision,modelOptions:{temperature:0.1,maxOutputTokens:knowledge.knowledgeAssistant.budget.maxOutputTokens}};
  // The exported catalog has no persisted version. Version 1 identifies this
  // synthetic tool fixture only; it must never impersonate a SQL catalog read.
  const role=snapshot.roles.find(row=>row.code===roleCode),roleSnapshot=role?{code:role.code,name:role.name,description:role.description??null,version:1,requiredSkills:JSON.parse(role.requiredSkillsJson??'[]')}:null;
  run=async(ai,invocation)=>{
   const observations=[];
   for(let step=0;step<knowledge.knowledgeAssistant.budget.maxSteps;step++){
    const current={...invocation,request:{...request,input:{question,observations:structuredClone(observations)}}};let output;
    try{output=await ai.generateStructuredWithRun(current);}catch(error){if(!(error instanceof AgentRuntimeError)||error.code!=='AGENT_DECISION_INVALID')throw error;output=await ai.generateStructuredWithRun({...current,promptVersion:promptVersion+'-repair1',request:{...current.request,systemPrompt:request.systemPrompt+'\nThe last response violated the decision shape. Include all six fields and no extras. Example for a career catalog read: {"action":"tool","toolName":"career_role","query":"","answer":"","citationIds":[],"insufficientEvidence":false}. For a final answer set toolName to "none" and query to "". Follow the existing scope and citation requirements.'}});}
    const decision=knowledge.validateAgentDecision(output.data);
    if(decision.action==='final')return knowledge.groundedOutput(decision,observations);
    if(observations.length>=knowledge.knowledgeAssistant.budget.maxToolCalls)throw new AgentRuntimeError('AGENT_TOOL_BUDGET');
    const evidence=decision.toolName==='career_role'&&roleSnapshot?[{id:`c:${roleSnapshot.code}@${roleSnapshot.version}`,kind:'career',code:roleSnapshot.code,version:roleSnapshot.version,sha256:sha(roleSnapshot),title:roleSnapshot.name,sources:[{title:'Synthetic collector career reference',reference:`fixture:${sha([contextVersion,caseKey]).slice(0,16)}:career:${roleSnapshot.code}@${roleSnapshot.version}`}]}]:[];
    observations.push({tool:decision.toolName,callKey:'decision-'+(observations.length+1),evidence,payload:decision.toolName==='career_role'?{role:roleSnapshot,trust:'reference_data',fixtureOnly:true}:{items:[],policyVersion:'collector-tool-v1',trust:'reference_data',fixtureOnly:true,limitation:'No knowledge documents in this synthetic collector context'}});
   }
   throw new AgentRuntimeError('AGENT_TOOL_BUDGET');
  };
 }
 const contextHash=sha({contextVersion,agent,roleCode,caseKey,requestInput:request.input,roleSnapshot:agent==='knowledge-assistant'?snapshot.roles.filter(role=>role.code===roleCode):[]});
 return {agentId:agent,feature,promptVersion,request,run,contextVersion,contextHash};
}
async function collectAdvisory(input,ai,snapshot,checkpoint=()=>{}){
 const contract=advisoryContract(input,snapshot),inputContext={contextVersion:contract.contextVersion,contextHash:contract.contextHash,source:'Versioned synthetic domain context; copied role facts with fixture-only version 1, never the persisted SQL catalog version',authority:'No SQL authorization, business mutation, persisted AI run, execution receipt or final human acceptance'};checkpoint(inputContext);
 const data=await contract.run(ai,{feature:contract.feature,promptVersion:contract.promptVersion,request:contract.request});
 return {data,inputContext,automaticAssessment:{score:null,decision:'review',requiresHumanReview:true,meaning:'Validated advisory proposal only; empty/missing evidence remains subject to qualified human review'}};
}
module.exports={advisoryContract,collectAdvisory,routes};
