/* Full default Jest registry in bounded native processes. Never substitutes isolated transpilation. */
require('./project-storage.cjs')();
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),os=require('node:os'),{execFileSync}=require('node:child_process');
const {resolveProjectPath:local}=require('./project-storage.cjs'),{runBoundedTest}=require('./bounded-test-process.cjs');
const canonical=file=>process.platform==='win32'?path.resolve(file).toLowerCase():path.resolve(file);
const integer=value=>Number.isSafeInteger(value)&&value>=0;
function partition(files,size){
 if(!Array.isArray(files)||!files.length||new Set(files.map(canonical)).size!==files.length||!Number.isSafeInteger(size)||size<1||size>100)throw Error('Invalid bounded unit partition');
 return Array.from({length:Math.ceil(files.length/size)},(_,i)=>files.slice(i*size,(i+1)*size));
}
function validateDiscovery(raw,root){
 const files=JSON.parse(raw);if(!Array.isArray(files)||!files.length||files.length>10000||files.some(file=>typeof file!=='string'||!path.isAbsolute(file)))throw Error('Invalid default Jest registry');
 for(const file of files)local(root,file);
 if(new Set(files.map(canonical)).size!==files.length)throw Error('Duplicate default Jest registry path');return files;
}
function validateUnitReport(report,expected){
 if(!report||report.success!==true||report.wasInterrupted!==false||!Array.isArray(report.testResults)||!Array.isArray(report.openHandles)||report.openHandles.length)throw Error('Incomplete or failed Jest result');
 const counts=['numFailedTestSuites','numFailedTests','numPassedTestSuites','numPassedTests','numPendingTestSuites','numPendingTests','numRuntimeErrorTestSuites','numTodoTests','numTotalTestSuites','numTotalTests'];
 if(counts.some(key=>!integer(report[key]))||['numFailedTestSuites','numFailedTests','numPendingTestSuites','numPendingTests','numRuntimeErrorTestSuites','numTodoTests'].some(key=>report[key]!==0))throw Error('Skipped, failed or incomplete Jest cases');
 const snapshot=report.snapshot;
 const snapshotCounts=['added','filesAdded','filesRemoved','filesUnmatched','filesUpdated','matched','total','unchecked','unmatched','updated'];
 if(!snapshot||snapshot.failure!==false||snapshot.didUpdate!==false||snapshotCounts.some(key=>!integer(snapshot[key]))||['added','filesAdded','filesRemoved','filesUnmatched','filesUpdated','unchecked','unmatched','updated'].some(key=>snapshot[key]!==0)||!Array.isArray(snapshot.filesRemovedList)||snapshot.filesRemovedList.length||!Array.isArray(snapshot.uncheckedKeysByFile)||snapshot.uncheckedKeysByFile.length)throw Error('Snapshot mutations or incomplete snapshot evidence');
 const names=new Set(expected.map(canonical)),seen=new Set();let assertions=0;
 for(const suite of report.testResults){
  if(typeof suite.name!=='string'||!path.isAbsolute(suite.name)||!names.has(canonical(suite.name))||seen.has(canonical(suite.name))||suite.status!=='passed'||!Array.isArray(suite.assertionResults)||!suite.assertionResults.length)throw Error('Jest suite registry mismatch');
  seen.add(canonical(suite.name));
  for(const assertion of suite.assertionResults){if(assertion.status!=='passed'||typeof assertion.fullName!=='string'||!Array.isArray(assertion.failureMessages)||assertion.failureMessages.length)throw Error('Incomplete assertion result');assertions++;}
 }
 if(seen.size!==expected.length||report.numTotalTestSuites!==expected.length||report.numPassedTestSuites!==expected.length||report.numPassedTests!==assertions||report.numTotalTests!==assertions)throw Error('Jest registry/count mismatch');
 return {passed:assertions,suites:seen.size};
}
const hashBuffer=Buffer.alloc(65536);
function hash(file){const digest=crypto.createHash('sha256'),fd=fs.openSync(file,'r');try{let size;while((size=fs.readSync(fd,hashBuffer,0,hashBuffer.length,null))>0)digest.update(hashBuffer.subarray(0,size));return digest.digest('hex');}finally{fs.closeSync(fd);}}
function toolchainFingerprint(repo,nodeExecutable=process.execPath){
 const digest=crypto.createHash('sha256');let files=0,bytes=0;
 function walk(directory,depth=0){
  if(depth>64)throw Error('Toolchain directory depth exceeded');
  for(const entry of fs.readdirSync(directory,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name))){
   const file=path.join(directory,entry.name),stat=fs.lstatSync(file);if(stat.isSymbolicLink())throw Error('Reparse toolchain paths rejected');
   if(stat.isDirectory())walk(file,depth+1);
   else if(stat.isFile()){if(++files>200000||(bytes+=stat.size)>4294967296)throw Error('Toolchain manifest budget exceeded');digest.update(JSON.stringify([path.relative(repo,file).replaceAll('\\','/'),stat.size,hash(file)]));}
   else throw Error('Unsupported toolchain artifact');
  }
 }
 walk(path.join(repo,'node_modules'));const node={path:fs.realpathSync(nodeExecutable),sha256:hash(nodeExecutable)};digest.update(JSON.stringify(node));
 return {sha256:digest.digest('hex'),files,bytes,node};
}
function fingerprint(repo){
 const names=new Set(execFileSync('git',['-C',repo,'ls-files','--cached','--others','--exclude-standard','-z'],{encoding:'utf8',windowsHide:true,maxBuffer:4194304}).split('\0').filter(Boolean));
 function walk(directory){if(!fs.existsSync(directory))return;for(const item of fs.readdirSync(directory,{withFileTypes:true})){const file=path.join(directory,item.name);if(item.isSymbolicLink())throw Error('Reparse source paths rejected');if(item.isDirectory())walk(file);else if(item.isFile())names.add(path.relative(repo,file));if(names.size>50000)throw Error('Bounded source manifest required');}}
 for(const folder of ['src','test','scripts','deploy','.github'])walk(path.join(repo,folder));
 for(const file of ['.env','.env.local','.env.test','.npmrc'])if(fs.existsSync(path.join(repo,file)))names.add(file);
 const files=[...names].filter(name=>!/^node_modules[\\/]|^dist[\\/]|^coverage[\\/]/.test(name)).sort().map(name=>{const file=local(repo,path.join(repo,name));return {path:name.replaceAll('\\','/'),sha256:fs.existsSync(file)?hash(file):null};});
 const head=execFileSync('git',['-C',repo,'rev-parse','HEAD'],{encoding:'utf8',windowsHide:true}).trim(),branch=execFileSync('git',['-C',repo,'branch','--show-current'],{encoding:'utf8',windowsHide:true}).trim();
 const toolchain=toolchainFingerprint(repo);
 return {head,branch,files,toolchain,sha256:crypto.createHash('sha256').update(JSON.stringify({head,branch,files,toolchain})).digest('hex')};
}
async function qualifyUnitBatches(config){
 if(!config||typeof config!=='object'||Array.isArray(config)||Object.keys(config).some(key=>!['output','batchSize','budgetMs'].includes(key)))throw Error('Invalid unit qualification configuration');
 const programStarted=performance.now(),budgetMs=config.budgetMs??600000;
 if(!Number.isSafeInteger(budgetMs)||budgetMs<1000||budgetMs>900000)throw Error('Bounded overall qualification budget required');
 const repo=fs.realpathSync(path.resolve(__dirname,'..')),root=fs.realpathSync(process.env.PROJECT_STORAGE_ROOT??path.resolve(repo,'..')),output=local(root,config.output),size=config.batchSize??33;
 if(fs.existsSync(output)||!output.startsWith(path.join(root,'.runtime')+path.sep)||process.env.TS_JEST_HOOKS||!Number.isSafeInteger(size)||size<1||size>100)throw Error('Fresh bounded qualification output and unchanged Jest hooks required');
 fs.mkdirSync(output,{recursive:true});const original=fingerprint(repo),environment={...process.env},report={status:'NOT VERIFIED',scope:'Complete default Jest registry in sequential native batches with original full-program ts-jest; not a default single-process CI PASS',profile:{batchSize:size,heapMiB:640,budgetMs,compiler:'Original configured ts-jest full semantic program',startupRamBytes:1879048192,executionRamReserveBytes:805306368,diskReserveBytes:1073741824},startedAt:new Date().toISOString(),sourceFingerprint:original.sha256,groups:[],registry:[],passed:0,suites:0,sourceUnchanged:true};
 fs.writeFileSync(path.join(output,'source-before.json'),JSON.stringify(original,null,2));
 const reportFile=path.join(output,'result.json'),save=()=>fs.writeFileSync(reportFile,JSON.stringify(report,null,2));save();
 const stable=()=>{const current=fingerprint(repo);if(current.sha256!==original.sha256){report.sourceUnchanged=false;throw Error('SOURCE_DRIFT_INVALIDATES_ALL_GROUPS');}return current.sha256;};
 async function execute(name,args,childBudgetMs){
  const remaining=()=>Math.floor(budgetMs-(performance.now()-programStarted));
  if(remaining()<1000){const error=Error('OVERALL_UNIT_QUALIFICATION_BUDGET');error.safeStop=true;throw error;}
  stable();const started=Date.now();while(os.freemem()<1879048192&&Date.now()-started<90000&&remaining()>1000)await new Promise(resolve=>setTimeout(resolve,1000));
  if(remaining()<1000){const error=Error('OVERALL_UNIT_QUALIFICATION_BUDGET');error.safeStop=true;throw error;}
  if(os.freemem()<1879048192){const failure=Error('LOW_AVAILABLE_RAM_BEFORE_UNIT_GROUP');failure.safeStop=true;throw failure;}
  const log=path.join(output,name+'.log'),fd=fs.openSync(log,'wx');let guard;
  try{guard=await runBoundedTest({args:['--max-old-space-size=640','--expose-gc','node_modules/jest/bin/jest.js',...args],cwd:repo,env:environment,stdio:['ignore',fd,fd],budgetMs:Math.min(childBudgetMs,remaining()),minimumAvailableRamBytes:805306368,minimumAvailableDiskBytes:1073741824,diskRoot:root,sampleIntervalMs:250});}finally{fs.closeSync(fd);}
  const unchanged=stable(),record={name,guard,sourceBefore:original.sha256,sourceAfter:unchanged,logSha256:hash(log)};report.groups.push(record);save();
  if(guard.safeStop){const error=Error(guard.safeStop);error.safeStop=true;throw error;}if(guard.exitCode!==0||guard.errorCode)throw Error('UNIT_GROUP_PROCESS_FAILED');return record;
 }
 try{
  await execute('discovery',['--runInBand','--listTests','--json'],30000);
  report.registry=validateDiscovery(fs.readFileSync(path.join(output,'discovery.log'),'utf8'),repo);save();
  const groups=partition(report.registry,size),seen=new Set();
  for(let i=0;i<groups.length;i++){
   const name='group-'+(i+1),resultFile=path.join(output,name+'.json');if(fs.existsSync(resultFile))throw Error('Fresh Jest result required');
   const entry=await execute(name,['--runInBand','--logHeapUsage','--runTestsByPath',...groups[i],'--json','--outputFile='+resultFile],120000);
   if(!fs.statSync(resultFile).isFile()||fs.statSync(resultFile).size>33554432)throw Error('Bounded complete Jest result required');
   const result=JSON.parse(fs.readFileSync(resultFile,'utf8')),validated=validateUnitReport(result,groups[i]);
   for(const file of groups[i]){const key=canonical(file);if(seen.has(key))throw Error('Duplicate aggregate suite');seen.add(key);}
   Object.assign(entry,{...validated,resultSha256:hash(resultFile),files:groups[i]});report.passed+=validated.passed;report.suites+=validated.suites;save();
   console.log(JSON.stringify({group:i+1,groups:groups.length,passed:validated.passed,suites:validated.suites,sourceUnchanged:true}));
  }
  stable();if(seen.size!==report.registry.length||report.suites!==report.registry.length)throw Error('Incomplete aggregate registry');report.status='VERIFIED';
 }catch(error){report.status=error.safeStop?'SAFE_STOP':'FAILED';report.errorCode=error.message;}
 finally{report.completedAt=new Date().toISOString();try{stable();}catch{report.status='FAILED';report.errorCode='SOURCE_DRIFT_INVALIDATES_ALL_GROUPS';}save();}
 return report;
}
module.exports={partition,validateDiscovery,validateUnitReport,toolchainFingerprint,qualifyUnitBatches};
if(require.main===module){const root=fs.realpathSync(process.env.PROJECT_STORAGE_ROOT??path.resolve(__dirname,'../..')),file=local(root,process.argv[2]);if(fs.statSync(file).size>65536)throw Error('Bounded private batch configuration required');const config=JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''));qualifyUnitBatches(config).then(report=>{console.log(JSON.stringify({status:report.status,passed:report.passed,suites:report.suites,output:config.output}));if(report.status!=='VERIFIED')process.exitCode=1;}).catch(error=>{console.error(error.message);process.exitCode=1;});}
