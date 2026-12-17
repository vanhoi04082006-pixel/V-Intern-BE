require('./project-storage.cjs')();
const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path');
const fs=require('node:fs'),crypto=require('node:crypto'),{execFileSync}=require('node:child_process');
const {pathToFileURL}=require('node:url');
const {validateNativeBrowserReport}=require('./native-browser-fixture.cjs');
const file=path.join(__dirname,'native-browser-entry.cjs'),cases=['first','second'];
function events(){return [...cases.map((name,index)=>({type:'test:pass',data:{name,nesting:1,testNumber:index+1,file,details:{type:'test',duration_ms:1}}})),{type:'test:plan',data:{nesting:1,count:2,file}},{type:'test:pass',data:{name:'fixture suite',nesting:0,testNumber:1,file,details:{type:'suite',duration_ms:2}}},{type:'test:plan',data:{nesting:0,count:1}},{type:'test:summary',data:{success:true,counts:{tests:2,failed:0,passed:2,cancelled:0,skipped:0,todo:0,topLevel:1,suites:1},duration_ms:3}}];}
const encode=rows=>rows.map(row=>JSON.stringify(row)).join('\n');
test('qualifies measured native events without pretending they are a Jest run',()=>{assert.deepEqual(validateNativeBrowserReport(encode(events()),cases),{passed:2,suites:1,engine:'node:test'});});
test('refuses missing/extra/reordered/failed cases, changed paths and interrupted summaries',()=>{
 for(const mutate of [rows=>rows.pop(),rows=>rows[0].data.name='other',rows=>rows[1].data.testNumber=1,rows=>rows[0].type='test:fail',rows=>rows[0].data.file=path.resolve('other.cjs'),rows=>rows[0].data.skip=true,rows=>rows.at(-1).data.counts.cancelled=1,rows=>rows.at(-1).data.counts.todo=1,rows=>rows.at(-1).data.success=false]){const rows=events();mutate(rows);assert.throws(()=>validateNativeBrowserReport(encode(rows),cases));}
 assert.throws(()=>validateNativeBrowserReport(encode(events()),[...cases,'missing']));
});
test('never qualifies malformed or oversized native output',()=>{for(const text of ['','not json','x'.repeat(4194305)])assert.throws(()=>validateNativeBrowserReport(text,cases));});
test('actual native bridge preserves serial before/test/after hooks and standalone expect assertions',()=>{
 const root=path.resolve(__dirname,'../..'),directory=fs.mkdtempSync(path.join(root,'.runtime/native-browser-adapter-')),folder=path.join(directory,'test');fs.mkdirSync(folder);
 const names=Array.from({length:7},(_,index)=>'synthetic adapter case '+index),spec=path.join(folder,'cv-monitor-browser.sql-spec.js');
 fs.writeFileSync(path.join(folder,'e2e-setup.js'),'global.nativeBeforeSetup=true;');
 fs.writeFileSync(path.join(folder,'e2e-ai-throttle-setup.js'),"global.nativeAfterSetup=expect.getState().testPath.endsWith('cv-monitor-browser.sql-spec.ts');");
 fs.writeFileSync(spec,"describe('synthetic adapter fixture',()=>{let stage=0;beforeAll(()=>{expect(global.nativeBeforeSetup).toBe(true);expect(global.nativeAfterSetup).toBe(true);expect(stage).toBe(0);stage=1;},5000);afterAll(()=>expect(stage).toBe(8));"+names.map((name,index)=>'it('+JSON.stringify(name)+',async()=>{expect(stage).toBe('+(index+1)+');stage++;},5000);').join('')+'});');
 const manifest=path.join(directory,'manifest.json');fs.writeFileSync(manifest,JSON.stringify({status:'VERIFIED',directory,testFile:spec,cases:names}));
 const sha=crypto.createHash('sha256').update(fs.readFileSync(manifest)).digest('hex'),report=path.join(directory,'result.jsonl');
 const env={...process.env,PROJECT_STORAGE_ROOT:root,DB_NAME:'VIntern_E2E_CI_1_1',E2E_DB_NAME:'VIntern_E2E_CI_1_1',LOCAL_AI_E2E_BROWSER_COMPILED_MANIFEST:manifest,LOCAL_AI_E2E_BROWSER_COMPILED_SHA256:sha};delete env.NODE_TEST_CONTEXT;
 execFileSync(process.execPath,['--test','--experimental-test-isolation=none','--test-concurrency=1','--test-reporter',pathToFileURL(path.join(__dirname,'native-browser-reporter.cjs')).href,'--test-reporter-destination',report,file],{cwd:path.resolve(__dirname,'..'),env,windowsHide:true,encoding:'utf8',maxBuffer:65536,timeout:10000});
 assert.deepEqual(validateNativeBrowserReport(fs.readFileSync(report,'utf8'),names),{passed:7,suites:1,engine:'node:test'});
});
