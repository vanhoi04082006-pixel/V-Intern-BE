/* One version-fenced manager mutation followed by independently authenticated assignee readback. */
'use strict';
const uuid=value=>typeof value==='string'&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(value);
const same=(value,expected)=>typeof value==='string'&&value.toLowerCase()===expected;
function taskAssignmentWorkload(raw){
 if(!raw||typeof raw!=='object'||Array.isArray(raw)||Object.keys(raw).some(key=>key!=='participants')||!Array.isArray(raw.participants)||raw.participants.length<1||raw.participants.length>10000)throw Error('TASK_ASSIGNMENT_CONFIGURATION');
 let fixtureBytes=0;const tasks=new Set(),participants=raw.participants.map(row=>{
  if(!row||typeof row!=='object'||Array.isArray(row)||Object.keys(row).some(key=>!['managerId','managerToken','assigneeId','assigneeToken','taskId','projectId','expectedVersion'].includes(key))||![row.managerId,row.assigneeId,row.taskId,row.projectId].every(uuid)||[row.managerToken,row.assigneeToken].some(token=>typeof token!=='string'||token.length<1||token.length>16384||!/^[A-Za-z0-9_.-]+$/.test(token))||row.managerId.toLowerCase()===row.assigneeId.toLowerCase()||row.managerToken===row.assigneeToken||!Number.isSafeInteger(row.expectedVersion)||row.expectedVersion<1||row.expectedVersion>=2147483647)throw Error('TASK_ASSIGNMENT_CONFIGURATION');
  for(const value of Object.values(row))if(typeof value==='string')fixtureBytes+=Buffer.byteLength(value);if(fixtureBytes>16777216)throw Error('TASK_ASSIGNMENT_FIXTURE_BUDGET');
  const taskId=row.taskId.toLowerCase();if(tasks.has(taskId))throw Error('DUPLICATE_TASK_ASSIGNMENT_SCENARIO');tasks.add(taskId);return {...row,taskId,projectId:row.projectId.toLowerCase(),managerId:row.managerId.toLowerCase(),assigneeId:row.assigneeId.toLowerCase()};
 });
 const claimed=new Set();
 return {name:'task-assignment',run:async({index,fetchJson})=>{
  if(!Number.isSafeInteger(index)||index<0||index>=participants.length||typeof fetchJson!=='function')throw Error('TASK_ASSIGNMENT_PARTICIPANT_UNAVAILABLE');
  if(claimed.has(index))throw Error('TASK_ASSIGNMENT_ALREADY_DISPATCHED');claimed.add(index);
  const participant=participants[index],route='/api/v1/tasks/'+participant.taskId;
  const request=(route,token,method='GET',body)=>fetchJson(route,{method,headers:{Authorization:'Bearer '+token,...(body?{'content-type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
  const principal=await request('/api/v1/auth/me',participant.managerToken);if(principal.status!==200||!same(principal.json?.id,participant.managerId))throw Error('TASK_ASSIGNMENT_MANAGER_CONTRACT');
  const checkTask=(response,assigned)=>{const task=response.json;if(response.status!==200||!same(task?.id,participant.taskId)||!same(task.projectId,participant.projectId)||task.status!=='todo'||task.version!==participant.expectedVersion+(assigned?1:0)||(assigned?!same(task.assigneeId,participant.assigneeId):task.assigneeId!==null))throw Error('TASK_ASSIGNMENT_CONTEXT_CONTRACT');};
  checkTask(await request(route,participant.managerToken),false);
  checkTask(await request(route,participant.managerToken,'PATCH',{expectedVersion:participant.expectedVersion,assigneeId:participant.assigneeId}),true);
  const assignee=await request('/api/v1/auth/me',participant.assigneeToken);if(assignee.status!==200||!same(assignee.json?.id,participant.assigneeId))throw Error('TASK_ASSIGNMENT_ASSIGNEE_CONTRACT');
  checkTask(await request(route,participant.assigneeToken),true);
 }};
}
module.exports={taskAssignmentWorkload};
