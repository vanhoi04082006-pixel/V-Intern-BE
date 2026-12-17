const {test}=require('node:test'),assert=require('node:assert/strict');
const {submissionWorkload}=require('./http-submission-workload.cjs');
const uuid=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0'),id=uuid(9);
const input=()=>({participants:[{userId:uuid(1),token:'PRIVATE_TOKEN',taskId:uuid(2),projectId:uuid(3),version:4,prUrl:'https://github.com/synthetic-owner/fixture-repo/pull/1',summary:'PRIVATE_SUMMARY_CANARY',expectedHeadSha:null}]});
function dispatcher({edit=()=>{},unknown=false}={}){
 const calls=[];let submitted=false;
 return {calls,fetchJson:async(route,init)=>{
  calls.push({route,method:init.method});assert.equal(init.headers.Authorization,'Bearer PRIVATE_TOKEN');
  let response;
  if(route==='/api/v1/auth/me')response={status:200,json:{id:uuid(1)}};
  else if(route==='/api/v1/tasks/'+uuid(2))response={status:200,json:{id:uuid(2),projectId:uuid(3),assigneeId:uuid(1),version:submitted?5:4,status:submitted?'review':'doing'}};
  else if(route.endsWith('/submissions')&&init.method==='POST'){
   assert.deepEqual(JSON.parse(init.body),{prUrl:input().participants[0].prUrl,summary:'PRIVATE_SUMMARY_CANARY',version:4});submitted=true;if(unknown)throw Error('UNKNOWN_AFTER_SUBMISSION');response={status:201,json:{id,taskId:uuid(2),internId:uuid(1),status:'submitted',prUrl:input().participants[0].prUrl,headSha:null}};
  }else if(route.endsWith('/submissions'))response={status:200,json:[{id,taskId:uuid(2),internId:uuid(1),status:'submitted',prUrl:input().participants[0].prUrl,headSha:null}]};
  else throw Error('Unexpected route');edit(response,route,init);return response;
 }};
}
test('submits once under the exact task version and independently reads persisted submission and task transition',async()=>{
 const workload=submissionWorkload(input()),dispatch=dispatcher();await workload.run({index:0,...dispatch});assert.equal(workload.name,'submission');assert.deepEqual(dispatch.calls.map(c=>c.method),['GET','GET','POST','GET','GET']);assert.equal(JSON.stringify(workload).includes('PRIVATE_'),false);
});
test('rejects unauthorized principal, stale/foreign task context and incorrect committed identity',async()=>{
 for(const edit of [
  (r,p)=>{if(p==='/api/v1/auth/me')r.status=401;},
  (r,p)=>{if(p==='/api/v1/tasks/'+uuid(2))r.json.assigneeId=uuid(4);},
  (r,p)=>{if(p==='/api/v1/tasks/'+uuid(2))r.json.projectId=uuid(4);},
  (r,p)=>{if(p==='/api/v1/tasks/'+uuid(2))r.json.version=1;},
  (r,p,i)=>{if(i.method==='POST')r.json.internId=uuid(4);},
  (r,p,i)=>{if(i.method==='POST')r.json.headSha='a'.repeat(40);},
 ]){const workload=submissionWorkload(input()),dispatch=dispatcher({edit});await assert.rejects(workload.run({index:0,...dispatch}));assert.ok(dispatch.calls.filter(c=>c.method==='POST').length<=1);}
});
test('preserves unknown submission outcome and concurrent duplicate fencing without another business mutation',async()=>{
 const workload=submissionWorkload(input()),dispatch=dispatcher({unknown:true});await assert.rejects(workload.run({index:0,...dispatch}),/UNKNOWN_AFTER_SUBMISSION/);await assert.rejects(workload.run({index:0,...dispatch}),/ALREADY_DISPATCHED/);assert.equal(dispatch.calls.filter(c=>c.method==='POST').length,1);
 const concurrent=submissionWorkload(input()),other=dispatcher(),results=await Promise.allSettled([concurrent.run({index:0,...other}),concurrent.run({index:0,...other})]);assert.equal(results.filter(r=>r.status==='fulfilled').length,1);assert.equal(other.calls.filter(c=>c.method==='POST').length,1);
});
test('requires unique exact readback and does not count acknowledgement alone as persistence verification',async()=>{
 for(const edit of [
  (r,p,i)=>{if(p.endsWith('/submissions')&&i.method==='GET')r.json=[];},
  (r,p,i)=>{if(p.endsWith('/submissions')&&i.method==='GET')r.json.push({...r.json[0]});},
  (r,p)=>{if(p==='/api/v1/tasks/'+uuid(2)&&r.json.version===5)r.json.status='doing';},
 ])await assert.rejects(submissionWorkload(input()).run({index:0,...dispatcher({edit})}));
});
test('validates fixture bounds and copies caller-owned context before dispatch',async()=>{
 for(const patch of [{participants:[]},{unknown:true},{participants:[{...input().participants[0],version:0}]},{participants:[{...input().participants[0],expectedHeadSha:'short'}]},{participants:[{...input().participants[0],prUrl:'https://external.invalid/pr/1'}]},{participants:[{...input().participants[0],token:'bad\r\ntoken'}]}])assert.throws(()=>submissionWorkload({...input(),...patch}));
 assert.throws(()=>submissionWorkload({participants:[input().participants[0],input().participants[0]]}),/DUPLICATE/);const raw=input(),workload=submissionWorkload(raw);raw.participants[0].summary='changed';raw.participants[0].version=10;await workload.run({index:0,...dispatcher()});
});
test('bounds the complete synthetic participant pool instead of accepting individually bounded but excessive payloads',()=>{
 const row=input().participants[0],participants=Array.from({length:4000},(_,n)=>({...row,taskId:uuid(1000+n),token:'t'.repeat(4000),summary:'x'.repeat(4000)}));assert.throws(()=>submissionWorkload({participants}),/FIXTURE_BUDGET/);
});
test('composes acknowledged submission and independent readbacks over actual bounded loopback HTTP without exposing private data',async()=>{
 const {createServer}=require('node:http'),path=require('node:path'),{runLoad}=require('./http-load.cjs'),dispatch=dispatcher(),nonce='synthetic-submission-owned-fixture-nonce-123456';let serverError;
 const server=createServer(async(req,res)=>{
  res.setHeader('content-type','application/json');
  if(req.url==='/_qualification/ownership'){res.end(JSON.stringify({nonce,database:'VIntern_E2E_CI_1_1',syntheticOnly:true,provider:'mock',externalIntegrations:'mock'}));return;}
  try{let body='';for await(const chunk of req){body+=chunk;if(body.length>8192)throw Error('REQUEST_LIMIT');}const result=await dispatch.fetchJson(req.url,{method:req.method,headers:{Authorization:req.headers.authorization},...(body?{body}:{})});res.statusCode=result.status;res.end(JSON.stringify(result.json));}
  catch(error){serverError=error;res.statusCode=500;res.end('{}');}
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 try{const result=await runLoad({origin:'http://127.0.0.1:'+server.address().port,nonce,root:path.resolve(__dirname,'../..'),profile:{virtualUsers:1,maxInFlightHttpRequests:1,targetRps:1000},workloads:[submissionWorkload(input())],maxRequests:1,maxHttpRequests:5,budgetMs:3000,requestTimeoutMs:1000,minFreeRamBytes:805306368});assert.equal(serverError,undefined);assert.equal(result.status,'VERIFIED');assert.equal(result.completedScenarios,1);assert.equal(result.requests,5);assert.equal(dispatch.calls.filter(c=>c.method==='POST').length,1);assert.equal(result.jobCompletionMs,null);assert.doesNotMatch(JSON.stringify(result),/PRIVATE_/);}
 finally{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
});
