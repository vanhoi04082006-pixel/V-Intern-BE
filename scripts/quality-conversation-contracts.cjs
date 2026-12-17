/* Provider-contract evaluation of partial synthetic transcripts, never a persisted interview session. */
const crypto=require('node:crypto');
const prompts=require('../dist/recruitment/interview-generation-prompts');
const {INTERVIEWER_OUTPUT_SCHEMA,validateInterviewerResponse,openingGreeting,stripLeadingGreeting}=require('../dist/recruitment/conversation-policy');
const {FOLLOW_UP_SCHEMA,validateFollowUp}=require('../dist/recruitment/interview-follow-up.service');
const contextVersion='conversation-fragment-v1';
function conversationContracts(input){
 // Reuse the exact bounded type-tagged transcript validation; require lazily
 // because the parent collector also calls this pure adapter.
 const evaluated=require('./collect-quality-corpus.cjs').interviewTranscriptInput(input),questions=input.turns.filter(turn=>turn.type==='question');
 if(questions.length>10)throw Error('QUALITY_CONVERSATION_INPUT_INVALID');
 const contracts=[];
 for(let index=0;index<questions.length;index++){
  const question=questions[index],position=index+1,previousAnswers=evaluated.questions.slice(0,index).map((prior,i)=>({question:prior.prompt,answer:evaluated.answers[i].answerText})).slice(-3),isFirstQuestion=position===1&&previousAnswers.length===0;
  contracts.push({questionId:question.questionId,roleCode:input.roleCode,feature:'interview_conversation',promptVersion:'interview-chat-v3',request:{task:'interview_next_question',schemaName:'InterviewQuestionMessage',outputSchema:INTERVIEWER_OUTPUT_SCHEMA,validate:validateInterviewerResponse,systemPrompt:prompts.INTERVIEW_NEXT_QUESTION_PROMPT,input:{role:input.roleCode,phase:'technical',position,total:10,plannedQuestion:question.text,isFirstQuestion,previousAnswers},modelOptions:{temperature:0.3,maxOutputTokens:2048}}});
  const group=input.turns.slice(input.turns.indexOf(question)+1,questions[index+1]?input.turns.indexOf(questions[index+1]):undefined),clarification=group.find(turn=>turn.type==='clarification'&&turn.speaker==='candidate');
  if(clarification)contracts.push({questionId:question.questionId,roleCode:input.roleCode,feature:'interview_clarification',promptVersion:'interview-clarify-v4',request:{task:'clarify_interview_question',schemaName:'InterviewClarification',outputSchema:INTERVIEWER_OUTPUT_SCHEMA,validate:validateInterviewerResponse,systemPrompt:prompts.INTERVIEW_CLARIFICATION_PROMPT,input:{question:question.text,role:input.roleCode,clarificationRequest:clarification.text.trim()||null},modelOptions:{temperature:0.1,maxOutputTokens:2048}}});
  if(evaluated.answers[index].answerText)contracts.push({questionId:question.questionId,roleCode:input.roleCode,feature:'interview_conversation',promptVersion:'interview-follow-up-v2',request:{task:'interview_follow_up',schemaName:'InterviewFollowUp',outputSchema:FOLLOW_UP_SCHEMA,validate:validateFollowUp,systemPrompt:prompts.INTERVIEW_FOLLOW_UP_PROMPT,input:{role:input.roleCode,question:question.text,answer:evaluated.answers[index].answerText,rubric:{phase:'technical'}},modelOptions:{temperature:0.2,maxOutputTokens:1024}}});
 }
 return contracts;
}
function presentConversationOutput(contract,raw){
 const data=contract.request.validate(raw);
 if(contract.request.task==='interview_follow_up')return {needsFollowUp:data.needsFollowUp,message:data.needsFollowUp?stripLeadingGreeting(data.message):''};
 return {message:contract.request.task==='interview_next_question'&&contract.request.input.isFirstQuestion?`${openingGreeting(contract.roleCode)} ${stripLeadingGreeting(data.message)}`:stripLeadingGreeting(data.message)};
}
async function collectConversation(input,ai,record,checkpoint=()=>{}){
 const contracts=conversationContracts(input),generatedQuestions=new Map();
 record.conversationContext={contextVersion,contextHash:crypto.createHash('sha256').update(JSON.stringify({contextVersion,caseKey:input.caseKey,contracts:contracts.map(contract=>({feature:contract.feature,promptVersion:contract.promptVersion,input:contract.request.input}))})).digest('hex'),scope:'Partial technical transcript fragments using ten-slot production question protocol; no complete ten-question session, persisted domain state or authorization claim',rubricSource:'Synthetic phase-only rubric; private expected answers and corpus reference labels are excluded. Relevance, leakage and follow-up appropriateness require human review.'};record.conversationOutputs=[];checkpoint();
 for(const contract of contracts){
  const actual=contract.request.task==='interview_follow_up'?{...contract,request:{...contract.request,input:{...contract.request.input,question:generatedQuestions.get(contract.questionId)??contract.request.input.question}}}:contract;
  const outcome=await ai.generateStructuredWithRun({feature:actual.feature,promptVersion:actual.promptVersion,request:actual.request}),output=presentConversationOutput(actual,outcome.data);
  if(actual.request.task==='interview_next_question')generatedQuestions.set(actual.questionId,output.message);
  record.conversationOutputs.push({questionId:actual.questionId,task:actual.request.task,promptVersion:actual.promptVersion,output});checkpoint();
 }
}
module.exports={conversationContracts,presentConversationOutput,collectConversation};
