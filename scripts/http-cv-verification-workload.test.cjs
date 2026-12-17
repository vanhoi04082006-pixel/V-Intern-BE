const test=require('node:test'),assert=require('node:assert/strict');
const {cvVerificationWorkload}=require('./http-cv-verification-workload.cjs');
const id='00000000-0000-4000-8000-000000000001',round='00000000-0000-4000-8000-000000000002',token='v'.repeat(43),cookie='vintern_candidate='+'c'.repeat(43);
const input=()=>({participants:[{applicationId:id,roundId:round,verificationToken:token,revision:1,expectedStatus:'booked',expectedRoleCode:'fixture-role'}],maximumPolls:5});
const view=status=>({id:id.toUpperCase(),roundId:round.toUpperCase(),revision:1,hasCv:true,status,matchedRole:status==='booked'?'fixture-role':null,booking:status==='booked'?{status:'confirmed',roleCode:'fixture-role'}:null});
test('verifies once then reads only the owning candidate through persisted waiting/processing/completed states',async()=>{
 const calls=[],states=['queued','analyzing','booked'],workload=cvVerificationWorkload(input());
 await workload.run({index:0,fetchCandidateSession:async(route,init)=>{calls.push(route);assert.equal(JSON.parse(init.body).token,token);return {status:201,json:{verified:true},candidateCookie:cookie};},fetchJson:async(route,init)=>{calls.push(route);assert.equal(init.headers.Cookie,cookie);return {status:200,json:view(states.shift())};}});
 assert.deepEqual(calls,['/api/v1/applications/verify',...Array(3).fill('/api/v1/applications/me')]);assert.equal(workload.name,'cv-verification-processing');assert.equal(JSON.stringify(workload).includes(token),false);assert.equal(JSON.stringify(workload).includes(cookie),false);
});
test('rejects foreign identity, stale revision, permission failure and unexpected terminal outcomes without another verification',async()=>{
 for(const response of [{status:401,json:{}},{status:200,json:{...view('queued'),id:round}},{status:200,json:{...view('queued'),roundId:id}},{status:200,json:{...view('queued'),revision:2}},{status:200,json:view('cv_rejected')},{status:200,json:{...view('booked'),booking:null}},{status:200,json:{...view('booked'),matchedRole:'other-role'}}]){
  let mutations=0,reads=0;const workload=cvVerificationWorkload(input());
  await assert.rejects(workload.run({index:0,fetchCandidateSession:async()=>{mutations++;return {status:201,json:{verified:true},candidateCookie:cookie};},fetchJson:async()=>{reads++;return response;}}));assert.equal(mutations,1);assert.equal(reads,1);
 }
});
test('bounds incomplete polling and preserves an unknown verification outcome without mutation replay',async()=>{
 const workload=cvVerificationWorkload({...input(),maximumPolls:2});let mutations=0,reads=0;
 await assert.rejects(workload.run({index:0,fetchCandidateSession:async()=>{mutations++;return {status:201,json:{verified:true},candidateCookie:cookie};},fetchJson:async()=>{reads++;return {status:200,json:view('queued')};}}),/SAFE_STOP_CV_PROCESSING_POLL_BUDGET/);assert.equal(mutations,1);assert.equal(reads,2);
 await assert.rejects(workload.run({index:0,fetchCandidateSession:async()=>{mutations++;}}),/ALREADY_DISPATCHED/);assert.equal(mutations,1);
 const unknown=cvVerificationWorkload(input());await assert.rejects(unknown.run({index:0,fetchCandidateSession:async()=>{throw Error('UNKNOWN_AFTER_VERIFY');},fetchJson:async()=>{reads++;}}),/UNKNOWN_AFTER_VERIFY/);
 await assert.rejects(unknown.run({index:0,fetchCandidateSession:async()=>{mutations++;},fetchJson:async()=>{reads++;}}),/ALREADY_DISPATCHED/);assert.equal(mutations,1);
});
test('validates bounded distinct scenario identities and copies fixture references before concurrent requests',async()=>{
 for(const patch of [{participants:[]},{maximumPolls:0},{maximumPolls:101},{unknown:true},{participants:[{...input().participants[0],revision:0}]},{participants:[{...input().participants[0],verificationToken:'short'}]}])assert.throws(()=>cvVerificationWorkload({...input(),...patch}));
 assert.throws(()=>cvVerificationWorkload({...input(),participants:[input().participants[0],input().participants[0]]}),/DUPLICATE/);
 const raw=input();raw.participants.push({...raw.participants[0],applicationId:'00000000-0000-4000-8000-000000000003',verificationToken:'w'.repeat(43)});const workload=cvVerificationWorkload(raw);raw.participants[0].applicationId='changed';
 await Promise.all([0,1].map(index=>workload.run({index,fetchCandidateSession:async()=>({status:201,json:{verified:true},candidateCookie:cookie}),fetchJson:async()=>({status:200,json:{...view('booked'),id:index===0?id:'00000000-0000-4000-8000-000000000003'}})})));
});
