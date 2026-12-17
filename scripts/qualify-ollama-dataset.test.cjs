const {test}=require('node:test'),assert=require('node:assert/strict');
require('./project-storage.cjs')();
const {reviewBundle,requireReviewedDataset,collectReviewed,routes}=require('./qualify-ollama-dataset.cjs');
test('exports pending synthetic review material without pretending human labels exist',()=>{const bundle=reviewBundle();assert.equal(bundle.humanLabels,0);assert.equal(bundle.status,'BLOCKED BY MANUAL STEP');assert.equal(bundle.outputReviewRequired,true);assert.equal(Object.keys(routes).length,15);assert.equal(requireReviewedDataset instanceof Function,true);assert.throws(()=>requireReviewedDataset(bundle.dataset),/BLOCKED BY MANUAL STEP/);});
test('never dispatches an unreviewed corpus',async()=>{let called=false;await assert.rejects(collectReviewed(reviewBundle().dataset,{forRequest:()=>{called=true;throw Error('Not permitted');}}),/BLOCKED BY MANUAL STEP/);assert.equal(called,false);});
test('tests routing and output guards with explicitly simulated reviewer/provider fixtures, never approving semantics',async()=>{
 const dataset=structuredClone(reviewBundle().dataset);
 // Synthetic provenance strings test schema/routing only; these objects never become approved production labels.
 for(const c of dataset.cases){c.labelSource='human';c.semanticGate='reviewed';c.humanReviewId='unit-fixture-not-an-actual-review';}
 let cursor=0;const provider={forRequest:()=>({generateStructured:async()=>({provider:'mock',model:'synthetic-fixture',data:dataset.cases[cursor++].baselineOutput,latencyMs:1,inputTokens:null,outputTokens:null})})};
 const report=await collectReviewed(dataset,provider,{simulated:true,freeRam:()=>1073741824,prepareDocument:async c=>({input:c.input,document:{mimeType:'application/pdf',data:Buffer.from('synthetic renderer fixture'),pageCount:1}})});assert.equal(report.status,'MOCK VERIFIED');assert.equal(report.cases.length,15);assert.equal(report.semanticGate,'BLOCKED BY MANUAL STEP');assert.equal(report.inferencePerformed,false);
});
