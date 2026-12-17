const {test}=require('node:test'),assert=require('node:assert/strict'),{createServer}=require('node:http'),path=require('node:path'),os=require('node:os');
require('./project-storage.cjs')();const {runLoad,profiles,LEVELS,WORKLOADS}=require('./http-load.cjs');
const root=path.resolve(__dirname,'../..'),nonce='synthetic-nonce-for-owned-fixture-only-123456';
async function fixture(database='VIntern_E2E_CI_1_1',ownershipPatch={}){
 let calls=0;const arrivals=[];const server=createServer((req,res)=>{res.setHeader('content-type','application/json');if(req.url==='/_qualification/ownership'){res.end(JSON.stringify({nonce,database,syntheticOnly:true,provider:'mock',externalIntegrations:'mock',...ownershipPatch}));return;}calls++;arrivals.push(performance.now());setTimeout(()=>res.end('{"ok":true}'),30);});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 return {origin:'http://127.0.0.1:'+server.address().port,calls:()=>calls,arrivals,close:async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}};
}
test('prepares seven separate user levels and all ten workload names',()=>{assert.deepEqual(profiles.map(p=>p.virtualUsers),LEVELS);assert.equal(WORKLOADS.length,10);assert.equal(profiles.at(-1).maxInFlightHttpRequests,64);assert.equal(profiles.at(-1).activeHttpConnections,null);});
test('bounded JSON responses stay in scenario memory and never enter the load report',async()=>{
 const server=createServer((req,res)=>{res.setHeader('content-type','application/json');res.end(JSON.stringify(req.url==='/_qualification/ownership'?{nonce,database:'VIntern_E2E_CI_1_1',syntheticOnly:true,provider:'mock',externalIntegrations:'mock'}:{accessToken:'PRIVATE_TOKEN_CANARY',user:{id:'PRIVATE_ID_CANARY'}}));});await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 try{let payload;const result=await runLoad({origin:'http://127.0.0.1:'+server.address().port,nonce,root,profile:profiles[0],maxRequests:1,workloads:[{name:'registration-authentication',run:async({fetchJson})=>{const response=await fetchJson('/login');payload=response.json;}}]});assert.equal(result.status,'VERIFIED');assert.equal(payload.accessToken,'PRIVATE_TOKEN_CANARY');assert.equal(JSON.stringify(result).includes('PRIVATE_'),false);
 }finally{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
});
test('JSON consumers reject malformed, non-JSON, oversized or invalid UTF-8 response bodies without replay',async()=>{
 for(const mode of ['malformed','content-type','oversized','utf8']){
  let calls=0;const server=createServer((req,res)=>{res.setHeader('content-type',mode==='content-type'?'text/plain':'application/json');if(req.url==='/_qualification/ownership'){res.end(JSON.stringify({nonce,database:'VIntern_E2E_CI_1_1',syntheticOnly:true,provider:'mock',externalIntegrations:'mock'}));return;}calls++;res.end(mode==='utf8'?Buffer.from([255]):mode==='oversized'?'"'+'x'.repeat(65536)+'"':mode==='malformed'?'{':'{}');});await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  try{const result=await runLoad({origin:'http://127.0.0.1:'+server.address().port,nonce,root,profile:profiles[0],maxRequests:1,workloads:[{name:'registration-authentication',run:({fetchJson})=>fetchJson('/login')}]});assert.equal(result.status,'FAILED');assert.equal(calls,1);assert.equal(result.scenarioErrors,1);}finally{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
 }
});
test('measures real HTTP percentiles/rate with bounded in-flight requests and no automatic retry',async()=>{
 const f=await fixture();try{const r=await runLoad({origin:f.origin,nonce,root,profile:{virtualUsers:20,maxInFlightHttpRequests:2,targetRps:100},maxRequests:4,workloads:[{name:'dashboard',run:({fetch})=>fetch('/read')} ]});assert.equal(r.status,'VERIFIED');assert.equal(r.requests,4);assert.equal(f.calls(),4);assert.equal(r.peakActiveHttpRequests,2);assert.equal(r.activeHttpConnections,null);assert.ok(r.p99Ms>=r.p50Ms);assert.ok(r.throughputRps>0);}finally{await f.close();}
});
test('rejects hidden workload fan-out without sending requests beyond the declared limit',async()=>{
 const f=await fixture();try{const r=await runLoad({origin:f.origin,nonce,root,profile:profiles[0],maxRequests:1,workloads:[{name:'mixed',run:async({fetch})=>{const outcomes=await Promise.allSettled([fetch('/read'),fetch('/read'),fetch('/read')]);if(outcomes.some(o=>o.status==='rejected'))throw Error('Fan-out refused');}}]});assert.equal(r.status,'FAILED');assert.equal(r.peakActiveHttpRequests,1);assert.equal(f.calls(),1);assert.equal(r.requests,1);}finally{await f.close();}
});
test('does not allow callers to lower machine guards below their safety floor',async()=>{
 const f=await fixture();try{for(const limits of [{minFreeRamBytes:1},{minFreeDiskBytes:1},{requestTimeoutMs:0}])await assert.rejects(runLoad({origin:f.origin,nonce,root,profile:profiles[0],workloads:[{name:'dashboard',run:({fetch})=>fetch('/read')}],...limits}),/profile/);assert.equal(f.calls(),0);}finally{await f.close();}
});
test('bounds a stalled metric observer by the same global budget and reports missing measurements',async()=>{
 const f=await fixture();try{const r=await runLoad({origin:f.origin,nonce,root,profile:profiles[0],maxRequests:1,budgetMs:100,workloads:[{name:'dashboard',run:({fetch})=>fetch('/read')}],measure:()=>new Promise(()=>{})});assert.equal(r.status,'SAFE_STOP');assert.equal(r.sqlAndQueueSamples.length,0);assert.equal(r.jobCompletionMs,null);}finally{await f.close();}
});
test('refuses primary database ownership proof before issuing any workload request',async()=>{
 const f=await fixture('VInternDb');try{await assert.rejects(runLoad({origin:f.origin,nonce,root,profile:profiles[0],workloads:[{name:'dashboard',run:({fetch})=>fetch('/read')}]}),/ownership/);assert.equal(f.calls(),0);}finally{await f.close();}
});
test('refuses absent or live external-integration proof before dispatching any workload mutation',async()=>{
 for(const externalIntegrations of [undefined,null,'live','unknown',true]){
  const f=await fixture('VIntern_E2E_CI_1_1',{externalIntegrations});try{
   await assert.rejects(runLoad({origin:f.origin,nonce,root,profile:profiles[0],maxRequests:1,workloads:[{name:'submission',run:({fetch})=>fetch('/mutation',{method:'POST'})}]}),/external.*mock/i);assert.equal(f.calls(),0);
  }finally{await f.close();}
 }
});
test('safe-stops at a resource guard without converting missing measurements to zero capacity',async()=>{
 const f=await fixture();try{const r=await runLoad({origin:f.origin,nonce,root,profile:profiles[0],minFreeRamBytes:os.totalmem()+1,workloads:[{name:'dashboard',run:({fetch})=>fetch('/read')} ]});assert.equal(r.status,'SAFE_STOP');assert.equal(r.safeStop,'SAFE_STOP_FREE_RAM');assert.equal(r.p95Ms,null);assert.equal(f.calls(),0);}finally{await f.close();}
});
test('does not label a failed workload with no HTTP request VERIFIED or permit external routes',async()=>{
 const f=await fixture();try{const r=await runLoad({origin:f.origin,nonce,root,profile:profiles[0],maxRequests:1,workloads:[{name:'cv-upload',run:({fetch})=>fetch('https://forbidden.invalid/')} ]});assert.equal(r.status,'FAILED');assert.equal(r.scenarioErrors,1);assert.equal(f.calls(),0);}finally{await f.close();}
});
test('caps actual HTTP requests when one workflow contains multiple sequential calls',async()=>{
 const f=await fixture();try{
  const result=await runLoad({origin:f.origin,nonce,root,profile:profiles[0],maxRequests:1,workloads:[{name:'submission',run:async({fetch})=>{await fetch('/first');await fetch('/second');}}]});
  assert.equal(result.status,'SAFE_STOP');assert.equal(result.safeStop,'SAFE_STOP_HTTP_REQUEST_BUDGET');assert.equal(result.requests,1);assert.equal(f.calls(),1);
 }finally{await f.close();}
});
test('paces every HTTP dispatch in a multistep workflow and reports scenario starts separately',async()=>{
 const f=await fixture();try{
  const result=await runLoad({origin:f.origin,nonce,root,profile:{...profiles[0],targetRps:2},maxRequests:1,maxHttpRequests:2,budgetMs:3000,workloads:[{name:'submission',run:async({fetch})=>{await fetch('/first');await fetch('/second');}}]});
  assert.equal(result.status,'VERIFIED');assert.equal(result.requests,2);assert.equal(result.scenarioStarts,1);assert.equal(result.completedScenarios,1);
  assert.ok(f.arrivals[1]-f.arrivals[0]>=400,'HTTP dispatches must respect the 500ms target interval, including within a workflow');assert.equal(result.httpRequestBudget,2);
 }finally{await f.close();}
});
test('bounds the ownership response before parsing it or sending any workload request',async()=>{
 const f=await fixture('VIntern_E2E_CI_1_1',{padding:'x'.repeat(10000)});try{
  await assert.rejects(runLoad({origin:f.origin,nonce,root,profile:profiles[0],maxRequests:1,workloads:[{name:'dashboard',run:({fetch})=>fetch('/read')}]}),/ownership.*limit/i);assert.equal(f.calls(),0);
 }finally{await f.close();}
});
test('stops new scenarios at the arrival window and drains requests before the hard budget',async()=>{
 const f=await fixture();try{
  const result=await runLoad({origin:f.origin,nonce,root,profile:{...profiles[0],targetRps:100},maxRequests:100,maxHttpRequests:100,arrivalDurationMs:100,budgetMs:1000,workloads:[{name:'dashboard',run:({fetch})=>fetch('/read')}]});
  assert.equal(result.status,'VERIFIED');assert.equal(result.arrivalWindowCompleted,true);assert.ok(result.requests>0&&result.requests<100);assert.equal(result.requests,f.calls());
 }finally{await f.close();}
});
test('does not label an early scenario-budget finish as a completed soak window',async()=>{
 const f=await fixture();try{
  const result=await runLoad({origin:f.origin,nonce,root,profile:{...profiles[0],targetRps:100},maxRequests:1,arrivalDurationMs:200,budgetMs:1000,workloads:[{name:'dashboard',run:({fetch})=>fetch('/read')}]});
  assert.equal(result.status,'VERIFIED');assert.equal(result.arrivalWindowCompleted,false);assert.equal(result.arrivalDurationMs,200);assert.equal(result.requests,1);
 }finally{await f.close();}
});
test('records bounded metric metadata without retaining private payloads or unknown measurements as zero',async()=>{
 const f=await fixture();try{
  const result=await runLoad({origin:f.origin,nonce,root,profile:profiles[0],maxRequests:1,workloads:[{name:'dashboard',run:({fetch})=>fetch('/read')}],measure:async()=>({sqlLatencyMs:3.25,source:'synthetic-fixture',jobCompletionMs:null,cvText:'PRIVATE_METRIC_CANARY',authorization:'PRIVATE_TOKEN_CANARY',rawPayload:{text:'PRIVATE_PAYLOAD_CANARY'}})});
  assert.equal(result.status,'VERIFIED');assert.equal(result.sqlAndQueueSamples[0].sqlLatencyMs,3.25);assert.equal(result.sqlAndQueueSamples[0].jobCompletionMs,null);assert.equal(JSON.stringify(result).includes('PRIVATE_'),false);
 }finally{await f.close();}
});
test('bounds retained telemetry during longer runs while counting every sample and measuring all HTTP latencies',async()=>{
 const f=await fixture();let measured=0;try{
  const result=await runLoad({origin:f.origin,nonce,root,profile:{virtualUsers:20,maxInFlightHttpRequests:4,targetRps:1000},maxRequests:21,maxTelemetrySamples:2,workloads:[{name:'dashboard',run:({fetch})=>fetch('/read')}],measure:async()=>({sqlLatencyMs:++measured})});
  assert.equal(result.status,'VERIFIED');assert.equal(result.requests,21);assert.equal(result.host.length,2);assert.equal(result.sqlAndQueueSamples.length,2);
  assert.deepEqual(result.telemetryRetention,{limitPerStream:2,hostSamples:21,retainedHostSamples:2,droppedHostSamples:19,metricSamples:3,retainedMetricSamples:2,droppedMetricSamples:1,policy:'Most recent bounded samples; HTTP percentiles include every attempted request'});
  assert.ok(result.host[1].atMs>=result.host[0].atMs);assert.equal(result.sqlAndQueueSamples.at(-1).sqlLatencyMs,3);assert.ok(result.observedMinimumFreeRamBytes>0);assert.ok(result.observedMaximumRunnerRssBytes>0);assert.ok(result.p99Ms>=result.p50Ms);
 }finally{await f.close();}
});
