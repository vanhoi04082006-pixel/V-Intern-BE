/* One verification mutation followed only by bounded candidate-owned status reads. */
'use strict';
const uuid=value=>typeof value==='string'&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(value);
const terminal=['booked','waitlisted','needs_information','cv_rejected','failed','cancelled','deferred'];
function cvVerificationWorkload(raw){
 if(!raw||typeof raw!=='object'||Array.isArray(raw)||Object.keys(raw).some(key=>!['participants','maximumPolls'].includes(key))||!Array.isArray(raw.participants)||raw.participants.length<1||raw.participants.length>10000)throw Error('CV_VERIFICATION_CONFIGURATION');
 const maximumPolls=raw.maximumPolls??25;if(!Number.isSafeInteger(maximumPolls)||maximumPolls<1||maximumPolls>100)throw Error('CV_VERIFICATION_CONFIGURATION');
 const ids=new Set(),tokens=new Set(),participants=raw.participants.map(row=>{
  if(!row||typeof row!=='object'||Array.isArray(row)||Object.keys(row).some(key=>!['applicationId','roundId','verificationToken','revision','expectedStatus','expectedRoleCode'].includes(key))||!uuid(row.applicationId)||!uuid(row.roundId)||typeof row.verificationToken!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(row.verificationToken)||!Number.isSafeInteger(row.revision)||row.revision<1||row.revision>2147483647||!terminal.includes(row.expectedStatus)||row.expectedRoleCode!==undefined&&(typeof row.expectedRoleCode!=='string'||!/^[-A-Za-z0-9_.]{1,32}$/.test(row.expectedRoleCode))||row.expectedStatus==='booked'&&!row.expectedRoleCode)throw Error('CV_VERIFICATION_CONFIGURATION');
  const applicationId=row.applicationId.toLowerCase();if(ids.has(applicationId)||tokens.has(row.verificationToken))throw Error('DUPLICATE_CV_VERIFICATION_SCENARIO');ids.add(applicationId);tokens.add(row.verificationToken);
  return {...row,applicationId,roundId:row.roundId.toLowerCase()};
 });
 const claimed=new Set();
 return {name:'cv-verification-processing',run:async({index,fetchCandidateSession,fetchJson})=>{
  if(!Number.isSafeInteger(index)||index<0||index>=participants.length)throw Error('CV_VERIFICATION_PARTICIPANT_UNAVAILABLE');
  if(claimed.has(index))throw Error('CV_VERIFICATION_ALREADY_DISPATCHED');
  if(typeof fetchCandidateSession!=='function'||typeof fetchJson!=='function')throw Error('CV_VERIFICATION_DISPATCHER_UNAVAILABLE');
  claimed.add(index);const participant=participants[index];
  const verified=await fetchCandidateSession('/api/v1/applications/verify',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({token:participant.verificationToken})});
  if(verified.status!==201||verified.json?.verified!==true||typeof verified.candidateCookie!=='string'||!/^vintern_candidate=[A-Za-z0-9_-]{43}$/.test(verified.candidateCookie))throw Error('CV_VERIFICATION_SESSION_CONTRACT');
  const headers={Cookie:verified.candidateCookie};
  for(let poll=0;poll<maximumPolls;poll++){
   const response=await fetchJson('/api/v1/applications/me',{headers}),view=response.json;
   if(response.status!==200||typeof view?.id!=='string'||view.id.toLowerCase()!==participant.applicationId||typeof view.roundId!=='string'||view.roundId.toLowerCase()!==participant.roundId||view.revision!==participant.revision||view.hasCv!==true)throw Error('CV_CANDIDATE_CONTEXT_CONTRACT');
   if(view.status===participant.expectedStatus){
    if(view.status==='booked'&&(view.matchedRole!==participant.expectedRoleCode||view.booking?.status!=='confirmed'||view.booking.roleCode!==participant.expectedRoleCode))throw Error('CV_PROCESSING_BOOKING_CONTRACT');
    return;
   }
   if(!['queued','analyzing','retry_wait'].includes(view.status))throw Error('CV_PROCESSING_UNEXPECTED_STATE');
  }
  throw Error('SAFE_STOP_CV_PROCESSING_POLL_BUDGET');
 }};
}
module.exports={cvVerificationWorkload};
