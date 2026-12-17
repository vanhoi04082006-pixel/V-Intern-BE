/* Synthetic, pre-authenticated interview scenarios. Business writes are dispatched once. */
'use strict';
const uuid=value=>typeof value==='string'&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(value);
const base='/api/v1/recruitment/me';
function interviewWorkload(raw){
 if(!raw||typeof raw!=='object'||Array.isArray(raw)||Object.keys(raw).some(key=>!['participants','maximumPolls'].includes(key))||!Array.isArray(raw.participants)||raw.participants.length<1||raw.participants.length>10000)throw Error('INTERVIEW_CONFIGURATION');
 const maximumPolls=raw.maximumPolls??25;if(!Number.isSafeInteger(maximumPolls)||maximumPolls<1||maximumPolls>100)throw Error('INTERVIEW_CONFIGURATION');
 let fixtureBytes=0;
 const users=new Set(),tokens=new Set(),participants=raw.participants.map(row=>{
  if(!row||typeof row!=='object'||Array.isArray(row)||Object.keys(row).some(key=>!['userId','token','roleCode','answers','followUpAnswer','expectedDecision','expectedOverallScore'].includes(key))||!uuid(row.userId)||typeof row.token!=='string'||row.token.length<1||row.token.length>16384||!/^[A-Za-z0-9_.-]+$/.test(row.token)||typeof row.roleCode!=='string'||!/^[A-Za-z0-9_-]{1,80}$/.test(row.roleCode)||!Array.isArray(row.answers)||row.answers.length!==10||[...row.answers,row.followUpAnswer].some(text=>typeof text!=='string'||!text.trim()||text.length>5000)||!['passed','failed'].includes(row.expectedDecision)||!Number.isFinite(row.expectedOverallScore)||row.expectedOverallScore<0||row.expectedOverallScore>100)throw Error('INTERVIEW_CONFIGURATION');
  for(const value of [...Object.values(row),...row.answers])if(typeof value==='string')fixtureBytes+=Buffer.byteLength(value);
  if(fixtureBytes>16777216)throw Error('INTERVIEW_FIXTURE_BUDGET');
  const userId=row.userId.toLowerCase();if(users.has(userId)||tokens.has(row.token))throw Error('DUPLICATE_INTERVIEW_SCENARIO');users.add(userId);tokens.add(row.token);return {...row,userId,answers:[...row.answers]};
 });
 const claimed=new Set();
 return {name:'ai-interview',run:async({index,fetchJson})=>{
  if(!Number.isSafeInteger(index)||index<0||index>=participants.length||typeof fetchJson!=='function')throw Error('INTERVIEW_PARTICIPANT_UNAVAILABLE');
  if(claimed.has(index))throw Error('INTERVIEW_ALREADY_DISPATCHED');claimed.add(index);
  const participant=participants[index],headers={Authorization:'Bearer '+participant.token},request=(route,method='GET',body)=>fetchJson(route,{method,headers:{...headers,...(body?{'content-type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
  const principal=await request('/api/v1/auth/me');if(principal.status!==200||principal.json?.id?.toLowerCase()!==participant.userId)throw Error('INTERVIEW_PRINCIPAL_CONTRACT');
  const started=await request(base+'/interviews','POST');
  if(started.status!==201||!uuid(started.json?.session?.id))throw Error('INTERVIEW_START_CONTRACT');
  const sessionId=started.json.session.id.toLowerCase(),route=base+'/interviews/'+sessionId;
  const checkSession=value=>{if(!value||value.id?.toLowerCase()!==sessionId||value.roleCode!==participant.roleCode||value.questionCount!==10)throw Error('INTERVIEW_SESSION_CONTEXT_CONTRACT');};
  checkSession(started.json.session);if(started.json.session.status!=='in_progress')throw Error('INTERVIEW_START_CONTRACT');
  const mainIds=new Set(),followUpIds=new Set();let answered=0,complete=false,latestMainId=null;
  for(let turn=0;turn<13;turn++){
   let view=await request(route+'/conversation/next','POST');
   const checkView=()=>{
    if(![200,201].includes(view.status))throw Error('INTERVIEW_CONVERSATION_HTTP_CONTRACT');
    checkSession(view.json?.session);if(view.json.session.status!=='in_progress'||view.json.answeredCount!==answered||!Array.isArray(view.json.messages))throw Error('INTERVIEW_CONVERSATION_CONTEXT_CONTRACT');
    assertNoPrivateEvidence(view.json);
   };
   checkView();
   for(let poll=0;view.json.currentQuestion?.status==='generating';poll++){
    if(poll>=maximumPolls)throw Error('SAFE_STOP_INTERVIEW_POLL_BUDGET');
    view=await request(route+'/conversation');checkView();
   }
   const question=view.json.currentQuestion;
   if(question===null){if(answered!==10)throw Error('INTERVIEW_INCOMPLETE_CONTRACT');complete=true;break;}
   if(!question||!uuid(question.id)||question.status!=='ready')throw Error('INTERVIEW_QUESTION_CONTRACT');
   const questionId=question.id.toLowerCase();let saved;
   if(question.kind==='main'){
    if(answered>=10||question.position!==answered+1||mainIds.has(questionId))throw Error('INTERVIEW_DUPLICATE_OR_STALE_QUESTION');
    mainIds.add(questionId);latestMainId=questionId;saved=await request(route+'/answers/'+questionId,'PUT',{answerText:participant.answers[answered]});
    if(saved.status!==200||!uuid(saved.json?.id)||saved.json?.sessionQuestionId?.toLowerCase()!==questionId)throw Error('INTERVIEW_ANSWER_CONTRACT');answered++;
   }else if(question.kind==='follow_up'){
    if(questionId!==latestMainId||question.position!==answered||followUpIds.has(questionId)||followUpIds.size>=2)throw Error('INTERVIEW_DUPLICATE_OR_STALE_FOLLOW_UP');
    followUpIds.add(questionId);saved=await request(route+'/follow-ups/'+questionId,'PUT',{answerText:participant.followUpAnswer});
    if(saved.status!==200||saved.json?.saved!==true)throw Error('INTERVIEW_FOLLOW_UP_CONTRACT');
   }else throw Error('INTERVIEW_QUESTION_CONTRACT');
  }
  if(!complete)throw Error('INTERVIEW_TURN_BUDGET');
  const submitted=await request(route+'/submit','POST');if(submitted.status!==200)throw Error('INTERVIEW_SUBMIT_HTTP_CONTRACT');
  let session=submitted.json?.session;checkSession(session);
  if(submitted.json.errorCode||session.status==='evaluation_failed')throw Error('INTERVIEW_EVALUATION_TECHNICAL_FAILURE');
  for(let poll=0;session.status!=='completed';poll++){
   if(!['submitted','evaluating'].includes(session.status))throw Error('INTERVIEW_EVALUATION_TECHNICAL_FAILURE');
   if(poll>=maximumPolls)throw Error('SAFE_STOP_INTERVIEW_EVALUATION_POLL_BUDGET');
   const current=await request(route);if(current.status!==200)throw Error('INTERVIEW_SESSION_HTTP_CONTRACT');session=current.json;checkSession(session);
  }
  const checkResult=result=>{if(!result||!uuid(result.id)||result.sessionId?.toLowerCase()!==sessionId||result.decision!==participant.expectedDecision||!Number.isFinite(result.overallScore)||Math.abs(result.overallScore-participant.expectedOverallScore)>.01)throw Error('INTERVIEW_RESULT_CONTRACT');};
  if(submitted.json.result)checkResult(submitted.json.result);
  const result=await request(base+'/result');if(result.status!==200)throw Error('INTERVIEW_RESULT_HTTP_CONTRACT');checkResult(result.json);
 }};
}
function assertNoPrivateEvidence(value){
 const queue=[{value,depth:0}];let count=0;
 while(queue.length){const item=queue.pop();if(++count>10000||item.depth>16)throw Error('INTERVIEW_VIEW_BUDGET');if(!item.value||typeof item.value!=='object')continue;
  for(const [key,child]of Object.entries(item.value)){if(['rubric','rubricSnapshot','expectedAnswer','expectedConcepts','scoringGuide'].includes(key))throw Error('INTERVIEW_PRIVATE_EVIDENCE_EXPOSED');if(child&&typeof child==='object')queue.push({value:child,depth:item.depth+1});}
 }
}
module.exports={interviewWorkload};
