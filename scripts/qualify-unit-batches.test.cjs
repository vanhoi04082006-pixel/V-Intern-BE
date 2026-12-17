require('./project-storage.cjs')();
const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path'),fs=require('node:fs');
const {partition,validateUnitReport,validateDiscovery,toolchainFingerprint}=require('./qualify-unit-batches.cjs');
const files=[path.resolve('src/first.spec.ts'),path.resolve('src/second.spec.ts')];
function report(){return {success:true,wasInterrupted:false,numFailedTestSuites:0,numFailedTests:0,numPassedTestSuites:2,numPassedTests:2,numPendingTestSuites:0,numPendingTests:0,numRuntimeErrorTestSuites:0,numTodoTests:0,numTotalTestSuites:2,numTotalTests:2,openHandles:[],snapshot:{added:0,didUpdate:false,failure:false,filesAdded:0,filesRemoved:0,filesRemovedList:[],filesUnmatched:0,filesUpdated:0,matched:0,total:0,unchecked:0,uncheckedKeysByFile:[],unmatched:0,updated:0},testResults:files.map(name=>({name,status:'passed',assertionResults:[{status:'passed',fullName:'fixture assertion',failureMessages:[]}]}))};}
test('partitions the exact registry without duplicates or omission',()=>{
 assert.deepEqual(partition(files,1),[[files[0]],[files[1]]]);assert.deepEqual(partition(files,33),[files]);
 for(const size of [0,NaN,101])assert.throws(()=>partition(files,size));
 assert.throws(()=>partition([],1));assert.throws(()=>partition([files[0],files[0]],1));
});
test('toolchain fingerprint detects actual installed code and Node bytes changing with an unchanged lockfile',()=>{
 const root=path.resolve('..'),fixture=fs.mkdtempSync(path.join(root,'.runtime/unit-toolchain-fixture-')),modules=path.join(fixture,'node_modules','ts-jest');fs.mkdirSync(modules,{recursive:true});
 const code=path.join(modules,'index.js'),node=path.join(fixture,'node.exe');fs.writeFileSync(code,'version one');fs.writeFileSync(node,'synthetic Node bytes');fs.writeFileSync(path.join(fixture,'package-lock.json'),'unchanged');
 const first=toolchainFingerprint(fixture,node);fs.writeFileSync(code,'version two');const second=toolchainFingerprint(fixture,node);assert.notEqual(first.sha256,second.sha256);
 fs.writeFileSync(node,'changed synthetic Node bytes');assert.notEqual(second.sha256,toolchainFingerprint(fixture,node).sha256);
});
test('validates complete actual suite/assertion counts with strict fields',()=>{
 assert.deepEqual(validateUnitReport(report(),files),{passed:2,suites:2});
 for(const key of ['success','wasInterrupted','numTodoTests','numPendingTests','snapshot']){const value=report();delete value[key];assert.throws(()=>validateUnitReport(value,files));}
});
test('rejects skips/todo/runtime errors/interrupts and changed counts',()=>{
 for(const change of [{numPendingTests:1},{numTodoTests:1},{numRuntimeErrorTestSuites:1},{wasInterrupted:true},{numPassedTests:1},{numTotalTestSuites:3},{success:false}])assert.throws(()=>validateUnitReport({...report(),...change},files));
 const value=report();value.testResults[0].assertionResults[0].status='pending';assert.throws(()=>validateUnitReport(value,files));
});
test('rejects omitted, duplicated, substituted or empty-suite results',()=>{
 for(const mutate of [r=>r.testResults.pop(),r=>r.testResults[1].name=files[0],r=>r.testResults[1].name=path.resolve('src/unknown.spec.ts'),r=>r.testResults[1].assertionResults=[]]){const value=report();mutate(value);assert.throws(()=>validateUnitReport(value,files));}
});
test('never treats snapshot writes/removals or incomplete snapshot fields as a clean pass',()=>{
 for(const key of ['added','updated','filesAdded','filesUpdated','filesRemoved','unchecked','unmatched','filesUnmatched']){const value=report();value.snapshot[key]=1;assert.throws(()=>validateUnitReport(value,files));}
 for(const key of ['didUpdate','failure']){const value=report();value.snapshot[key]=true;assert.throws(()=>validateUnitReport(value,files));}
 const value=report();delete value.snapshot.added;assert.throws(()=>validateUnitReport(value,files));
});
test('discovery refuses duplicate/relative/outside paths rather than silently dropping them',()=>{
 const root=path.resolve('..');assert.deepEqual(validateDiscovery(JSON.stringify(files),root),files);
 for(const raw of [JSON.stringify([]),JSON.stringify([files[0],files[0]]),JSON.stringify(['relative.spec.ts']),JSON.stringify([path.parse(root).root]),'{}'])assert.throws(()=>validateDiscovery(raw,root));
});
