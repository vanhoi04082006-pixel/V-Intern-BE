const {test}=require('node:test'),assert=require('node:assert/strict'),{createServer}=require('node:http'),path=require('node:path');
const root=path.resolve(__dirname,'../..');require(path.join(root,'V-INTERN-BE/scripts/project-storage.cjs'))();
const {runProgram}=require(path.join(root,'V-INTERN-BE/scripts/http-load-program.cjs')),{authenticationWorkload}=require(path.join(root,'V-INTERN-BE/scripts/http-auth-workload.cjs'));
test('isolates authentication accounts across program phases and preserves every bounded HTTP dispatch',async()=>{
 const nonce='auth-program-ownership-synthetic-nonce-123456',accounts=[1,2].map(n=>({email:'phase-'+n+'@fixture.invalid',userId:'00000000-0000-4000-8000-00000000000'+n,password:'PRIVATE_PASSWORD_CANARY'})),calls=[],phases=[];
 const server=createServer(async(req,res)=>{
  res.setHeader('content-type','application/json');
  if(req.url==='/_qualification/ownership'){res.end(JSON.stringify({nonce,database:'VIntern_E2E_CI_1_1',provider:'mock',syntheticOnly:true,externalIntegrations:'mock'}));return;}
  let output;
  if(req.url==='/api/v1/auth/login'){
   let body='';for await(const part of req){body+=part;if(body.length>4096){res.writeHead(413);res.end('{}');return;}}
   const input=JSON.parse(body),index=accounts.findIndex(account=>account.email===input.email&&account.password===input.password);calls.push({route:'login',index});
   if(index<0){res.writeHead(401);res.end('{}');return;}output={accessToken:'PRIVATE_TOKEN_CANARY_'+index,user:{id:accounts[index].userId}};
  }else if(req.url==='/api/v1/auth/me'){
   const index=accounts.findIndex((_,n)=>req.headers.authorization==='Bearer PRIVATE_TOKEN_CANARY_'+n);calls.push({route:'me',index});if(index<0){res.writeHead(401);res.end('{}');return;}output={id:accounts[index].userId};
  }else{res.writeHead(404);res.end('{}');return;}
  setTimeout(()=>res.end(JSON.stringify(output)),80);
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 try{
  const result=await runProgram({origin:'http://127.0.0.1:'+server.address().port,nonce,root,budgetMs:10000,requestTimeoutMs:500,maxTotalHttpRequests:4,minFreeRamBytes:805306368,
   plan:{mode:'stress',level:20,windowMs:50,drainMs:3000,maxScenariosPerPhase:1,maxHttpRequestsPerPhase:2},
   workloadsForPhase:({stepIndex,phaseId,programId})=>{phases.push({stepIndex,phaseId,programId});return [authenticationWorkload([accounts[stepIndex]])];}});
  assert.equal(result.status,'MOCK VERIFIED');assert.equal(result.requests,4);assert.equal(result.phases.length,2);assert.deepEqual(phases.map(row=>row.stepIndex),[0,1]);assert.equal(new Set(phases.map(row=>row.phaseId)).size,2);
  assert.deepEqual(calls,[{route:'login',index:0},{route:'me',index:0},{route:'login',index:1},{route:'me',index:1}]);assert.ok(result.phases.every(phase=>phase.result.completedScenarios===1));assert.doesNotMatch(JSON.stringify(result),/PRIVATE_/);
 }finally{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
});
