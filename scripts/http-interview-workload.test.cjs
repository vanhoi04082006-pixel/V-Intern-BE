const test=require('node:test'),assert=require('node:assert/strict');
const {interviewWorkload}=require('./http-interview-workload.cjs');
const uuid=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0'),session=uuid(100),user=uuid(1);
const input=()=>({participants:[{userId:user,token:'synthetic.fixture.token',roleCode:'fixture-frontend',answers:Array.from({length:10},(_,n)=>'Synthetic answer '+(n+1)),followUpAnswer:'Synthetic supporting example',expectedDecision:'passed',expectedOverallScore:80}],maximumPolls:3});
function dispatcher({followUps=false,edit=()=>{},submitError=false,participantId=user,sessionId=session,token='synthetic.fixture.token'}={}){
 const calls=[],saved=[],seenFollowUps=new Set();let answered=0;
 return {calls,saved,fetchJson:async(route,init={})=>{
  calls.push({route,method:init.method??'GET'});assert.equal(init.headers.Authorization,'Bearer '+token);
  let response;
  if(route==='/api/v1/auth/me')response={status:200,json:{id:participantId.toUpperCase()}};
  else if(route==='/api/v1/recruitment/me/interviews')response={status:201,json:{session:{id:sessionId,status:'in_progress',roleCode:'fixture-frontend',questionCount:10},questions:[]}};
  else if(route.endsWith('/conversation/next')||route.endsWith('/conversation')){
   const supplementary=followUps&&[3,4].includes(answered)&&!seenFollowUps.has(answered);
   response={status:route.endsWith('/next')?201:200,json:{session:{id:sessionId,status:'in_progress',roleCode:'fixture-frontend',questionCount:10},answeredCount:answered,messages:[],currentQuestion:answered===10?null:{id:uuid(200+(supplementary?answered:answered+1)),position:supplementary?answered:answered+1,kind:supplementary?'follow_up':'main',status:'ready'}}};
  }else if(route.includes('/answers/')){answered++;saved.push(JSON.parse(init.body));response={status:200,json:{id:uuid(400+answered),sessionQuestionId:uuid(200+answered),answeredAt:new Date().toISOString()}};}
  else if(route.includes('/follow-ups/')){seenFollowUps.add(answered);saved.push(JSON.parse(init.body));response={status:200,json:{saved:true}};}
  else if(route.endsWith('/submit'))response={status:200,json:{session:{id:sessionId,status:submitError?'evaluation_failed':'completed',roleCode:'fixture-frontend',questionCount:10},result:submitError?null:{id:uuid(900),sessionId:sessionId,decision:'passed',overallScore:80},...(submitError?{errorCode:'AI_UNAVAILABLE'}:{})}};
  else if(route==='/api/v1/recruitment/me/result')response={status:200,json:{id:uuid(900),sessionId:sessionId,decision:'passed',overallScore:80}};
  else throw Error('Unexpected route '+route);
  edit(response,route,calls.length);return response;
 }};
}
test('uses real sequential conversation/answer/submit contracts including two follow-ups and independent result readback',async()=>{
 const workload=interviewWorkload(input()),dispatch=dispatcher({followUps:true});await workload.run({index:0,...dispatch});
 assert.equal(workload.name,'ai-interview');assert.equal(dispatch.saved.length,12);assert.equal(dispatch.calls.filter(c=>c.route.endsWith('/submit')).length,1);assert.equal(dispatch.calls.filter(c=>c.route.endsWith('/conversation/next')).length,13);assert.equal(JSON.stringify(workload).includes('synthetic.fixture.token'),false);
});
test('claims each participant before the first dispatch and never replays an unknown mutation outcome',async()=>{
 const workload=interviewWorkload(input()),dispatch=dispatcher({edit:(_response,route)=>{if(route==='/api/v1/recruitment/me/interviews')throw Error('UNKNOWN_AFTER_START');}});
 await assert.rejects(workload.run({index:0,...dispatch}),/UNKNOWN_AFTER_START/);await assert.rejects(workload.run({index:0,...dispatch}),/ALREADY_DISPATCHED/);assert.equal(dispatch.calls.length,2);
});
test('rejects foreign principal, stale session, duplicate position and private evaluation evidence before another mutation',async()=>{
 for(const edit of [
  (r,p)=>{if(p==='/api/v1/auth/me')r.json.id=uuid(2);},
  (r,p)=>{if(p.endsWith('/conversation/next'))r.json.session.id=uuid(2);},
  (r,p)=>{if(p.endsWith('/conversation/next'))r.json.session.roleCode='other-role';},
  (r,p)=>{if(p.endsWith('/conversation/next')&&r.json.answeredCount===1)r.json.currentQuestion.position=1;},
  (r,p)=>{if(p.endsWith('/conversation/next'))r.json.messages=[{rubricSnapshot:'Private marking evidence'}];},
  (r,p)=>{if(p.endsWith('/conversation/next')&&r.json.answeredCount===1)r.json.currentQuestion.id=uuid(201);},
 ]){const workload=interviewWorkload(input()),dispatch=dispatcher({edit});await assert.rejects(workload.run({index:0,...dispatch}));assert.equal(dispatch.calls.some(c=>c.route.endsWith('/submit')),false);assert.ok(dispatch.saved.length<=1);}
});
test('bounds read-only generation polling and treats technical evaluation failure as a failed scenario, never a rejection',async()=>{
 const dispatch=dispatcher({edit:(r,p)=>{if(p.endsWith('/conversation/next')||p.endsWith('/conversation'))r.json.currentQuestion.status='generating';}});
 await assert.rejects(interviewWorkload(input()).run({index:0,...dispatch}),/SAFE_STOP_INTERVIEW_POLL_BUDGET/);assert.equal(dispatch.calls.filter(c=>c.route.endsWith('/conversation/next')).length,1);assert.equal(dispatch.calls.filter(c=>c.route.endsWith('/conversation')).length,3);assert.equal(dispatch.saved.length,0);
 const failing=dispatcher({submitError:true});await assert.rejects(interviewWorkload(input()).run({index:0,...failing}),/INTERVIEW_EVALUATION_TECHNICAL_FAILURE/);assert.equal(failing.calls.filter(c=>c.route.endsWith('/submit')).length,1);assert.equal(failing.calls.some(c=>c.route.endsWith('/me/result')),false);
});
test('rejects wrong evaluation score, result identity and denied HTTP response',async()=>{
 for(const edit of [
  (r,p)=>{if(p.endsWith('/submit'))r.json.result.overallScore=0;},
  (r,p)=>{if(p.endsWith('/me/result'))r.json.sessionId=uuid(2);},
  (r,p)=>{if(p.endsWith('/conversation/next'))r.status=403;},
 ])await assert.rejects(interviewWorkload(input()).run({index:0,...dispatcher({edit})}));
});
test('validates bounded synthetic configuration and freezes caller-owned references',async()=>{
 for(const patch of [{participants:[]},{maximumPolls:0},{maximumPolls:101},{unexpected:true},{participants:[{...input().participants[0],answers:['short']}]},{participants:[{...input().participants[0],token:'bad\r\ntoken'}]},{participants:[{...input().participants[0],expectedOverallScore:101}]}])assert.throws(()=>interviewWorkload({...input(),...patch}));
 assert.throws(()=>interviewWorkload({...input(),participants:[input().participants[0],input().participants[0]]}),/DUPLICATE/);
 const raw=input(),workload=interviewWorkload(raw);raw.participants[0].token='changed';raw.participants[0].answers[0]='changed';const dispatch=dispatcher();await workload.run({index:0,...dispatch});assert.equal(dispatch.saved[0].answerText,'Synthetic answer 1');
});
test('rejects a follow-up referencing an older main question before writing that answer',async()=>{
 let injected=false;const dispatch=dispatcher({edit:(r,p)=>{if(p.endsWith('/conversation/next')&&r.json.answeredCount===3&&!injected){injected=true;r.json.currentQuestion={id:uuid(201),position:3,kind:'follow_up',status:'ready'};}}});
 await assert.rejects(interviewWorkload(input()).run({index:0,...dispatch}),/STALE_FOLLOW_UP/);assert.equal(dispatch.calls.filter(c=>c.route.includes('/follow-ups/')).length,0);
});
test('keeps concurrent scenarios isolated and fences a concurrent duplicate participant',async()=>{
 const raw=input();raw.participants.push({...raw.participants[0],userId:uuid(2),token:'second.fixture.token'});const concurrent=interviewWorkload(raw),first=dispatcher(),second=dispatcher({participantId:uuid(2),sessionId:uuid(101),token:'second.fixture.token'});await Promise.all([concurrent.run({index:0,...first}),concurrent.run({index:1,...second})]);assert.equal(first.saved.length,10);assert.equal(second.saved.length,10);
 const workload=interviewWorkload(input()),dispatch=dispatcher(),results=await Promise.allSettled([workload.run({index:0,...dispatch}),workload.run({index:0,...dispatch})]);assert.equal(results.filter(r=>r.status==='fulfilled').length,1);assert.equal(results.filter(r=>r.status==='rejected').length,1);assert.equal(dispatch.calls.filter(c=>c.route==='/api/v1/recruitment/me/interviews').length,1);
});
test('waits for the same persisted evaluation using GET only and refuses a fabricated non-finite score',async()=>{
 const pending=dispatcher();let polls=0;
 const fetchJson=async(route,init)=>{if(route==='/api/v1/recruitment/me/interviews/'+session){polls++;assert.equal(init.method,'GET');return {status:200,json:{id:session,status:polls===1?'evaluating':'completed',roleCode:'fixture-frontend',questionCount:10}};}const result=await pending.fetchJson(route,init);if(route.endsWith('/submit'))result.json={session:{id:session,status:'submitted',roleCode:'fixture-frontend',questionCount:10},result:null};return result;};
 await interviewWorkload(input()).run({index:0,fetchJson});assert.equal(polls,2);assert.equal(pending.calls.filter(c=>c.route.endsWith('/submit')).length,1);
 const corrupt=dispatcher({edit:(r,p)=>{if(p.endsWith('/me/result'))r.json.overallScore=NaN;}});await assert.rejects(interviewWorkload(input()).run({index:0,...corrupt}),/RESULT_CONTRACT/);
});
test('rejects an excessive aggregate fixture payload before copying a large participant pool',()=>{
 const row=input().participants[0],participants=Array.from({length:400},(_,n)=>({...row,userId:uuid(1000+n),token:'fixture.token.'+n,answers:Array(10).fill('x'.repeat(5000))}));assert.throws(()=>interviewWorkload({participants}),/FIXTURE_BUDGET/);
});
