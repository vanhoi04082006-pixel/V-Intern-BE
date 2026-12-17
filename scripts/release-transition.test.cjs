require('./project-storage.cjs')();
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const {execFileSync}=require('node:child_process');
const {createRelease}=require('./release-package.cjs');
const {planTransition,runTransition,createWindowsDriver}=require('./release-transition.cjs');
const root=path.resolve(__dirname,'../..');
const pwsh=process.env.PWSH_EXECUTABLE||execFileSync('pwsh',['-NoProfile','-Command','(Get-Process -Id $PID).Path'],{windowsHide:true,encoding:'utf8'}).trim();
const digest=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
function fixture(){
 const directory=fs.mkdtempSync(path.join(root,'.runtime','release-transition-'));
 const put=(name,value)=>{const file=path.join(directory,name);fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,value);return file;};
 put('source/dist/main.js','/* never executed */');put('source/package.json','{"name":"fixture"}');
 put('source/scripts/extract-cv.cjs','/* synthetic parser, never executed */');
 put('source/package-lock.json','{"lockfileVersion":3,"packages":{"":{}}}');
 put('web/server.js','/* never executed */');put('web/.next/required-server-files.json','{"config":{"distDir":".next"}}');
 put('static/chunk.js','/* synthetic */');
 const packed=createRelease(root,{releaseId:'transition-fixture',backendRevision:'a'.repeat(40),frontendRevision:'b'.repeat(40),
  buildTimeApiBaseUrl:'https://fixture.invalid/api/v1',backend:path.join(directory,'source'),frontendStandalone:path.join(directory,'web'),
  frontendEntry:'server.js',frontendStatic:path.join(directory,'static'),output:path.join(directory,'package'),maxBytes:2097152});
 const metadata=JSON.parse(fs.readFileSync(packed.manifest));
 const runtime={schemaVersion:1,releaseId:metadata.releaseId,backendRevision:metadata.backendRevision,frontendRevision:metadata.frontendRevision,
  buildTimeApiBaseUrl:metadata.buildTimeApiBaseUrl,packageManifestHash:packed.manifestSha256,services:{},artifacts:[]};
 for(const name of ['api','web'])runtime.services[name]={executable:process.execPath,workingDirectory:path.join(directory,'package',name),
  arguments:[path.join(directory,'package',metadata.entrypoints[name])],environmentFile:put('private/'+name+'.env','PRIVATE_TRANSITION_CANARY=never-print')};
 for(const name of ['api','web'])runtime.services[name].environmentSha256=digest(runtime.services[name].environmentFile);
 runtime.artifacts=[{path:packed.manifest,sha256:packed.manifestSha256},...metadata.files.map(row=>({path:path.join(directory,'package',row.path),sha256:row.sha256}))];
 const target=put('target.json',JSON.stringify(runtime)),wrapper=put('tools/WinSW.exe','synthetic wrapper, never executed');
 const config={requestId:crypto.randomUUID(),operation:'install',stateDirectory:path.join(directory,'services'),targetManifest:target,
  expectedTargetManifestHash:digest(target),expectedCurrentManifestHash:null,winSWExecutable:wrapper,expectedWinSWHash:digest(wrapper),
  powerShellExecutable:pwsh,
  apiHealthUrl:'http://127.0.0.1:3000/api/v1/health',webHealthUrl:'http://127.0.0.1:3001/login',
  acknowledgements:{releaseQualified:true,backupVerified:true,schemaCompatible:true}};
 return {directory,put,runtime,config};
}
test('plans a paired installation without writing files or claiming service/hardware verification',()=>{
 const f=fixture(),plan=planTransition(root,f.config);
 assert.equal(plan.operation,'install');assert.equal(plan.applyAllowed,true);assert.equal(plan.productionAcceptance,'NOT VERIFIED');
 assert.equal(fs.existsSync(f.config.stateDirectory),false);assert.ok(!JSON.stringify(plan).includes('PRIVATE_TRANSITION_CANARY'));
 assert.deepEqual(plan.steps,['activateTarget','configure','installApi','installWeb','startApi','startWeb','health']);
});
test('requires exact current release identity for update/rollback and never plans database rollback',()=>{
 const f=fixture();fs.mkdirSync(f.config.stateDirectory);const active=path.join(f.config.stateDirectory,'active-release.json');
 fs.copyFileSync(f.config.targetManifest,active);
 for(const operation of ['update','rollback']){
  const config={...f.config,operation,expectedCurrentManifestHash:digest(active)},plan=planTransition(root,config);
  assert.deepEqual(plan.steps,['stopWeb','stopApi','activateTarget','configure','startApi','startWeb','health']);
  assert.equal(plan.databaseMutationSupported,false);
  assert.throws(()=>planTransition(root,{...config,expectedCurrentManifestHash:'0'.repeat(64)}),/CURRENT_RELEASE_CHANGED/);
 }
});
test('fails closed on altered package/runtime/wrapper, external paths and missing operator attestations',()=>{
 const f=fixture();
 assert.throws(()=>planTransition(root,{...f.config,expectedTargetManifestHash:'0'.repeat(64)}),/TARGET_MANIFEST_INTEGRITY/);
 assert.throws(()=>planTransition(root,{...f.config,expectedWinSWHash:'0'.repeat(64)}),/WRAPPER_INTEGRITY/);
 assert.throws(()=>planTransition(root,{...f.config,stateDirectory:path.parse(root).root}),/PROJECT_PATH_REQUIRED/);
 assert.throws(()=>planTransition(root,{...f.config,apiHealthUrl:'http://public.invalid/health'}),/LOOPBACK_HEALTH_REQUIRED/);
 assert.equal(planTransition(root,{...f.config,acknowledgements:{}}).applyAllowed,false);
 const env=f.runtime.services.api.environmentFile,before=fs.readFileSync(env);fs.appendFileSync(env,'changed');
 assert.throws(()=>planTransition(root,f.config),/PRIVATE_ENVIRONMENT_CHANGED/);fs.writeFileSync(env,before);
 fs.appendFileSync(f.runtime.services.api.arguments[0],'tampered');assert.throws(()=>planTransition(root,f.config),/integrity mismatch/);
});
module.exports={fixture,root,digest};
function driver(f,fail){
 const calls=[];
 return {calls,async preflight(){calls.push('preflight');},async step(name){
  calls.push(name);if(fail?.(name,calls))throw Object.assign(Error('PRIVATE_DRIVER_CANARY'),{code:'FIXTURE_STEP_FAILURE'});
  return {status:'VERIFIED'};
 }};
}
test('journals installation, serializes commands and returns an exact replay without calling the driver again',async()=>{
 const f=fixture(),d=driver(f),result=await runTransition(root,f.config,d);
 assert.equal(result.status,'VERIFIED');assert.equal(result.productionAcceptance,'NOT VERIFIED');
 assert.equal(digest(path.join(f.config.stateDirectory,'active-release.json')),f.config.expectedTargetManifestHash);
 assert.deepEqual(d.calls,['preflight','configure','installApi','installWeb','startApi','startWeb','health']);
 const count=d.calls.length;assert.deepEqual(await runTransition(root,f.config,d),result);assert.equal(d.calls.length,count);
 await assert.rejects(runTransition(root,{...f.config,operation:'update'},d),/REQUEST_ID_CONFLICT/);
 const journal=JSON.parse(fs.readFileSync(path.join(f.config.stateDirectory,'history',f.config.requestId+'.json')));
 assert.equal(journal.steps.every(row=>row.status==='VERIFIED'),true);assert.ok(!JSON.stringify(journal).includes('PRIVATE_DRIVER_CANARY'));
});
test('failed update restores the exact prior pair and preserves the original failure and rollback journal',async()=>{
 const f=fixture(),prior=fixture();fs.mkdirSync(f.config.stateDirectory);
 const active=path.join(f.config.stateDirectory,'active-release.json');fs.copyFileSync(prior.config.targetManifest,active);
 Object.assign(f.config,{operation:'update',expectedCurrentManifestHash:digest(active)});
 let healthCalls=0;const d=driver(f,name=>name==='health'&&++healthCalls===1),result=await runTransition(root,f.config,d);
 assert.equal(result.status,'FAILED');assert.equal(result.recoveryStatus,'VERIFIED');assert.equal(result.errorCode,'FIXTURE_STEP_FAILURE');
 assert.equal(digest(active),f.config.expectedCurrentManifestHash);
 assert.deepEqual(d.calls,['preflight','stopWeb','stopApi','configure','startApi','startWeb','health','stopWeb','stopApi','configure','startApi','startWeb','health']);
 const journal=JSON.parse(fs.readFileSync(path.join(f.config.stateDirectory,'history',f.config.requestId+'.json')));
 assert.equal(journal.steps.find(row=>row.name==='health').status,'FAILED');assert.equal(journal.recoverySteps.every(row=>row.status==='VERIFIED'),true);
 assert.ok(!JSON.stringify(journal).includes('PRIVATE_DRIVER_CANARY'));
});
test('reports failed rollback without pretending the candidate was accepted',async()=>{
 const f=fixture(),prior=fixture();fs.mkdirSync(f.config.stateDirectory);const active=path.join(f.config.stateDirectory,'active-release.json');
 fs.copyFileSync(prior.config.targetManifest,active);Object.assign(f.config,{operation:'rollback',expectedCurrentManifestHash:digest(active)});
 const result=await runTransition(root,f.config,driver(f,name=>name==='health'));
 assert.equal(result.status,'FAILED');assert.equal(result.recoveryStatus,'FAILED');assert.equal(result.requiresOperatorReconciliation,true);
});
test('refuses missing attestations, stale current state, concurrent locks and interrupted journal replay before service calls',async()=>{
 const f=fixture(),d=driver(f);await assert.rejects(runTransition(root,{...f.config,acknowledgements:{}},d),/OPERATOR_ATTESTATIONS_REQUIRED/);
 assert.equal(fs.existsSync(f.config.stateDirectory),false);
 fs.mkdirSync(f.config.stateDirectory);const lock=path.join(f.config.stateDirectory,'.release-transition.lock');fs.writeFileSync(lock,'owned interrupted fixture');
 await assert.rejects(runTransition(root,f.config,d),/TRANSITION_LOCKED/);assert.equal(d.calls.length,0);fs.unlinkSync(lock);
 const changing=driver(f);changing.preflight=async()=>{fs.copyFileSync(f.config.targetManifest,path.join(f.config.stateDirectory,'active-release.json'));};
 const result=await runTransition(root,f.config,changing);assert.equal(result.status,'FAILED');assert.deepEqual(changing.calls,[]);
 const journalPath=path.join(f.config.stateDirectory,'history',f.config.requestId+'.json'),journal=JSON.parse(fs.readFileSync(journalPath));
 delete journal.result; journal.status='RUNNING';fs.writeFileSync(journalPath,JSON.stringify(journal));
 await assert.rejects(runTransition(root,f.config,d),/INCOMPLETE_TRANSITION_REQUIRES_RECONCILIATION/);assert.equal(d.calls.length,0);
});
test('Windows driver uses literal argument arrays and rejects nonzero or malformed readback without exposing native output',async()=>{
 const f=fixture(),plan=planTransition(root,f.config),calls=[];fs.mkdirSync(path.join(plan.stateDirectory,'history'),{recursive:true});
 const d=createWindowsDriver({invoke:async(executable,args)=>{
  calls.push({executable,args});assert.equal(executable,pwsh);
  assert.ok(args.includes('-ExpectedPlanHash'));assert.equal(JSON.parse(fs.readFileSync(args[args.indexOf('-PlanFile')+1])).requestId,plan.requestId);
  return {code:0,stdout:'{"status":"VERIFIED"}'};
 }});
 await d.preflight(plan);await d.step('health',plan);assert.equal(calls.length,2);
 for(const result of [{code:1,stdout:'PRIVATE_NATIVE_CANARY'},{code:0,stdout:'PRIVATE_NATIVE_CANARY'},{code:0,stdout:'{"status":"FAILED"}'}]){
  const bad=createWindowsDriver({invoke:async()=>result});await assert.rejects(bad.preflight(plan),error=>error.code==='WINDOWS_STEP_FAILED'&&!error.message.includes('PRIVATE_'));
 }
});
test('native read-only preflight validates private production configuration and refuses CV storage inside immutable release artifacts',()=>{
 const f=fixture();
 const values=['NODE_ENV=production','PORT=3071','AI_PROVIDER=ollama','AI_LOCAL_ONLY=true','AI_MOCK_ENABLED=false','BIND_HOST=127.0.0.1',
  'LANGSMITH_TRACING=false','LANGCHAIN_TRACING_V2=false','DB_NAME=VInternProduction','DB_ENCRYPT=true','DB_TRUST_SERVER_CERTIFICATE=false',
  'OLLAMA_BASE_URL=http://127.0.0.1:11434','OLLAMA_MODEL=fixture:local','OLLAMA_GLOBAL_CONCURRENCY=1','OLLAMA_MODEL_CONCURRENCY=1',
  'OLLAMA_FEATURE_CONCURRENCY=1','OLLAMA_QUEUE_LIMIT=25','OLLAMA_ADMISSION_TIMEOUT_MS=15000',
  'CV_STORAGE_DIR='+path.join(f.directory,'persistent-cv'),'PRIVATE_CANARY=PRIVATE_PREFLIGHT_CANARY'].join('\n');
 fs.writeFileSync(f.runtime.services.api.environmentFile,values);fs.writeFileSync(f.runtime.services.web.environmentFile,'NODE_ENV=production\nHOSTNAME=127.0.0.1\nPORT=3072');
 Object.assign(f.config,{apiHealthUrl:'http://127.0.0.1:3071/api/v1/health',webHealthUrl:'http://127.0.0.1:3072/login'});
 const refresh=()=>{
  for(const name of ['api','web'])f.runtime.services[name].environmentSha256=digest(f.runtime.services[name].environmentFile);
  fs.writeFileSync(f.config.targetManifest,JSON.stringify(f.runtime));f.config.expectedTargetManifestHash=digest(f.config.targetManifest);
 };refresh();
 const plan=planTransition(root,f.config),file=f.put('native-plan.json',JSON.stringify(plan));
 const args=['-NoProfile','-File',path.resolve(__dirname,'../deploy/windows/Invoke-VInternReleaseStep.ps1'),'-PlanFile',file,'-ExpectedPlanHash',digest(file),'-Step','preflight','-ReadOnly'];
 const output=execFileSync(pwsh,args,{windowsHide:true,encoding:'utf8',stdio:['ignore','pipe','pipe']});
 assert.equal(JSON.parse(output).status,'VERIFIED');assert.ok(!output.includes('PRIVATE_PREFLIGHT_CANARY'));
 assert.equal(fs.existsSync(f.config.stateDirectory),false);assert.equal(fs.readFileSync(f.runtime.services.api.environmentFile,'utf8'),values);
 const mutationArgs=[...args];mutationArgs[mutationArgs.indexOf('-Step')+1]='configure';
 assert.throws(()=>execFileSync(pwsh,mutationArgs,{windowsHide:true,encoding:'utf8',stdio:['ignore','pipe','pipe']}),error=>JSON.parse(error.stdout).errorCode==='READ_ONLY_REQUIRES_PREFLIGHT');
 assert.equal(fs.existsSync(f.config.stateDirectory),false);
 fs.writeFileSync(f.runtime.services.api.environmentFile,values.replace(path.join(f.directory,'persistent-cv'),path.join(f.runtime.services.api.workingDirectory,'.runtime','cv')));
 refresh();fs.writeFileSync(file,JSON.stringify(planTransition(root,f.config)));args[args.indexOf('-ExpectedPlanHash')+1]=digest(file);
 assert.throws(()=>execFileSync(pwsh,args,{windowsHide:true,encoding:'utf8',stdio:['ignore','pipe','pipe']}),error=>JSON.parse(error.stdout).errorCode==='CV_STORAGE_MUST_SURVIVE_RELEASE_REPLACEMENT');
 fs.writeFileSync(f.runtime.services.api.environmentFile,values);
 const artifact=f.runtime.artifacts.find(row=>path.basename(row.path)==='release-package.json'),metadata=JSON.parse(fs.readFileSync(artifact.path));
 metadata.runtime.nodeModulesAbi='invalid-fixture-abi';fs.writeFileSync(artifact.path,JSON.stringify(metadata));artifact.sha256=digest(artifact.path);f.runtime.packageManifestHash=artifact.sha256;
 refresh();fs.writeFileSync(file,JSON.stringify(planTransition(root,f.config)));args[args.indexOf('-ExpectedPlanHash')+1]=digest(file);
 assert.throws(()=>execFileSync(pwsh,args,{windowsHide:true,encoding:'utf8',stdio:['ignore','pipe','pipe']}),error=>JSON.parse(error.stdout).errorCode==='NATIVE_RUNTIME_MISMATCH');
});
