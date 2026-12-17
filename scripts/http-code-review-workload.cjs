/* Observe one already accepted fresh review; never trigger/retry review or confirm a grade. */
'use strict';
const uuid=value=>typeof value==='string'&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(value);
const same=(value,expected)=>typeof value==='string'&&value.toLowerCase()===expected;
function codeReviewWorkload(raw){
 if(!raw||typeof raw!=='object'||Array.isArray(raw)||Object.keys(raw).some(key=>!['participants','maximumPolls'].includes(key))||!Array.isArray(raw.participants)||raw.participants.length<1||raw.participants.length>10000)throw Error('CODE_REVIEW_CONFIGURATION');
 const maximumPolls=raw.maximumPolls??25;if(!Number.isSafeInteger(maximumPolls)||maximumPolls<1||maximumPolls>100)throw Error('CODE_REVIEW_CONFIGURATION');
 let fixtureBytes=0;const submissions=new Set(),reviews=new Set(),participants=raw.participants.map(row=>{
  if(!row||typeof row!=='object'||Array.isArray(row)||Object.keys(row).some(key=>!['userId','token','taskId','submissionId','reviewId','headSha','expectedScore','expectedTestsPassed','suiteId','suiteDigest'].includes(key))||![row.userId,row.taskId,row.submissionId,row.reviewId].every(uuid)||typeof row.token!=='string'||row.token.length<1||row.token.length>16384||!/^[A-Za-z0-9_.-]+$/.test(row.token)||typeof row.headSha!=='string'||!/^[a-f0-9]{40}$/i.test(row.headSha)||typeof row.suiteDigest!=='string'||!/^[a-f0-9]{64}$/i.test(row.suiteDigest)||typeof row.suiteId!=='string'||!/^[-A-Za-z0-9_.:]{1,80}$/.test(row.suiteId)||!Number.isFinite(row.expectedScore)||row.expectedScore<0||row.expectedScore>100||!Number.isSafeInteger(row.expectedTestsPassed)||row.expectedTestsPassed<1||row.expectedTestsPassed>50)throw Error('CODE_REVIEW_CONFIGURATION');
  for(const value of Object.values(row))if(typeof value==='string')fixtureBytes+=Buffer.byteLength(value);if(fixtureBytes>16777216)throw Error('CODE_REVIEW_FIXTURE_BUDGET');
  const normalized={...row};for(const key of ['userId','taskId','submissionId','reviewId','headSha','suiteDigest'])normalized[key]=row[key].toLowerCase();
  if(submissions.has(normalized.submissionId)||reviews.has(normalized.reviewId))throw Error('DUPLICATE_CODE_REVIEW_SCENARIO');submissions.add(normalized.submissionId);reviews.add(normalized.reviewId);return normalized;
 });
 const observed=new Set();
 return {name:'code-review-grading',run:async({index,fetchJson})=>{
  if(!Number.isSafeInteger(index)||index<0||index>=participants.length||typeof fetchJson!=='function')throw Error('CODE_REVIEW_PARTICIPANT_UNAVAILABLE');
  if(observed.has(index))throw Error('CODE_REVIEW_ALREADY_OBSERVED');observed.add(index);
  const participant=participants[index],route='/api/v1/submissions/'+participant.submissionId+'/code-reviews',request=path=>fetchJson(path,{method:'GET',headers:{Authorization:'Bearer '+participant.token}});
  const principal=await request('/api/v1/auth/me');if(principal.status!==200||!same(principal.json?.id,participant.userId))throw Error('CODE_REVIEW_PRINCIPAL_CONTRACT');
  let completed=false;
  for(let poll=0;poll<maximumPolls;poll++){
   const response=await request(route+'/history?page=1&pageSize=25'),page=response.json;
   if(response.status!==200||!same(page?.submissionId,participant.submissionId)||page.total!==1||page.page!==1||page.pageSize!==25||!Array.isArray(page.items)||page.items.length!==1)throw Error('CODE_REVIEW_FRESH_HISTORY_CONTRACT');
   const review=page.items[0];if(!same(review?.id,participant.reviewId)||!same(review.submissionId,participant.submissionId)||!same(review.headSha,participant.headSha))throw Error('CODE_REVIEW_STALE_HISTORY_CONTRACT');
   if(review.status==='awaiting_instructor'){completed=true;break;}
   if(!['queued','waiting_ai','running'].includes(review.status))throw Error('CODE_REVIEW_TECHNICAL_OR_UNEXPECTED_TERMINAL');
  }
  if(!completed)throw Error('SAFE_STOP_CODE_REVIEW_POLL_BUDGET');
  // Exact one-record fresh fixture above makes the legacy latest-review API sufficient here;
  // this does not substitute that bounded projection for complete system history.
  const response=await request(route);if(response.status!==200||!Array.isArray(response.json)||response.json.length!==1)throw Error('CODE_REVIEW_RESULT_CONTRACT');
  const review=response.json[0],tests=review?.evidence?.trustedTests;
  if(!same(review?.id,participant.reviewId)||!same(review.submissionId,participant.submissionId)||!same(review.headSha,participant.headSha)||review.status!=='awaiting_instructor'||!uuid(review.aiRunId)||!Number.isFinite(review.result?.score)||Math.abs(review.result.score-participant.expectedScore)>.01||tests?.status!=='completed'||tests.passed!==participant.expectedTestsPassed||tests.failed!==0||tests.suiteId!==participant.suiteId||!same(tests.suiteDigest,participant.suiteDigest))throw Error('CODE_REVIEW_RESULT_CONTRACT');
  const submissions=await request('/api/v1/tasks/'+participant.taskId+'/submissions');if(submissions.status!==200||!Array.isArray(submissions.json))throw Error('CODE_REVIEW_SUBMISSION_CONTRACT');
  const own=submissions.json.filter(row=>same(row?.id,participant.submissionId));
  if(own.length!==1||!same(own[0].taskId,participant.taskId)||!same(own[0].internId,participant.userId)||!same(own[0].headSha,participant.headSha)||own[0].status!=='submitted'||own[0].score!==null||own[0].reviewerId!==null)throw Error('CODE_REVIEW_OFFICIAL_GRADE_CHANGED');
 }};
}
module.exports={codeReviewWorkload};
