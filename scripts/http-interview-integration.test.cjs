require('./project-storage.cjs')();
const {test}=require('node:test'),assert=require('node:assert/strict'),{createServer}=require('node:http'),path=require('node:path');
const {runLoad}=require('./http-load.cjs'),{interviewWorkload}=require('./http-interview-workload.cjs');
const root=path.resolve(__dirname,'../..'),uuid=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0'),nonce='synthetic-interview-ownership-nonce-123456789';
async function fixture(){
 const participants=[1,2].map(n=>({userId:uuid(n),token:'PRIVATE_TOKEN_CANARY_'+n,roleCode:'fixture-role',answers:Array(10).fill('PRIVATE_ANSWER_CANARY'),followUpAnswer:'PRIVATE_FOLLOW_UP_CANARY',expectedDecision:'passed',expectedOverallScore:80})),states=participants.map((p,n)=>({session:uuid(100+n),answered:0,starts:0,submits:0,completed:false}));
 let requests=0;
 const server=createServer(async(req,res)=>{
  res.setHeader('content-type','application/json');
  if(req.url==='/_qualification/ownership'){res.end(JSON.stringify({nonce,database:'VIntern_E2E_CI_1_1',syntheticOnly:true,provider:'mock',externalIntegrations:'mock'}));return;}
  requests++;const index=participants.findIndex(p=>req.headers.authorization==='Bearer '+p.token);if(index<0){res.writeHead(401);res.end('{}');return;}
  const participant=participants[index],state=states[index],prefix='/api/v1/recruitment/me/interviews/'+state.session;let output;
  if(req.url==='/api/v1/auth/me')output={id:participant.userId};
  else if(req.url==='/api/v1/recruitment/me/interviews'&&req.method==='POST'){state.starts++;res.statusCode=201;output={session:{id:state.session,roleCode:participant.roleCode,status:'in_progress',questionCount:10},questions:[]};}
  else if(req.url===prefix+'/conversation/next'&&req.method==='POST'){res.statusCode=201;output={session:{id:state.session,roleCode:participant.roleCode,status:'in_progress',questionCount:10},messages:[],answeredCount:state.answered,currentQuestion:state.answered===10?null:{kind:'main',status:'ready',id:uuid(200+state.answered),position:state.answered+1}};}
  else if(req.url===prefix+'/answers/'+uuid(200+state.answered)&&req.method==='PUT'){
   let body='';for await(const chunk of req){body+=chunk;if(body.length>8192){res.writeHead(413);res.end('{}');return;}}
   if(JSON.parse(body).answerText!==participant.answers[state.answered]){res.writeHead(400);res.end('{}');return;}
   output={id:uuid(400+state.answered),sessionQuestionId:uuid(200+state.answered)};state.answered++;
  }else if(req.url===prefix+'/submit'&&req.method==='POST'&&state.answered===10){state.submits++;state.completed=true;output={session:{id:state.session,roleCode:participant.roleCode,status:'completed',questionCount:10},result:{id:uuid(900+index),sessionId:state.session,decision:'passed',overallScore:80}};}
  else if(req.url==='/api/v1/recruitment/me/result'&&state.completed)output={id:uuid(900+index),sessionId:state.session,decision:'passed',overallScore:80};
  else{res.writeHead(404);res.end('{}');return;}
  setTimeout(()=>res.end(JSON.stringify(output)),3);
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 return {participants,states,requests:()=>requests,origin:'http://127.0.0.1:'+server.address().port,close:async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}};
}
test('composes two private interview scenarios through the actual bounded HTTP dispatcher without losing request accounting',async()=>{
 const f=await fixture();try{
  const result=await runLoad({origin:f.origin,nonce,root,profile:{virtualUsers:20,maxInFlightHttpRequests:2,targetRps:1000},workloads:[interviewWorkload({participants:f.participants})],maxRequests:2,maxHttpRequests:50,budgetMs:5000,requestTimeoutMs:1000,minFreeRamBytes:805306368});
  assert.equal(result.status,'VERIFIED');assert.equal(result.completedScenarios,2);assert.equal(result.requests,50);assert.equal(f.requests(),50);assert.ok(result.peakActiveHttpRequests<=2);assert.deepEqual(f.states.map(s=>[s.starts,s.submits,s.answered]),[[1,1,10],[1,1,10]]);assert.doesNotMatch(JSON.stringify(result),/PRIVATE_/);
 }finally{await f.close();}
});
test('stops an incomplete interview at the shared HTTP request budget without replaying its start or fabricating evaluation',async()=>{
 const f=await fixture();try{
  const result=await runLoad({origin:f.origin,nonce,root,profile:{virtualUsers:1,maxInFlightHttpRequests:1,targetRps:1000},workloads:[interviewWorkload({participants:f.participants.slice(0,1)})],maxRequests:1,maxHttpRequests:5,budgetMs:5000,requestTimeoutMs:1000,minFreeRamBytes:805306368});
  assert.equal(result.status,'SAFE_STOP');assert.match(result.safeStop,/HTTP.*BUDGET/);assert.equal(result.requests,5);assert.equal(f.requests(),5);assert.equal(result.completedScenarios,0);assert.equal(f.states[0].starts,1);assert.equal(f.states[0].submits,0);assert.equal(f.states[0].completed,false);assert.doesNotMatch(JSON.stringify(result),/PRIVATE_/);
 }finally{await f.close();}
});
