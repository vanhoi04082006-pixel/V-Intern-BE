require('./project-storage.cjs')();
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),{spawn}=require('node:child_process');
const {runBoundedTest}=require('./bounded-test-process.cjs');
const root=path.resolve(__dirname,'../..'),pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
test('runs a real bounded child and records actual native exit with sampled resource scope',async()=>{
 const result=await runBoundedTest({args:['-e','setTimeout(()=>process.exit(0),80)'],cwd:root,budgetMs:3000,
  minimumAvailableRamBytes:100,getAvailableRam:()=>1000,sampleIntervalMs:10,stdio:'ignore'});
 assert.equal(result.exitCode,0);assert.equal(result.safeStop,null);assert.ok(result.resourceSamples>=1);assert.equal(result.ownedMainProcessClosed,true);
 assert.equal(result.ownedProcessTreeClosed,null); // Normal exit reaps the main process; descendant status was not measured.
});
test('stops before dispatch when the resource reserve is already unavailable',async()=>{
 const result=await runBoundedTest({args:['-e','throw Error("must never execute")'],cwd:root,budgetMs:3000,
  minimumAvailableRamBytes:100,getAvailableRam:()=>99,sampleIntervalMs:10,stdio:'ignore'});
 assert.equal(result.ownedPid,null);assert.equal(result.safeStop,'LOW_AVAILABLE_RAM_DURING_SUITE');assert.equal(result.ownedProcessTreeClosed,true);
});
test('kills only its owned process tree on low resource, preserving an unrelated test-owned process',async()=>{
 const directory=fs.mkdtempSync(path.join(root,'.runtime','test-process-guard-')),pidFile=path.join(directory,'grandchild.pid');
 const other=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{windowsHide:true,stdio:'ignore'});
 const script='const {spawn}=require("node:child_process"),fs=require("node:fs");const child=spawn(process.execPath,["-e","setInterval(()=>{},1000)"],{windowsHide:true,stdio:"ignore"});fs.writeFileSync(process.argv[1],String(child.pid));setInterval(()=>{},1000);';
 try{
  const result=await runBoundedTest({args:['-e',script,pidFile],cwd:root,budgetMs:5000,minimumAvailableRamBytes:100,
   getAvailableRam:()=>fs.existsSync(pidFile)?99:1000,sampleIntervalMs:20,stdio:'ignore'});
  assert.equal(result.safeStop,'LOW_AVAILABLE_RAM_DURING_SUITE');assert.equal(result.ownedProcessTreeClosed,true);
  const grandchild=Number(fs.readFileSync(pidFile,'utf8'));let alive=true;
  for(let n=0;n<50;n++){try{process.kill(grandchild,0);}catch{alive=false;break;}await pause(20);}
  assert.equal(alive,false);assert.equal(other.exitCode,null);assert.equal(other.signalCode,null);
 }finally{other.kill();await new Promise(resolve=>other.exitCode!==null||other.signalCode!==null?resolve():other.once('exit',resolve));}
});
test('retains budget exhaustion as interruption rather than a successful test',async()=>{
 const result=await runBoundedTest({args:['-e','setInterval(()=>{},1000)'],cwd:root,budgetMs:100,
  minimumAvailableRamBytes:100,getAvailableRam:()=>1000,sampleIntervalMs:10,stdio:'ignore'});
 assert.equal(result.safeStop,'TEST_BUDGET_EXHAUSTED');assert.notEqual(result.exitCode,0);assert.equal(result.ownedProcessTreeClosed,true);
});
test('does not start compilation when the configured free-disk reserve is unavailable',async()=>{
 const result=await runBoundedTest({args:['-e','throw Error("must never run")'],cwd:root,budgetMs:3000,
  minimumAvailableRamBytes:100,getAvailableRam:()=>1000,minimumAvailableDiskBytes:100,getAvailableDisk:()=>99,sampleIntervalMs:10});
 assert.equal(result.ownedPid,null);assert.equal(result.safeStop,'LOW_AVAILABLE_DISK_DURING_SUITE');assert.equal(result.observedMinimumAvailableDiskBytes,99);
});
test('stops its owned compilation process when the sampled disk reserve is exhausted',async()=>{
 const directory=fs.mkdtempSync(path.join(root,'.runtime','test-process-disk-')),marker=path.join(directory,'started');
 const result=await runBoundedTest({args:['-e','require("node:fs").writeFileSync(process.argv[1],"ready");setInterval(()=>{},1000)',marker],cwd:root,budgetMs:3000,
  minimumAvailableRamBytes:100,getAvailableRam:()=>1000,minimumAvailableDiskBytes:100,getAvailableDisk:()=>fs.existsSync(marker)?99:1000,sampleIntervalMs:10});
 assert.equal(result.safeStop,'LOW_AVAILABLE_DISK_DURING_SUITE');assert.notEqual(result.exitCode,0);assert.equal(result.ownedProcessTreeClosed,true);assert.equal(result.diskMeasurementSource,'injected-fixture');
});
