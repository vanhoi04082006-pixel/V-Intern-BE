const test=require('node:test'),assert=require('node:assert/strict'),{setTimeout:delay}=require('node:timers/promises');
const {createIntakeProfiler}=require('./cv-intake-profiler.cjs');
test('measures actual concurrent stages only inside synthetic intake, preserving receiver and output',async()=>{
 const profile=createIntakeProfiler(),target={value:7,async extract(input){await delay(5);return this.value+input;}},original=target.extract;
 profile.attach(target,'extract','parser.extract');assert.equal(await target.extract(1),8);
 assert.deepEqual(await Promise.all([profile.run(()=>target.extract(2)),profile.run(()=>target.extract(3))]),[9,10]);
 const report=profile.snapshot();assert.equal(report.stages['parser.extract'].count,2);assert.equal(report.stages['intake.total'].count,2);assert.equal(report.stages['storage.save'].p50Ms,null);assert.ok(report.stages['parser.extract'].p50Ms>=1);assert.equal(report.stages['parser.extract'].successes,2);
 profile.restore();assert.equal(target.extract,original);
});
test('preserves the exact error and does not record private arguments, output or error text',async()=>{
 const profile=createIntakeProfiler(),failure=Error('PRIVATE_ERROR_CANARY'),target={async enqueue(secret){throw failure;}};
 profile.attach(target,'enqueue','mail.enqueue');await assert.rejects(profile.run(()=>target.enqueue('PRIVATE_PAYLOAD_CANARY')),error=>error===failure);
 const report=profile.snapshot();assert.equal(report.stages['mail.enqueue'].failures,1);assert.equal(report.stages['intake.total'].failures,1);assert.equal(JSON.stringify(report).includes('PRIVATE_'),false);profile.restore();
});
test('bounds samples without mislabelling truncated percentiles as whole-run measurements',async()=>{
 const profile=createIntakeProfiler({maximumSamplesPerStage:2});for(let i=0;i<5;i++)await profile.run(async()=>i);
 const row=profile.snapshot().stages['intake.total'];assert.equal(row.count,5);assert.equal(row.retainedSamples,2);assert.equal(row.droppedSamples,3);assert.match(row.percentileScope,/NOT VERIFIED/);
 assert.throws(()=>createIntakeProfiler({maximumSamplesPerStage:20001}),/Bounded/);assert.throws(()=>profile.attach({x(){}},'x','untrusted-stage'),/known/);
});
test('does not replace a method changed by another owner during cleanup',()=>{
 const profile=createIntakeProfiler(),target={async extract(){},async save(){}},originalSave=target.save;profile.attach(target,'save','storage.save');profile.attach(target,'extract','parser.extract');const replacement=async()=>1;target.extract=replacement;assert.throws(()=>profile.restore(),/another owner/);assert.equal(target.extract,replacement);assert.equal(target.save,originalSave);
});
test('labels all DataSource SQL calls as queries, including calls forwarded by a transaction manager',async()=>{
 const profile=createIntakeProfiler(),db={async query(){return [{synthetic:true}];},async transaction(work){return work({query:()=>db.query()});}};
 profile.attach(db,'query','database.query');profile.attach(db,'transaction','database.transaction');
 await profile.run(()=>db.transaction(em=>em.query()));const result=profile.snapshot();
 assert.equal(result.stages['database.query'].count,1);assert.equal(result.stages['database.transaction'].count,1);assert.equal(Object.hasOwn(result.stages,'database.preflight_query'),false);assert.match(result.scope,/overlap/);profile.restore();
});
