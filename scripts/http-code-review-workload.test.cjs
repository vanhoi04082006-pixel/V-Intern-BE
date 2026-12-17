const {test}=require('node:test'),assert=require('node:assert/strict');
const {codeReviewWorkload}=require('./http-code-review-workload.cjs');
const uuid=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0'),sha='a'.repeat(40),digest='b'.repeat(64);
const input=()=>({participants:[{userId:uuid(1),token:'PRIVATE_TOKEN',taskId:uuid(2),submissionId:uuid(3),reviewId:uuid(4),headSha:sha,expectedScore:90,expectedTestsPassed:1,suiteId:'synthetic-suite',suiteDigest:digest}],maximumPolls:3});
function dispatcher({states=['queued','running','awaiting_instructor'],edit=()=>{}}={}){
 const calls=[];let poll=0;
 return {calls,fetchJson:async(route,init)=>{
  calls.push(route);assert.equal(init.method,'GET');assert.equal(init.headers.Authorization,'Bearer PRIVATE_TOKEN');let response;
  if(route==='/api/v1/auth/me')response={status:200,json:{id:uuid(1)}};
  else if(route.includes('/history?'))response={status:200,json:{submissionId:uuid(3),items:[{id:uuid(4),submissionId:uuid(3),headSha:sha,status:states[Math.min(poll++,states.length-1)]}],total:1,page:1,pageSize:25}};
  else if(route==='/api/v1/submissions/'+uuid(3)+'/code-reviews')response={status:200,json:[{id:uuid(4),submissionId:uuid(3),headSha:sha,status:'awaiting_instructor',aiRunId:uuid(5),result:{score:90},evidence:{trustedTests:{status:'completed',passed:1,failed:0,suiteId:'synthetic-suite',suiteDigest:digest}}}]};
  else if(route==='/api/v1/tasks/'+uuid(2)+'/submissions')response={status:200,json:[{id:uuid(3),taskId:uuid(2),internId:uuid(1),headSha:sha,status:'submitted',score:null,reviewerId:null}]};
  else throw Error('Unexpected route');edit(response,route);return response;
 }};
}
test('observes the accepted durable review with bounded GET-only polling and leaves official grading pending',async()=>{
 const workload=codeReviewWorkload(input()),dispatch=dispatcher();await workload.run({index:0,...dispatch});assert.equal(workload.name,'code-review-grading');assert.equal(dispatch.calls.length,6);assert.equal(dispatch.calls.filter(r=>r.includes('/history?')).length,3);assert.equal(JSON.stringify(workload).includes('PRIVATE_'),false);
});
test('rejects foreign/stale history, missing exact job and unauthorized reads without mutation or replay',async()=>{
 for(const edit of [
  (r,p)=>{if(p==='/api/v1/auth/me')r.status=401;},
  (r,p)=>{if(p.includes('/history?'))r.json.submissionId=uuid(9);},
  (r,p)=>{if(p.includes('/history?'))r.json.items[0].id=uuid(9);},
  (r,p)=>{if(p.includes('/history?'))r.json.items[0].headSha='c'.repeat(40);},
  (r,p)=>{if(p.includes('/history?'))r.json.total=51;},
 ])await assert.rejects(codeReviewWorkload(input()).run({index:0,...dispatcher({edit})}));
});
test('never labels a technical, cancelled or incomplete review as a rejected assignment',async()=>{
 for(const state of ['failed','cancelled','inconclusive','needs_changes'])await assert.rejects(codeReviewWorkload(input()).run({index:0,...dispatcher({states:[state]})}),/TECHNICAL_OR_UNEXPECTED_TERMINAL/);
 const dispatch=dispatcher({states:['waiting_ai']});await assert.rejects(codeReviewWorkload(input()).run({index:0,...dispatch}),/SAFE_STOP_CODE_REVIEW_POLL_BUDGET/);assert.equal(dispatch.calls.length,4);
});
test('requires exact review score, signed-runner reference metadata, immutable SHA and unchanged official submission state',async()=>{
 for(const edit of [
  (r,p)=>{if(p.endsWith('/code-reviews'))r.json[0].result.score=NaN;},
  (r,p)=>{if(p.endsWith('/code-reviews'))r.json[0].evidence.trustedTests.failed=1;},
  (r,p)=>{if(p.endsWith('/code-reviews'))r.json[0].evidence.trustedTests.suiteDigest='c'.repeat(64);},
  (r,p)=>{if(p.endsWith('/code-reviews'))r.json[0].aiRunId=null;},
  (r,p)=>{if(p.endsWith('/submissions'))r.json[0].score=90;},
  (r,p)=>{if(p.endsWith('/submissions'))r.json[0].headSha='c'.repeat(40);},
 ])await assert.rejects(codeReviewWorkload(input()).run({index:0,...dispatcher({states:['awaiting_instructor'],edit})}));
});
test('validates fresh distinct fixture identities, text budget, configuration copy and duplicate scenario fences',async()=>{
 for(const patch of [{participants:[]},{maximumPolls:0},{maximumPolls:101},{unknown:true},{participants:[{...input().participants[0],suiteDigest:'short'}]},{participants:[{...input().participants[0],expectedTestsPassed:0}]},{participants:[{...input().participants[0],expectedScore:NaN}]}])assert.throws(()=>codeReviewWorkload({...input(),...patch}));
 assert.throws(()=>codeReviewWorkload({participants:[input().participants[0],input().participants[0]]}),/DUPLICATE/);
 const raw=input(),workload=codeReviewWorkload(raw);raw.participants[0].token='changed';await workload.run({index:0,...dispatcher({states:['awaiting_instructor']})});await assert.rejects(workload.run({index:0,...dispatcher()}),/ALREADY_OBSERVED/);
 const row=input().participants[0],participants=Array.from({length:5000},(_,n)=>({...row,submissionId:uuid(1000+n),reviewId:uuid(10000+n),token:'t'.repeat(4000)}));assert.throws(()=>codeReviewWorkload({participants}),/FIXTURE_BUDGET/);
});
