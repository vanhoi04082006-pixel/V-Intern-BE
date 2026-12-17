require('./project-storage.cjs')();require('ts-node/register/transpile-only');
const test=require('node:test'),assert=require('node:assert/strict');
const {operationsAlerts}=require('../src/common/operations-alerts');
const GiB=1073741824;
const healthy=()=>({ramFreeBytes:2*GiB,disk:{status:'available',availableBytes:3*GiB},sqlPool:{status:'available',pendingAcquires:0},http:{completedRequests:100,serverErrors:0},enabled:true,runtime:'online'});
const get=(input,code)=>operationsAlerts(input,'2026-12-06T00:00:00.000Z').checks.find(row=>row.code===code);
test('measured healthy samples clear only their own checks and contain no supplied identities',()=>{
 const report=operationsAlerts({...healthy(),password:'PRIVATE_SECRET',email:'PRIVATE_EMAIL'},'2026-12-06T00:00:00.000Z');
 assert.equal(report.policyVersion,'local-operations-v1');assert.equal(report.checks.length,5);assert.ok(report.checks.every(row=>row.state==='clear'));assert.doesNotMatch(JSON.stringify(report),/PRIVATE_/);
});
test('RAM and project disk alerts use exact published byte thresholds',()=>{
 const input=healthy();for(const [code,key,threshold] of [['HOST_RAM_LOW','ramFreeBytes',GiB],['PROJECT_DISK_LOW','disk',2*GiB]]){
  for(const delta of [-1,0,1]){input[key]=key==='disk'?{status:'available',availableBytes:threshold+delta}:threshold+delta;const row=get(input,code);assert.equal(row.state,delta<0?'firing':'clear');assert.equal(row.threshold,threshold);assert.equal(row.observedValue,threshold+delta);}
 }
});
test('unavailable, malformed and contradictory readings stay unknown, never healthy or zero',()=>{
 for(const value of [undefined,null,-1,NaN,Infinity,'0',Number.MAX_SAFE_INTEGER+1])assert.equal(get({...healthy(),ramFreeBytes:value},'HOST_RAM_LOW').state,'unknown');
 assert.equal(get({...healthy(),disk:{status:'unavailable',availableBytes:3*GiB}},'PROJECT_DISK_LOW').observedValue,null);
 assert.equal(get({...healthy(),sqlPool:{status:'unavailable',pendingAcquires:0}},'SQL_POOL_WAITERS').state,'unknown');
 for(const http of [{completedRequests:0,serverErrors:0},{completedRequests:99,serverErrors:99},{completedRequests:100,serverErrors:101}])assert.equal(get({...healthy(),http},'HTTP_SERVER_FAILURES').state,'unknown');
});
test('SQL pending acquisitions and lifetime HTTP failures expose measured scope and recover on new snapshots',()=>{
 const input=healthy();input.sqlPool.pendingAcquires=1;input.http.serverErrors=5;
 assert.equal(get(input,'SQL_POOL_WAITERS').state,'firing');const failure=get(input,'HTTP_SERVER_FAILURES');assert.equal(failure.state,'firing');assert.equal(failure.observedValue,.05);assert.equal(failure.window,'since_process_start');
 input.http.serverErrors=4;assert.equal(get(input,'HTTP_SERVER_FAILURES').state,'clear');input.sqlPool.pendingAcquires=0;assert.equal(get(input,'SQL_POOL_WAITERS').state,'clear');
});
test('AI offline/configuration/missing model fire; simulation and unselected modes never imply production health',()=>{
 for(const runtime of ['offline','configuration_error','model_unconfigured','invalid_response'])assert.equal(get({...healthy(),runtime},'LOCAL_AI_UNAVAILABLE').state,'firing');
 for(const input of [{enabled:false,runtime:'not_selected'},{enabled:true,runtime:'simulation'}])assert.equal(get({...healthy(),...input},'LOCAL_AI_UNAVAILABLE').state,'not_applicable');
 assert.equal(get({...healthy(),runtime:'future_value'},'LOCAL_AI_UNAVAILABLE').state,'unknown');
});
