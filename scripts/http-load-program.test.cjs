require('./project-storage.cjs')();
const {test}=require('node:test'),assert=require('node:assert/strict'),{createServer}=require('node:http'),path=require('node:path');
const {makeProgramPlan,runProgram,MODES}=require('./http-load-program.cjs');
const {LEVELS}=require('./http-load.cjs');
const root=path.resolve(__dirname,'../..'),nonce='owned-program-fixture-nonce-for-tests-123456';
async function fixture({ignoreFault=false,database='VIntern_E2E_CI_1_1',capable=true,delay=80}={}){
 let fault=false,calls=0;const commands=[],seen=new Map();
 const server=createServer(async(req,res)=>{
  res.setHeader('content-type','application/json');
  if(req.url==='/_qualification/ownership'){res.end(JSON.stringify({nonce,database,provider:'mock',syntheticOnly:true,externalIntegrations:'mock',faultInjectionSupported:capable,faults:['ai-unavailable'],faultActive:fault}));return;}
  if(req.url==='/_qualification/fault'){
   if(req.headers['x-qualification-nonce']!==nonce){res.writeHead(403);res.end('{}');return;}
   let body='';for await(const chunk of req){body+=chunk;if(body.length>4096){res.writeHead(413);res.end('{}');return;}}
   const command=JSON.parse(body);if(!seen.has(command.commandId)){commands.push(command);seen.set(command.commandId,command);fault=command.action==='inject';}
   res.end('{}');return;
  }
  calls++;setTimeout(()=>{res.writeHead(fault&&!ignoreFault?503:200);res.end('{}');},delay);
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 return {origin:'http://127.0.0.1:'+server.address().port,commands,calls:()=>calls,fault:()=>fault,close:async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}};
}
const options=f=>({origin:f.origin,nonce,root,budgetMs:10000,requestTimeoutMs:500,maxTotalHttpRequests:20,
 plan:{level:1,windowMs:50,drainMs:1000,maxScenariosPerPhase:1,maxHttpRequestsPerPhase:1,soakDurationMs:150},
 workloads:[{name:'dashboard',run:async({fetch,expectedHttpStatus})=>{const r=await fetch('/work');if(r.status!==expectedHttpStatus)throw Error('UNEXPECTED_FIXTURE_STATUS');}}]});
test('prepares all seven user levels for every requested mode without executing a workload',()=>{
 for(const mode of MODES)for(const level of LEVELS){const p=makeProgramPlan({mode,level});assert.equal(p.targetLevel,level);assert.ok(p.steps.length>0&&p.steps.length<=132);assert.equal(p.productionCapacityAcceptance,'NOT VERIFIED');}
 assert.deepEqual(makeProgramPlan({mode:'stress',level:100}).steps.filter(s=>s.kind==='run').map(s=>s.profile.virtualUsers),[1,20,100]);
 assert.deepEqual(makeProgramPlan({mode:'spike',level:500}).steps.map(s=>s.profile.virtualUsers),[1,500,1,500,1]);
 assert.throws(()=>makeProgramPlan({mode:'soak',levle:100}),/plan/i);
});
test('executes real bounded HTTP load, stress, spike and short soak shapes with separate measured phases',async()=>{
 for(const mode of ['load','stress','spike','soak']){const f=await fixture();try{
  const result=await runProgram({...options(f),plan:{...options(f).plan,mode,level:mode==='stress'||mode==='spike'?20:1}});
  assert.equal(result.status,'MOCK VERIFIED',mode);assert.equal(result.requests,f.calls());assert.ok(result.phases.every(p=>p.result.arrivalWindowCompleted));assert.equal(result.productionCapacityAcceptance,'NOT VERIFIED');
 }finally{await f.close();}}
});
test('keeps the injected503 failure evidence and restores once before verifying recovery metadata',async()=>{
 const f=await fixture();try{
  const result=await runProgram({...options(f),plan:{...options(f).plan,mode:'recovery'},observeRecovery:async()=>({consistent:true,unknownOutcomeReplayed:false,duplicateMutations:0,technicalFailureRejected:false})});
  assert.equal(result.status,'MOCK VERIFIED');assert.equal(result.phases.find(p=>p.step.expectedHttpStatus===503).result.status,'FAILED');
  assert.deepEqual(f.commands.map(c=>c.action),['inject','restore']);assert.equal(f.fault(),false);assert.equal(result.recoveryObservation.consistent,true);
 }finally{await f.close();}
});
test('fails an unobserved fault and still performs one bounded fixture restoration',async()=>{
 const f=await fixture({ignoreFault:true});try{
  const result=await runProgram({...options(f),plan:{...options(f).plan,mode:'failure-injection'}});assert.equal(result.status,'FAILED');assert.equal(f.fault(),false);assert.deepEqual(f.commands.map(c=>c.action),['inject','restore']);
 }finally{await f.close();}
});
test('refuses primary or unsupported fault fixtures before any workload or control mutation',async()=>{
 for(const settings of [{database:'VIntern_M2_BROWSER'},{capable:false}]){const f=await fixture(settings);try{
  const result=await runProgram({...options(f),plan:{...options(f).plan,mode:'failure-injection'}});assert.equal(result.status,'FAILED');assert.equal(f.calls(),0);assert.equal(f.commands.length,0);
 }finally{await f.close();}}
});
test('retains an incomplete soak window as NOT VERIFIED and enforces the global HTTP budget across phases',async()=>{
 const f=await fixture({delay:0});try{
  const result=await runProgram({...options(f),plan:{...options(f).plan,mode:'soak',windowMs:200,soakDurationMs:200}});assert.equal(result.status,'NOT VERIFIED');assert.equal(result.phases[0].result.arrivalWindowCompleted,false);
 }finally{await f.close();}
 const g=await fixture();try{
  const result=await runProgram({...options(g),maxTotalHttpRequests:2,plan:{...options(g).plan,mode:'spike',level:20}});assert.equal(result.status,'SAFE_STOP');assert.equal(g.calls(),2);assert.equal(result.requests,2);
 }finally{await g.close();}
});
test('does not invent SQL benchmark data or accept a failed domain recovery observation',async()=>{
 const f=await fixture();try{
  const result=await runProgram({...options(f),plan:{...options(f).plan,mode:'database-benchmark'},measure:async()=>({sqlLatencyMs:null})});assert.equal(result.status,'NOT VERIFIED');
 }finally{await f.close();}
 const g=await fixture();try{
  const result=await runProgram({...options(g),plan:{...options(g).plan,mode:'recovery'},observeRecovery:async()=>({consistent:false,unknownOutcomeReplayed:true,duplicateMutations:1,technicalFailureRejected:false})});assert.equal(result.status,'FAILED');assert.equal(g.fault(),false);
 }finally{await g.close();}
});
test('does not qualify constant or fixture-labelled measurements as actual SQL benchmark evidence',async()=>{
 const f=await fixture();try{
  const result=await runProgram({...options(f),plan:{...options(f).plan,mode:'database-benchmark'},measure:async()=>({sqlLatencyMs:1,source:'synthetic-fixture'})});assert.equal(result.status,'NOT VERIFIED');assert.equal(result.errorCode,'SQL_MEASUREMENT_UNAVAILABLE');
 }finally{await f.close();}
});
test('keeps globally distinct static indices and does not replay a completed mutation index across phases',async()=>{
 const f=await fixture(),indices=[];try{
  const result=await runProgram({...options(f),plan:{...options(f).plan,mode:'stress',level:20},workloads:[{name:'dashboard',run:async({fetch,index})=>{indices.push(index);assert.equal((await fetch('/work')).status,200);}}]});
  assert.equal(result.status,'MOCK VERIFIED');assert.equal(result.workloadMode,'static');assert.deepEqual(indices,[0,100000]);
 }finally{await f.close();}
});
test('rejects ambiguous or asynchronous phase builders and invalid output before workload dispatch',async()=>{
 const f=await fixture();try{
  await assert.rejects(runProgram({...options(f),workloadsForPhase:()=>[]}));
  for(const builder of [()=>[],()=>[{name:'unknown',run:async()=>{}}],()=>Promise.reject(Error('PRIVATE_BUILDER_CANARY'))]){
   const input=options(f);delete input.workloads;
   const result=await runProgram({...input,workloadsForPhase:builder});assert.equal(result.status,'FAILED');assert.equal(f.calls(),0);assert.doesNotMatch(JSON.stringify(result),/PRIVATE_/);
  }
 }finally{await f.close();}
});
