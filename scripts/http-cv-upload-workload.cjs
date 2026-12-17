/* Synthetic isolated multipart intake. The shared engine owns HTTP dispatch and safety budgets. */
'use strict';
const uuid=value=>typeof value==='string'&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(value);
function cvUploadWorkload(raw){
 if(!raw||typeof raw!=='object'||Array.isArray(raw)||Object.keys(raw).some(key=>!['syntheticOnly','roundId','pdfBytes','participants'].includes(key))||raw.syntheticOnly!==true||!uuid(raw.roundId)||!Buffer.isBuffer(raw.pdfBytes)||raw.pdfBytes.length<8||raw.pdfBytes.length>5242880||!raw.pdfBytes.subarray(0,5).equals(Buffer.from('%PDF-'))||!Array.isArray(raw.participants)||raw.participants.length<1||raw.participants.length>10000)throw Error('SYNTHETIC_CV_UPLOAD_CONFIGURATION');
 const identities=new Set(),participants=raw.participants.map(row=>{
  if(!row||typeof row!=='object'||Array.isArray(row)||Object.keys(row).some(key=>!['email','fullName'].includes(key))||typeof row.email!=='string'||!/^\d{1,64}@lachong\.edu\.vn$/i.test(row.email)||typeof row.fullName!=='string'||row.fullName.length<2||row.fullName.length>128||/[\x00-\x1f\x7f]/.test(row.fullName))throw Error('SYNTHETIC_CV_UPLOAD_CONFIGURATION');
  const email=row.email.toLowerCase();if(identities.has(email))throw Error('DUPLICATE_CV_PARTICIPANT');identities.add(email);return {email,fullName:row.fullName};
 });
 const roundId=raw.roundId,pdf=Buffer.from(raw.pdfBytes),claimed=new Set();
 return {name:'cv-upload',run:async({index,fetchJson})=>{
  if(!Number.isSafeInteger(index)||index<0||index>=participants.length||typeof fetchJson!=='function')throw Error('CV_UPLOAD_PARTICIPANT_UNAVAILABLE');
  if(claimed.has(index))throw Error('CV_UPLOAD_ALREADY_DISPATCHED');
  claimed.add(index); // An unknown HTTP outcome never authorizes another business mutation.
  const participant=participants[index],body=new FormData();
  body.set('roundId',roundId);body.set('email',participant.email);body.set('fullName',participant.fullName);body.set('consentVersion','cv-consent-v1');
  body.set('cv',new Blob([new Uint8Array(pdf)],{type:'application/pdf'}),'synthetic-cv.pdf');
  const response=await fetchJson('/api/v1/applications',{method:'POST',body});
  if(response.status!==201||response.json?.accepted!==true)throw Error('CV_UPLOAD_INTAKE_CONTRACT');
 }};
}
module.exports={cvUploadWorkload};
