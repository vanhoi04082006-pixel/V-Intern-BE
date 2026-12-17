const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path');
const {validateVitestReport}=require('./vitest-evidence.cjs');
test('registry returns absolute source-test paths even for a relative repository argument',()=>{
 const fs=require('node:fs'),{vitestRegistry}=require('./vitest-evidence.cjs'),base=path.resolve(__dirname,'../../.runtime'),directory=fs.mkdtempSync(path.join(base,'vitest-registry-')),src=path.join(directory,'src'),file=path.join(src,'fixture.test.ts');
 fs.mkdirSync(src);fs.writeFileSync(file,'// synthetic registry fixture');
 try{assert.deepEqual(vitestRegistry(path.relative(process.cwd(),directory)),[file]);}finally{fs.unlinkSync(file);fs.rmdirSync(src);fs.rmdirSync(directory);}
});
const file=path.resolve('synthetic.test.ts'),sample=()=>({success:true,numTotalTestSuites:2,numPassedTestSuites:2,numFailedTestSuites:0,numPendingTestSuites:0,numTotalTests:1,numPassedTests:1,numFailedTests:0,numPendingTests:0,numTodoTests:0,snapshot:{added:0,filesAdded:0,filesRemoved:0,filesUnmatched:0,filesUpdated:0,matched:0,total:0,unchecked:0,unmatched:0,updated:0,failure:false,didUpdate:false,filesRemovedList:[],uncheckedKeysByFile:[]},testResults:[{name:file,status:'passed',message:'',assertionResults:[{fullName:'synthetic measured assertion',status:'passed',failureMessages:[]}]}]});
test('counts measured assertions and files separately from nested Vitest suite count',()=>assert.deepEqual(validateVitestReport(sample(),[file]),{passed:1,files:1,reportedSuites:2}));
test('rejects failures, skips, todos, incomplete counts and changed registry',()=>{
 for(const patch of [{success:false},{numTodoTests:1},{numPendingTests:1},{numFailedTests:1},{numTotalTests:2},{numPassedTestSuites:1},{numTotalTestSuites:0}])assert.throws(()=>validateVitestReport({...sample(),...patch},[file]));
 for(const status of ['failed','skipped','todo','pending']){const raw=sample();raw.testResults[0].assertionResults[0].status=status;assert.throws(()=>validateVitestReport(raw,[file]));}
 for(const expected of [[],[path.resolve('missing.test.ts')],[file,file]])assert.throws(()=>validateVitestReport(sample(),expected));
});
test('rejects snapshot mutation, duplicate files, missing assertions and file-level errors',()=>{
 for(const patch of [{added:1},{didUpdate:true},{unchecked:1},{filesRemovedList:['x']}]){const raw=sample();Object.assign(raw.snapshot,patch);assert.throws(()=>validateVitestReport(raw,[file]));}
 for(const mutate of [raw=>raw.testResults.push(raw.testResults[0]),raw=>raw.testResults[0].assertionResults=[],raw=>raw.testResults[0].message='Unhandled error',raw=>raw.testResults[0].assertionResults[0].failureMessages=['error']]){const raw=sample();mutate(raw);assert.throws(()=>validateVitestReport(raw,[file]));}
});
