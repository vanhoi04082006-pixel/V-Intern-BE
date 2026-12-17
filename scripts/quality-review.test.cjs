/* Synthetic reviewer names below are test doubles, never reviews of the actual corpus. */
require('./project-storage.cjs')();
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {loadCorpus,worksheet,reviewTemplate,appendReview,report}=require('./quality-review.cjs');
const {sampleContentHash}=require('../dist/ai/evaluation/quality-acceptance');
const root=path.resolve(__dirname,'../..'),folder=fs.mkdtempSync(path.join(root,'.runtime','quality-review-unit-'));
const sample={id:'review-fixture',kind:'cv',roleCode:'backend',split:'acceptance',classification:'synthetic',labelStatus:'AI_ASSISTED',labelAuthor:'fixture-author',rubricVersion:'fixture-v1',input:{documentPath:'cv/synthetic.pdf',sections:[{heading:'Skills',text:'Synthetic content only'}],reviewerRole:'=UNTRUSTED_CELL()'},expected:{score:60,scoreRange:[55,65],decision:'pass',roleCodes:['backend'],findings:[],evidence:['p1 synthetic skill evidence'],rationale:'Synthetic provisional label used only for testing the review tool.'},facets:['near-threshold'],pairId:null,technicalEvidence:[]};
const sha=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
fs.writeFileSync(path.join(folder,'samples.json'),JSON.stringify([sample]));fs.writeFileSync(path.join(folder,'manifest.json'),JSON.stringify({schemaVersion:1,samplesSha256:sha(fs.readFileSync(path.join(folder,'samples.json')))}));fs.writeFileSync(path.join(folder,'manifest.sha256'),sha(fs.readFileSync(path.join(folder,'manifest.json'))));
const ledger=path.join(folder,'synthetic-test-reviews.jsonl');
const event={sampleId:sample.id,sampleHash:sampleContentHash(sample),rubricVersion:sample.rubricVersion,previousStatus:'AI_ASSISTED',status:'HUMAN_REVIEWED',reviewer:'Synthetic Unit Reviewer A',reviewerRole:'Synthetic test double only',reviewedAt:'2026-12-04T00:00:00Z',evidence:['Unit test evidence only; no actual human review'],reason:'Synthetic ledger transition fixture, never a corpus label approval.',reviewerScore:60,verdict:'agree',independent:false,acknowledgeHumanReview:true};
test('worksheet keeps provisional status, reference/AI/reviewer columns and neutralizes spreadsheet formulas',()=>{
 const csv=worksheet(folder);assert.ok(csv.startsWith('\uFEFF'));assert.match(csv,/Expected score/);assert.match(csv,/AI score/);assert.match(csv,/Reviewer score/);assert.match(csv,/AI_ASSISTED/);assert.match(csv,/'=UNTRUSTED_CELL/);assert.equal(loadCorpus(folder).samples.length,1);
});
test('blank review template never records or manufactures a human confirmation',()=>{
 const draft=reviewTemplate(folder,sample.id);assert.equal(draft.acknowledgeHumanReview,false);assert.equal(draft.reviewer,'');assert.throws(()=>appendReview(folder,path.join(folder,'unconfirmed.jsonl'),draft));assert.equal(fs.existsSync(path.join(folder,'unconfirmed.jsonl')),false);
});
test('append-only review ledger supports multiple transitions, exact replay, hashes and independent identities',()=>{
 assert.equal(appendReview(folder,ledger,event).status,'HUMAN_REVIEWED');assert.equal(appendReview(folder,ledger,event).replayed,true);
 const independent={...event,previousStatus:'HUMAN_REVIEWED',status:'INDEPENDENT_VERIFIED',reviewer:'Synthetic Unit Reviewer B',independent:true};
 assert.equal(appendReview(folder,ledger,independent).events,2);
 assert.equal(fs.readFileSync(ledger,'utf8').trim().split('\n').length,2);
 assert.equal(report(folder,[],ledger).approvedSamples,0);assert.equal(report(folder,[],ledger).independentAcceptance,'BLOCKED BY MANUAL STEP');
 assert.throws(()=>appendReview(folder,ledger,{...event,sampleHash:'a'.repeat(64)}),/Stale/);
});
test('competing review commands are refused and existing ledger bytes remain unchanged',()=>{
 const before=fs.readFileSync(ledger);fs.writeFileSync(ledger+'.lock','synthetic lock');
 assert.throws(()=>appendReview(folder,ledger,event),/EEXIST/);assert.deepEqual(fs.readFileSync(ledger),before);fs.unlinkSync(ledger+'.lock');
});
test('corpus content cannot be edited after model results without breaking immutable integrity',()=>{
 const file=path.join(folder,'samples.json'),before=fs.readFileSync(file);fs.appendFileSync(file,' ');assert.throws(()=>loadCorpus(folder),/integrity/);fs.writeFileSync(file,before);
});
