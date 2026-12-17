const {test}=require('node:test'),assert=require('node:assert/strict');
const {mixedWorkload}=require('./http-mixed-workload.cjs');
const names=['registration-authentication','dashboard','cv-upload','cv-verification-processing','ai-interview','task-assignment','submission','code-review-grading','realtime-notifications'];
test('maps every mixed scenario to one domain and a distinct phase-local participant index without fan-out',async()=>{
 const seen=[],workload=mixedWorkload(names.map(name=>({name,run:async({index,fetchJson})=>{seen.push({name,index});await fetchJson('/read');}})));
 await Promise.all(Array.from({length:18},(_,index)=>workload.run({index,fetchJson:async()=>({status:200})})));assert.equal(workload.name,'mixed');assert.deepEqual(seen,names.concat(names).map((name,index)=>({name,index:Math.floor(index/9)})));
});
test('shares original bounded dispatcher semantics including private candidate-session capability without retaining payloads',async()=>{
 const context={index:0,programId:'program',phaseId:'phase',fetch:async(route)=>route,fetchJson:async()=>({json:{private:'PRIVATE_CANARY'}}),fetchCandidateSession:async()=>({candidateCookie:'PRIVATE_CAPABILITY_CANARY'})},calls=[];
 const workload=mixedWorkload([{name:'cv-verification-processing',run:async c=>{assert.equal(c.programId,'program');assert.equal(c.phaseId,'phase');calls.push(await c.fetch('/raw'),await c.fetchJson('/json'),await c.fetchCandidateSession('/verify'));}},{name:'dashboard',run:async()=>{}}]);
 await workload.run(context);assert.equal(calls.length,3);assert.doesNotMatch(JSON.stringify(workload),/PRIVATE_/);
});
test('claims before child dispatch and never replays unknown outcomes or concurrent duplicate indices',async()=>{
 let mutations=0;const workload=mixedWorkload([{name:'submission',run:async({fetchJson})=>{await fetchJson('/submission');throw Error('UNKNOWN_AFTER_MUTATION');}},{name:'dashboard',run:async()=>{}}]);
 await assert.rejects(workload.run({index:0,fetchJson:async()=>{mutations++;}}),/UNKNOWN_AFTER_MUTATION/);await assert.rejects(workload.run({index:0,fetchJson:async()=>{mutations++;}}),/ALREADY_DISPATCHED/);assert.equal(mutations,1);
 const parallel=mixedWorkload([{name:'task-assignment',run:async({fetchJson})=>fetchJson('/assign')},{name:'dashboard',run:async()=>{}}]),results=await Promise.allSettled([parallel.run({index:0,fetchJson:async()=>{mutations++;}}),parallel.run({index:0,fetchJson:async()=>{mutations++;}})]);assert.equal(results.filter(r=>r.status==='fulfilled').length,1);assert.equal(mutations,2);
});
test('refuses a child that reports completion without using the shared bounded HTTP dispatcher',async()=>{
 const workload=mixedWorkload([{name:'submission',run:async()=>{}},{name:'dashboard',run:async()=>{}}]);await assert.rejects(workload.run({index:0,fetchJson:async()=>{}}),/NO_BOUNDED_HTTP/);
});
test('rejects ambiguous/recursive/unknown mixes and preserves the original child functions after caller mutation',async()=>{
 for(const raw of [null,[],[{name:'dashboard',run:async()=>{}}],[{name:'dashboard',run:async()=>{}},{name:'dashboard',run:async()=>{}}],[{name:'mixed',run:async()=>{}},{name:'dashboard',run:async()=>{}}],[{name:'unknown',run:async()=>{}},{name:'dashboard',run:async()=>{}}]])assert.throws(()=>mixedWorkload(raw));
 let called=0;const raw=[{name:'dashboard',run:async({fetchJson})=>{called++;await fetchJson('/read');}},{name:'realtime-notifications',run:async()=>{}}],workload=mixedWorkload(raw);raw[0].run=async()=>{throw Error('MUTATED');};raw.reverse();await workload.run({index:0,fetchJson:async()=>{}});assert.equal(called,1);await assert.rejects(workload.run({index:-1,fetchJson:async()=>{}}),/INDEX/);
});
