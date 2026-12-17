const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
require('./project-storage.cjs')();
const {browserCases,validateBrowserResult,validateArtifacts,assertNoHoistedMocks,load}=require('./compiled-browser-fixture.cjs');
const ts=require('typescript');
test('rejects an altered manifest before trusting its replacement artifact hashes',()=>{
 const directory=fs.mkdtempSync(path.join(process.env.TEMP,'compile-manifest-pin-')),file=path.join(directory,'manifest.json'),crypto=require('node:crypto');
 fs.writeFileSync(file,'{"status":"VERIFIED","artifacts":[]}');const expected=crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
 fs.appendFileSync(file,' ');assert.throws(()=>load(file,expected),/pinned/);assert.throws(()=>load(file),/pinned/);
});
test('rejects mock hoisting dependencies that plain TypeScript does not implement',()=>{
 for(const method of ['mock','unmock','enableAutomock','disableAutomock','deepUnmock'])assert.throws(()=>assertNoHoistedMocks('jest.'+method+'("module")',ts));
 assert.doesNotThrow(()=>assertNoHoistedMocks('const spy=jest.fn();',ts));
});
test('collects the seven original browser cases and refuses conditional/skipped registration',()=>{
 const source=fs.readFileSync(path.join(__dirname,'../test/cv-monitor-browser.sql-spec.ts'),'utf8');
 const cases=browserCases(source,ts);assert.equal(cases.length,7);assert.equal(new Set(cases).size,7);
 assert.throws(()=>browserCases(source.replace("it('uses the final build","it.skip('uses the final build"),ts));
 assert.throws(()=>browserCases(source.replace("it('uses the final build","if(false) it('uses the final build"),ts));
});
test('refuses a green JSON summary when a browser assertion was omitted or skipped',()=>{
 const names=['first','second'];
 const result={success:true,wasInterrupted:false,numFailedTests:0,numPendingTests:0,numTodoTests:0,numRuntimeErrorTestSuites:0,numFailedTestSuites:0,numPendingTestSuites:0,numPassedTestSuites:1,numTotalTestSuites:1,numPassedTests:2,numTotalTests:2,openHandles:[],snapshot:{failure:false,didUpdate:false,added:0,filesAdded:0,filesRemoved:0,filesUnmatched:0,filesUpdated:0,matched:0,total:0,unchecked:0,unmatched:0,updated:0,filesRemovedList:[],uncheckedKeysByFile:[]},testResults:[{name:path.resolve('compiled-browser-fixture.js'),status:'passed',assertionResults:names.map(title=>({title,fullName:'suite '+title,status:'passed',failureMessages:[]}))}]};
 assert.equal(validateBrowserResult(result,result.testResults[0].name,names).passed,2);
 assert.throws(()=>validateBrowserResult(result,result.testResults[0].name,[...names,'missing']));
 const skipped=structuredClone(result);skipped.testResults[0].assertionResults[1].status='pending';assert.throws(()=>validateBrowserResult(skipped,result.testResults[0].name,names));
});
test('validates every emitted byte and rejects extra files and path escape',()=>{
 const root=fs.mkdtempSync(path.join(process.env.TEMP,'compiled-browser-contract-')),file=path.join(root,'test.js');fs.writeFileSync(file,'"use strict";');
 const sha256=require('node:crypto').createHash('sha256').update(fs.readFileSync(file)).digest('hex'),manifest={directory:root,artifacts:[{path:'test.js',sha256}]};
 assert.equal(validateArtifacts(manifest),true);fs.appendFileSync(file,'changed');assert.throws(()=>validateArtifacts(manifest));fs.writeFileSync(file,'"use strict";');
 fs.writeFileSync(path.join(root,'extra.js'),'extra');assert.throws(()=>validateArtifacts(manifest));
 assert.throws(()=>validateArtifacts({...manifest,artifacts:[{path:'../outside.js',sha256}]}));
});
test('isolated AST inspection preserves the exact dependency/case contract before its process exits',()=>{
 const {readBrowserContract}=require('./compiled-browser-fixture.cjs'),contract=readBrowserContract();
 const source=fs.readFileSync(path.join(__dirname,'../test/cv-monitor-browser.sql-spec.ts'),'utf8');assert.deepEqual(contract.cases,browserCases(source,ts));assert.ok(contract.dependencyClosureFiles>100);
});
