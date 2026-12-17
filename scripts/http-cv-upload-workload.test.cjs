require('./project-storage.cjs')();
const test=require('node:test'),assert=require('node:assert/strict');
const {cvUploadWorkload}=require('./http-cv-upload-workload.cjs');
const roundId='00000000-0000-4000-8000-000000000001';
const input=()=>({syntheticOnly:true,roundId,pdfBytes:Buffer.from('%PDF-1.4\nSYNTHETIC_UPLOAD_TEST\n%%EOF'),participants:[{email:'900000000000000000001@lachong.edu.vn',fullName:'Synthetic candidate 1'}]});
test('submits an actual multipart body through the shared bounded JSON dispatcher without retaining payloads',async()=>{
 const workload=cvUploadWorkload(input()),calls=[];
 await workload.run({index:0,fetchJson:async(route,init)=>{calls.push({route,init});return {status:201,json:{accepted:true}};}});
 assert.equal(workload.name,'cv-upload');assert.equal(calls.length,1);assert.equal(calls[0].route,'/api/v1/applications');
 const body=calls[0].init.body;assert.ok(body instanceof FormData);assert.equal(body.get('roundId'),roundId);assert.equal(body.get('consentVersion'),'cv-consent-v1');
 assert.equal(body.get('email'),input().participants[0].email);assert.equal(body.get('cv').type,'application/pdf');assert.equal(body.get('cv').name,'synthetic-cv.pdf');
 assert.equal(await body.get('cv').text(),input().pdfBytes.toString());assert.equal(calls[0].init.headers,undefined);
 assert.doesNotMatch(JSON.stringify(workload),/SYNTHETIC_UPLOAD_TEST|lachong|candidate|00000000/);
});
test('rejects invalid or real-unmarked input, duplicate participant identity and oversized parser payloads',()=>{
 for(const patch of [{syntheticOnly:false},{syntheticOnly:undefined},{roundId:'bad'},{participants:[]},{participants:[{email:'person@example.com',fullName:'Synthetic candidate'}]},{pdfBytes:Buffer.from('fake PDF')},{pdfBytes:Buffer.alloc(5242881)}])assert.throws(()=>cvUploadWorkload({...input(),...patch}));
 const f=input();f.participants.push({...f.participants[0]});assert.throws(()=>cvUploadWorkload(f),/DUPLICATE/);
});
test('does not retry a rejected or unknown mutation and claims an index before dispatch',async()=>{
 for(const response of [{status:400,json:{}},{status:201,json:{}},{status:200,json:{accepted:true}}]){
  const workload=cvUploadWorkload(input());let calls=0;
  await assert.rejects(workload.run({index:0,fetchJson:async()=>{calls++;return response;}}));
  await assert.rejects(workload.run({index:0,fetchJson:async()=>{calls++;return {status:201,json:{accepted:true}};}}),/ALREADY_DISPATCHED/);assert.equal(calls,1);
 }
 const workload=cvUploadWorkload(input());let calls=0;
 await assert.rejects(workload.run({index:0,fetchJson:async()=>{calls++;throw Error('CONNECTION_LOST_AFTER_SUBMIT');}}));
 await assert.rejects(workload.run({index:0,fetchJson:async()=>{calls++;}}),/ALREADY_DISPATCHED/);assert.equal(calls,1);
});
test('copies fixture references and keeps concurrently dispatched distinct participants independent',async()=>{
 const f=input();f.participants.push({email:'900000000000000000002@lachong.edu.vn',fullName:'Synthetic candidate 2'});const workload=cvUploadWorkload(f);
 f.pdfBytes.fill(0);f.participants[0].email='changed';const received=[];
 await Promise.all([0,1].map(index=>workload.run({index,fetchJson:async(_route,init)=>{received.push({email:init.body.get('email'),text:await init.body.get('cv').text()});return {status:201,json:{accepted:true}};}})));
 assert.equal(new Set(received.map(row=>row.email)).size,2);assert.ok(received.every(row=>row.text.startsWith('%PDF-')));
 await assert.rejects(workload.run({index:2,fetchJson:async()=>{throw Error('MUST_NOT_DISPATCH');}}),/PARTICIPANT_UNAVAILABLE/);
});
