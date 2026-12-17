const {test}=require('node:test'),assert=require('node:assert/strict');
const {taskAssignmentWorkload}=require('./http-task-assignment-workload.cjs');
const uuid=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const input=()=>({participants:[{managerId:uuid(1),managerToken:'PRIVATE_MANAGER',assigneeId:uuid(2),assigneeToken:'PRIVATE_ASSIGNEE',taskId:uuid(3),projectId:uuid(4),expectedVersion:1}]});
function dispatcher({edit=()=>{},unknown=false}={}){
 let assigned=false;const calls=[];
 return {calls,fetchJson:async(route,init)=>{
  calls.push({route,method:init.method});const token=init.headers.Authorization;let response;
  if(route==='/api/v1/auth/me')response={status:200,json:{id:token==='Bearer PRIVATE_MANAGER'?uuid(1):uuid(2)}};
  else if(route==='/api/v1/tasks/'+uuid(3)){
   if(init.method==='PATCH'){assert.equal(token,'Bearer PRIVATE_MANAGER');assert.deepEqual(JSON.parse(init.body),{expectedVersion:1,assigneeId:uuid(2)});assigned=true;if(unknown)throw Error('UNKNOWN_AFTER_ASSIGNMENT');}
   response={status:200,json:{id:uuid(3),projectId:uuid(4),assigneeId:assigned?uuid(2):null,version:assigned?2:1,status:'todo'}};
  }else throw Error('Unexpected route');edit(response,route,init,calls.length);return response;
 }};
}
test('assigns exactly once under the managing principal and version, then reads the same task as its assignee',async()=>{
 const workload=taskAssignmentWorkload(input()),dispatch=dispatcher();await workload.run({index:0,...dispatch});assert.equal(workload.name,'task-assignment');assert.deepEqual(dispatch.calls.map(c=>c.method),['GET','GET','PATCH','GET','GET']);assert.equal(JSON.stringify(workload).includes('PRIVATE_'),false);
});
test('rejects denied/foreign principals, stale version and wrong project or assignee readback',async()=>{
 for(const edit of [
  (r,p)=>{if(p==='/api/v1/auth/me')r.status=401;},
  (r,p)=>{if(p==='/api/v1/auth/me')r.json.id=uuid(9);},
  (r,p)=>{if(p.startsWith('/api/v1/tasks/'))r.json.projectId=uuid(9);},
  (r,p)=>{if(p.startsWith('/api/v1/tasks/'))r.json.version=100;},
  (r,p,i)=>{if(i.method==='PATCH')r.json.assigneeId=uuid(9);},
  (r,p,i,n)=>{if(n===5)r.status=403;},
 ]){const dispatch=dispatcher({edit});await assert.rejects(taskAssignmentWorkload(input()).run({index:0,...dispatch}));assert.ok(dispatch.calls.filter(c=>c.method==='PATCH').length<=1);}
});
test('never replays unknown assignment outcomes or concurrent duplicate indices',async()=>{
 const workload=taskAssignmentWorkload(input()),dispatch=dispatcher({unknown:true});await assert.rejects(workload.run({index:0,...dispatch}),/UNKNOWN_AFTER_ASSIGNMENT/);await assert.rejects(workload.run({index:0,...dispatch}),/ALREADY_DISPATCHED/);assert.equal(dispatch.calls.filter(c=>c.method==='PATCH').length,1);
 const concurrent=taskAssignmentWorkload(input()),other=dispatcher(),results=await Promise.allSettled([concurrent.run({index:0,...other}),concurrent.run({index:0,...other})]);assert.equal(results.filter(r=>r.status==='fulfilled').length,1);assert.equal(other.calls.filter(c=>c.method==='PATCH').length,1);
});
test('validates bounded distinct fixture tasks and copies caller context',async()=>{
 for(const patch of [{participants:[]},{unknown:true},{participants:[{...input().participants[0],expectedVersion:0}]},{participants:[{...input().participants[0],managerToken:'bad\r\ntoken'}]},{participants:[{...input().participants[0],assigneeId:uuid(1)}]}])assert.throws(()=>taskAssignmentWorkload({...input(),...patch}));
 assert.throws(()=>taskAssignmentWorkload({participants:[input().participants[0],input().participants[0]]}),/DUPLICATE/);
 const raw=input(),workload=taskAssignmentWorkload(raw);raw.participants[0].managerToken='changed';raw.participants[0].expectedVersion=10;await workload.run({index:0,...dispatcher()});
 const row=input().participants[0],participants=Array.from({length:3000},(_,n)=>({...row,taskId:uuid(1000+n),managerToken:'x'.repeat(4000),assigneeToken:'y'.repeat(4000)}));assert.throws(()=>taskAssignmentWorkload({participants}),/FIXTURE_BUDGET/);
});
