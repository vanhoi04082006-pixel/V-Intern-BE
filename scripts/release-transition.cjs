'use strict';
// No operation is executed by importing this module or by creating a plan.
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const {verifyRelease}=require('./release-package.cjs');
function sha(file){
 const digest=crypto.createHash('sha256'),fd=fs.openSync(file,'r'),buffer=Buffer.alloc(65536);
 try{for(;;){const count=fs.readSync(fd,buffer,0,buffer.length,null);if(!count)break;digest.update(buffer.subarray(0,count));}return digest.digest('hex');}
 finally{fs.closeSync(fd);}
}
const validHash=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
function local(root,value){
 if(typeof value!=='string'||!path.isAbsolute(value))throw Error('PROJECT_PATH_REQUIRED');
 const full=path.resolve(value);
 if(!full.toLowerCase().startsWith(root.toLowerCase()+path.sep))throw Error('PROJECT_PATH_REQUIRED');
 for(let cursor=full;cursor.toLowerCase()!==root.toLowerCase();cursor=path.dirname(cursor)){
  try{if(fs.lstatSync(cursor).isSymbolicLink())throw Error('REPARSE_PATH_REFUSED');}catch(error){if(error.code!=='ENOENT')throw error;}
 }
 return full;
}
function read(file){
 if(!fs.statSync(file).isFile()||fs.statSync(file).size>33554432)throw Error('BOUNDED_MANIFEST_REQUIRED');
 try{return JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''));}catch{throw Error('INVALID_MANIFEST_JSON');}
}
function manifest(root,file,expectedHash,label){
 file=local(root,file);
 if(!validHash(expectedHash)||sha(file)!==expectedHash)throw Error(label+'_MANIFEST_INTEGRITY');
 const value=read(file);
 if(value.schemaVersion!==1||!value.services?.api||!value.services?.web||!Array.isArray(value.artifacts))throw Error('PAIRED_RELEASE_REQUIRED');
 const packageFile=value.artifacts.find(row=>path.basename(row.path??'')==='release-package.json');
 if(!packageFile||packageFile.sha256!==value.packageManifestHash)throw Error('PACKAGE_IDENTITY_REQUIRED');
 const packageDirectory=path.dirname(local(root,packageFile.path));
 verifyRelease(root,{directory:packageDirectory,expectedManifestHash:value.packageManifestHash});
 const metadata=read(packageFile.path);
 if(metadata.windowsReleaseProtocolVersion!==1)throw Error('WINDOWS_RELEASE_PROTOCOL_UNSUPPORTED');
 for(const key of ['releaseId','backendRevision','frontendRevision','buildTimeApiBaseUrl']){
  if(value[key]!==metadata[key])throw Error('RUNTIME_PACKAGE_IDENTITY_MISMATCH');
 }
 for(const name of ['api','web']){
  const service=value.services[name];
  if(!Array.isArray(service.arguments)||service.arguments.length!==1||
   local(root,service.arguments[0]).toLowerCase()!==path.resolve(packageDirectory,metadata.entrypoints[name]).toLowerCase())throw Error('PACKAGE_ENTRYPOINT_MISMATCH');
  if(local(root,service.workingDirectory).toLowerCase()!==path.resolve(packageDirectory,name==='api'?'api':metadata.webWorkingDirectory).toLowerCase())throw Error('PACKAGE_WORKDIR_MISMATCH');
  const env=local(root,service.environmentFile);
  if(!fs.statSync(env).isFile()||fs.statSync(env).size>1048576||env.toLowerCase().startsWith(packageDirectory.toLowerCase()+path.sep))throw Error('PRIVATE_ENVIRONMENT_REQUIRED');
  if(!validHash(service.environmentSha256)||sha(env)!==service.environmentSha256)throw Error('PRIVATE_ENVIRONMENT_CHANGED');
 }
 return {file,hash:expectedHash,value,packageDirectory};
}
function health(value){
 let url;try{url=new URL(value);}catch{throw Error('LOOPBACK_HEALTH_REQUIRED');}
 if(!['http:','https:'].includes(url.protocol)||!['127.0.0.1','[::1]'].includes(url.hostname)||url.username||url.password||url.search||url.hash)throw Error('LOOPBACK_HEALTH_REQUIRED');
 return url.href;
}
function planTransition(root,config){
 root=fs.realpathSync(root);
 if(!['install','update','rollback'].includes(config.operation)||!/^[a-f0-9-]{36}$/.test(config.requestId??'')||
  !/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(config.requestId))throw Error('EXPLICIT_OPERATION_AND_UUID_REQUIRED');
 const stateDirectory=local(root,config.stateDirectory),activeManifest=path.join(stateDirectory,'active-release.json');
 const target=manifest(root,config.targetManifest,config.expectedTargetManifestHash,'TARGET');
 if(target.file.toLowerCase().startsWith(stateDirectory.toLowerCase()+path.sep)||
  stateDirectory.toLowerCase().startsWith(target.packageDirectory.toLowerCase()+path.sep)||
  target.packageDirectory.toLowerCase().startsWith(stateDirectory.toLowerCase()+path.sep))throw Error('IMMUTABLE_RELEASE_OUTSIDE_SERVICE_STATE_REQUIRED');
 let current=null;
 if(config.operation==='install'){
  if(fs.existsSync(activeManifest)||config.expectedCurrentManifestHash)throw Error('INSTALL_REQUIRES_NO_ACTIVE_RELEASE');
 }else{
  if(!fs.existsSync(activeManifest)||!validHash(config.expectedCurrentManifestHash)||sha(activeManifest)!==config.expectedCurrentManifestHash)throw Error('CURRENT_RELEASE_CHANGED');
  current=manifest(root,activeManifest,config.expectedCurrentManifestHash,'CURRENT');
  if(current.value.buildTimeApiBaseUrl!==target.value.buildTimeApiBaseUrl)throw Error('PUBLIC_ORIGIN_CHANGE_REQUIRES_SEPARATE_PROXY_QUALIFICATION');
 }
 const wrapper=local(root,config.winSWExecutable);
 if(!validHash(config.expectedWinSWHash)||sha(wrapper)!==config.expectedWinSWHash)throw Error('WRAPPER_INTEGRITY');
 if(!path.isAbsolute(config.powerShellExecutable??'')||path.basename(config.powerShellExecutable).toLowerCase()!=='pwsh.exe'||!fs.statSync(config.powerShellExecutable).isFile())throw Error('EXISTING_POWERSHELL_REQUIRED');
 const acknowledgements=['releaseQualified','backupVerified','schemaCompatible'];
 const blockers=acknowledgements.filter(name=>config.acknowledgements?.[name]!==true).map(name=>'OPERATOR_ATTESTATION_'+name.toUpperCase());
 return {schemaVersion:1,root,requestId:config.requestId,operation:config.operation,stateDirectory,activeManifest,
  targetManifest:target.file,targetManifestHash:target.hash,currentManifestHash:current?.hash??null,
  winSWExecutable:wrapper,winSWHash:config.expectedWinSWHash,powerShellExecutable:config.powerShellExecutable,
  apiHealthUrl:health(config.apiHealthUrl),webHealthUrl:health(config.webHealthUrl),
  targetReleaseId:target.value.releaseId,currentReleaseId:current?.value.releaseId??null,
  steps:config.operation==='install'?['activateTarget','configure','installApi','installWeb','startApi','startWeb','health']:
   ['stopWeb','stopApi','activateTarget','configure','startApi','startWeb','health'],
  applyAllowed:blockers.length===0,blockers,operatorAttestationsIndependentlyVerified:false,
  databaseMutationSupported:false,servicesInstalledByPlanning:false,productionAcceptance:'NOT VERIFIED'};
}
function canonical(value){
 if(Array.isArray(value))return value.map(canonical);
 if(value&&typeof value==='object')return Object.fromEntries(Object.keys(value).sort().map(key=>[key,canonical(value[key])]));
 return value;
}
function writeAtomic(file,contents){
 const temporary=file+'.'+crypto.randomUUID()+'.tmp';
 const fd=fs.openSync(temporary,'wx');
 try{fs.writeFileSync(fd,contents);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
 fs.renameSync(temporary,file);
}
function safeCode(error){return /^[A-Z][A-Z0-9_]{0,63}$/.test(error?.code??'')?error.code:'RELEASE_TRANSITION_FAILED';}
async function runTransition(root,config,driver){
 root=fs.realpathSync(root);
 const state=local(root,config.stateDirectory);
 if(!/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(config.requestId??''))throw Error('EXPLICIT_OPERATION_AND_UUID_REQUIRED');
 const intentHash=crypto.createHash('sha256').update(JSON.stringify(canonical(config))).digest('hex');
 const journalFile=local(root,path.join(state,'history',config.requestId+'.json'));
 function replay(){
  if(!fs.existsSync(journalFile))return null;
  const previous=read(journalFile);
  if(previous.intentHash!==intentHash)throw Error('REQUEST_ID_CONFLICT');
  if(!previous.result)throw Error('INCOMPLETE_TRANSITION_REQUIRES_RECONCILIATION');
  return previous.result;
 }
 const existing=replay();if(existing)return existing;
 let plan=planTransition(root,config);
 if(!plan.applyAllowed)throw Error('OPERATOR_ATTESTATIONS_REQUIRED');
 fs.mkdirSync(path.dirname(journalFile),{recursive:true});
 const lock=local(root,path.join(state,'.release-transition.lock'));let lockFd;
 try{lockFd=fs.openSync(lock,'wx');}catch(error){if(error.code==='EEXIST')throw Error('TRANSITION_LOCKED');throw error;}
 let journal,mutationStarted=false,previousSnapshot;
 const save=()=>writeAtomic(journalFile,JSON.stringify(journal,null,2));
 async function step(name,recovery=false){
  const row={name,status:'RUNNING',startedAt:new Date().toISOString()};
  (recovery?journal.recoverySteps:journal.steps).push(row);save();
  try{
   if(name==='activateTarget'||name==='activatePrevious'){
    const source=name==='activateTarget'?plan.targetManifest:previousSnapshot;
    const expected=name==='activateTarget'?plan.targetManifestHash:plan.currentManifestHash;
    if(sha(source)!==expected)throw Object.assign(Error(),{code:'MANIFEST_CHANGED_BEFORE_ACTIVATION'});
    writeAtomic(plan.activeManifest,fs.readFileSync(source));
   }else{
    const observation=await driver.step(name,plan);
    if(observation?.status!=='VERIFIED')throw Object.assign(Error(),{code:'STEP_READBACK_NOT_VERIFIED'});
   }
   row.status='VERIFIED';
  }catch(error){row.status='FAILED';row.errorCode=safeCode(error);throw error;}
  finally{row.completedAt=new Date().toISOString();save();}
 }
 try{
  fs.writeFileSync(lockFd,JSON.stringify({requestId:config.requestId,pid:process.pid,intentHash}));fs.fsyncSync(lockFd);
  const raced=replay();if(raced)return raced;
  plan=planTransition(root,config);
  journal={schemaVersion:1,requestId:plan.requestId,intentHash,operation:plan.operation,status:'RUNNING',
   startedAt:new Date().toISOString(),targetManifestHash:plan.targetManifestHash,currentManifestHash:plan.currentManifestHash,
   targetReleaseId:plan.targetReleaseId,currentReleaseId:plan.currentReleaseId,steps:[],recoverySteps:[]};save();
  await driver.preflight(plan);
  // Recheck hashes and CAS after all external/static preflight work, before any service or active-pointer mutation.
  plan=planTransition(root,config);
  if(plan.currentManifestHash){
   previousSnapshot=local(root,path.join(state,'history',plan.requestId+'.previous.json'));
   fs.copyFileSync(plan.activeManifest,previousSnapshot,fs.constants.COPYFILE_EXCL);
   if(sha(previousSnapshot)!==plan.currentManifestHash)throw Object.assign(Error(),{code:'CURRENT_RELEASE_CHANGED'});
   journal.previousManifestSnapshot=previousSnapshot;save();
  }
  mutationStarted=true;
  for(const name of plan.steps)await step(name);
  journal.status='VERIFIED';
  journal.result={status:'VERIFIED',requestId:plan.requestId,operation:plan.operation,targetReleaseId:plan.targetReleaseId,
   recoveryStatus:null,requiresOperatorReconciliation:false,databaseChanged:false,productionAcceptance:'NOT VERIFIED',
   scope:'Service control/readiness and artifact transition only; no SQL migrations, model inference or HTTPS acceptance'};
 }catch(error){
  if(!journal)throw error;
  journal.status='FAILED';const errorCode=safeCode(error);let recoveryStatus=null;
  if(mutationStarted){
   try{
    await step('stopWeb',true);await step('stopApi',true);
    if(previousSnapshot){
     manifest(root,previousSnapshot,plan.currentManifestHash,'PREVIOUS');
     await step('activatePrevious',true);await step('configure',true);await step('startApi',true);await step('startWeb',true);await step('health',true);
     recoveryStatus='VERIFIED';
    }else recoveryStatus='NOT VERIFIED';
   }catch(recoveryError){recoveryStatus='FAILED';journal.recoveryErrorCode=safeCode(recoveryError);}
  }
  journal.result={status:'FAILED',requestId:plan.requestId,operation:plan.operation,errorCode,recoveryStatus,
   requiresOperatorReconciliation:mutationStarted&&recoveryStatus!=='VERIFIED',databaseChanged:false,productionAcceptance:'NOT VERIFIED'};
 }finally{
  if(journal){journal.completedAt=new Date().toISOString();save();}
  fs.closeSync(lockFd);fs.unlinkSync(lock);
 }
 return journal.result;
}
function invokePowerShell(executable,args){
 const {execFile}=require('node:child_process');
 return new Promise(resolve=>execFile(executable,args,{windowsHide:true,timeout:90000,maxBuffer:65536},(error,stdout)=>resolve({code:error?1:0,stdout})));
}
function createWindowsDriver({invoke=invokePowerShell}={}){
 async function execute(step,plan){
  const planFile=local(plan.root,path.join(plan.stateDirectory,'history',plan.requestId+'.plan.json'));
  const contents=JSON.stringify(plan);
  if(!fs.existsSync(planFile))fs.writeFileSync(planFile,contents,{flag:'wx'});
  else if(fs.readFileSync(planFile,'utf8')!==contents)throw Object.assign(Error('WINDOWS_PLAN_CHANGED'),{code:'WINDOWS_PLAN_CHANGED'});
  const result=await invoke(plan.powerShellExecutable,['-NoLogo','-NoProfile','-NonInteractive','-File',
   path.resolve(__dirname,'../deploy/windows/Invoke-VInternReleaseStep.ps1'),'-PlanFile',planFile,'-ExpectedPlanHash',sha(planFile),'-Step',step]);
  let observation;try{observation=JSON.parse(result.stdout);}catch{}
  if(result.code!==0||observation?.status!=='VERIFIED'){
   const code=/^[A-Z][A-Z0-9_]{0,63}$/.test(observation?.errorCode??'')?observation.errorCode:'WINDOWS_STEP_FAILED';
   throw Object.assign(Error(code),{code});
  }
  return {status:'VERIFIED'};
 }
 return {preflight:plan=>execute('preflight',plan),step:(name,plan)=>execute(name,plan)};
}
module.exports={planTransition,runTransition,createWindowsDriver};
if(require.main===module){
 (async()=>{
  const root=fs.realpathSync(path.resolve(process.env.PROJECT_STORAGE_ROOT??path.resolve(__dirname,'../..')));
  process.env.PROJECT_STORAGE_ROOT=root;require('./project-storage.cjs')();
  const mode=process.argv[2],config=read(local(root,process.argv[3]));let result;
  if(mode==='plan')result=planTransition(root,config);
  else if(mode==='apply'&&process.platform==='win32'&&process.argv[4]==='--operator-approved-production-host')result=await runTransition(root,config,createWindowsDriver());
  else throw Object.assign(Error(),{code:'EXPLICIT_PLAN_OR_PRODUCTION_APPLY_REQUIRED'});
  process.stdout.write(JSON.stringify(result)+'\n');if(result.status==='FAILED')process.exitCode=1;
 })().catch(error=>{process.stderr.write(safeCode(error)+'\n');process.exitCode=1;});
}
