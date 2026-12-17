require('./project-storage.cjs')();
const test=require('node:test'),assert=require('node:assert/strict'),{createServer}=require('node:http'),path=require('node:path');
const {runLoad}=require('./http-load.cjs');
const root=path.resolve(__dirname,'../..'),nonce='candidate-cookie-owned-fixture-nonce-123456789',capability='c'.repeat(43);
const validCookie=()=>`vintern_candidate=${capability}; Max-Age=604800; Path=/api/v1/applications; HttpOnly; SameSite=Lax`;
async function fixture(cookie=validCookie()){
 let calls=0,receivedCookie=false;
 const server=createServer((req,res)=>{
  res.setHeader('content-type','application/json');
  if(req.url==='/_qualification/ownership'){res.end(JSON.stringify({nonce,database:'VIntern_E2E_CI_1_1',provider:'mock',syntheticOnly:true,externalIntegrations:'mock'}));return;}
  calls++;
  if(req.url==='/api/v1/applications/verify'){if(cookie!==null)res.setHeader('set-cookie',cookie);res.statusCode=201;res.end('{"verified":true}');return;}
  if(req.url==='/api/v1/applications/me'){receivedCookie=req.headers.cookie==='vintern_candidate='+capability;res.statusCode=receivedCookie?200:401;res.end(JSON.stringify({id:'00000000-0000-4000-8000-000000000001',status:'queued'}));return;}
  res.statusCode=404;res.end('{}');
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 return {origin:'http://127.0.0.1:'+server.address().port,calls:()=>calls,receivedCookie:()=>receivedCookie,close:async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}};
}
function options(f,run){return {origin:f.origin,nonce,root,profile:{virtualUsers:1,maxInFlightHttpRequests:1,targetRps:100},maxRequests:1,maxHttpRequests:2,budgetMs:5000,minFreeRamBytes:805306368,minFreeDiskBytes:1073741824,workloads:[{name:'cv-verification-processing',run}]};}
test('passes the exact candidate session only inside bounded verification/readback, never into reports',async()=>{
 const f=await fixture();
 try{const report=await runLoad(options(f,async({fetchCandidateSession,fetchJson})=>{
   const verified=await fetchCandidateSession('/api/v1/applications/verify',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({token:'v'.repeat(43)})});
   assert.equal(verified.status,201);assert.equal(verified.candidateCookie,'vintern_candidate='+capability);
   const own=await fetchJson('/api/v1/applications/me',{headers:{Cookie:verified.candidateCookie}});assert.equal(own.status,200);
  }));assert.equal(report.status,'VERIFIED');assert.equal(report.requests,2);assert.equal(f.calls(),2);assert.equal(f.receivedCookie(),true);assert.equal(JSON.stringify(report).includes(capability),false);assert.equal(JSON.stringify(report).includes('v'.repeat(43)),false);
 }finally{await f.close();}
});
test('rejects malformed, duplicate, mis-scoped or insufficiently protected candidate cookies before readback',async()=>{
 for(const cookie of [null,validCookie().replace(capability,'short'),validCookie().replace('; HttpOnly',''),validCookie().replace('Path=/api/v1/applications','Path=/'),validCookie().replace('SameSite=Lax','SameSite=None'),validCookie()+'; Domain=other.invalid',validCookie()+'; Secure',[validCookie(),validCookie()],validCookie()+'; Path=/api/v1/applications']){
  const f=await fixture(cookie);
  try{const report=await runLoad(options(f,async({fetchCandidateSession,fetchJson})=>{const verified=await fetchCandidateSession('/api/v1/applications/verify',{method:'POST'});assert.ok(verified.candidateCookie);await fetchJson('/api/v1/applications/me',{headers:{Cookie:verified.candidateCookie}});}));assert.equal(report.status,'FAILED');assert.equal(f.calls(),1);assert.equal(f.receivedCookie(),false);assert.equal(report.scenarioErrors,1);assert.equal(Object.values(report.codes).reduce((sum,count)=>sum+count,0),report.requests);}
  finally{await f.close();}
 }
});
test('refuses the sensitive-cookie dispatcher on any other route or method before dispatch',async()=>{
 for(const [route,method] of [['/api/v1/auth/login','POST'],['/api/v1/applications/verify','GET'],['/api/v1/applications/verify?alternate=true','POST']]){
  let dispatcherType;const f=await fixture();try{const report=await runLoad(options(f,({fetchCandidateSession})=>{dispatcherType=typeof fetchCandidateSession;return fetchCandidateSession(route,{method});}));assert.equal(dispatcherType,'function');assert.equal(report.status,'FAILED');assert.equal(f.calls(),0);assert.equal(report.requests,0);}finally{await f.close();}
 }
});
