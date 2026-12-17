/* Acknowledged intake + readback only; no AI grading, official score mutation or replay. */
'use strict';
const uuid=value=>typeof value==='string'&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(value);
const same=(value,expected)=>typeof value==='string'&&value.toLowerCase()===expected.toLowerCase();
function submissionWorkload(raw){
 if(!raw||typeof raw!=='object'||Array.isArray(raw)||Object.keys(raw).some(key=>key!=='participants')||!Array.isArray(raw.participants)||raw.participants.length<1||raw.participants.length>10000)throw Error('SUBMISSION_CONFIGURATION');
 let fixtureBytes=0;
 const tasks=new Set(),participants=raw.participants.map(row=>{
  if(!row||typeof row!=='object'||Array.isArray(row)||Object.keys(row).some(key=>!['userId','token','taskId','projectId','version','prUrl','ref','summary','expectedHeadSha'].includes(key))||![row.userId,row.taskId,row.projectId].every(uuid)||typeof row.token!=='string'||row.token.length<1||row.token.length>16384||!/^[A-Za-z0-9_.-]+$/.test(row.token)||!Number.isSafeInteger(row.version)||row.version<1||row.version>=2147483647||typeof row.prUrl!=='string'||row.prUrl.length>512||!/^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/pull\/[1-9][0-9]{0,8}$/.test(row.prUrl)||typeof row.summary!=='string'||row.summary.trim().length<10||row.summary.length>4000||row.ref!==undefined&&(typeof row.ref!=='string'||!row.ref.trim()||row.ref.length>200||/[\r\n\0]/.test(row.ref))||row.expectedHeadSha!==null&&(typeof row.expectedHeadSha!=='string'||!/^[a-f0-9]{40}$/i.test(row.expectedHeadSha)))throw Error('SUBMISSION_CONFIGURATION');
  for(const value of Object.values(row))if(typeof value==='string')fixtureBytes+=Buffer.byteLength(value);
  if(fixtureBytes>16777216)throw Error('SUBMISSION_FIXTURE_BUDGET');
  const taskId=row.taskId.toLowerCase();if(tasks.has(taskId))throw Error('DUPLICATE_SUBMISSION_SCENARIO');tasks.add(taskId);return {...row,userId:row.userId.toLowerCase(),taskId,projectId:row.projectId.toLowerCase(),expectedHeadSha:row.expectedHeadSha?.toLowerCase()??null};
 });
 const claimed=new Set();
 return {name:'submission',run:async({index,fetchJson})=>{
  if(!Number.isSafeInteger(index)||index<0||index>=participants.length||typeof fetchJson!=='function')throw Error('SUBMISSION_PARTICIPANT_UNAVAILABLE');
  if(claimed.has(index))throw Error('SUBMISSION_ALREADY_DISPATCHED');claimed.add(index);
  const participant=participants[index],taskRoute='/api/v1/tasks/'+participant.taskId,headers={Authorization:'Bearer '+participant.token};
  const request=(route,method='GET',body)=>fetchJson(route,{method,headers:{...headers,...(body?{'content-type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
  const principal=await request('/api/v1/auth/me');if(principal.status!==200||!same(principal.json?.id,participant.userId))throw Error('SUBMISSION_PRINCIPAL_CONTRACT');
  const checkTask=(response,submitted)=>{const row=response.json;if(response.status!==200||!same(row?.id,participant.taskId)||!same(row.projectId,participant.projectId)||!same(row.assigneeId,participant.userId)||row.version!==participant.version+(submitted?1:0)||row.status!==(submitted?'review':'doing'))throw Error('SUBMISSION_TASK_CONTEXT_CONTRACT');};
  checkTask(await request(taskRoute),false);
  const created=await request(taskRoute+'/submissions','POST',{prUrl:participant.prUrl,summary:participant.summary,version:participant.version,...(participant.ref===undefined?{}:{ref:participant.ref})});
  const checkSubmission=row=>{if(!row||!uuid(row.id)||!same(row.taskId,participant.taskId)||!same(row.internId,participant.userId)||row.prUrl!==participant.prUrl||row.status!=='submitted'||(participant.expectedHeadSha===null?row.headSha!=null:!same(row.headSha,participant.expectedHeadSha)))throw Error('SUBMISSION_PERSISTENCE_CONTRACT');};
  if(created.status!==201)throw Error('SUBMISSION_HTTP_CONTRACT');checkSubmission(created.json);const submissionId=created.json.id.toLowerCase();
  const readback=await request(taskRoute+'/submissions');if(readback.status!==200||!Array.isArray(readback.json))throw Error('SUBMISSION_READBACK_CONTRACT');
  const matches=readback.json.filter(row=>same(row?.id,submissionId));if(matches.length!==1)throw Error('SUBMISSION_READBACK_CONTRACT');checkSubmission(matches[0]);
  checkTask(await request(taskRoute),true);
 }};
}
module.exports={submissionWorkload};
