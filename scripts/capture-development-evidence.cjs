/* Local metadata/hashes only. Never reads environment values, calls a model or mutates SQL. */
require('./project-storage.cjs')();
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),os=require('node:os'),{execFileSync}=require('node:child_process');
const root=fs.realpathSync(path.resolve(__dirname,'../..')),evidence=path.join(root,'.runtime','cv-monitor-20261204');
const hash=file=>{const sha=crypto.createHash('sha256'),fd=fs.openSync(file,'r'),buffer=Buffer.alloc(65536);try{for(;;){const n=fs.readSync(fd,buffer,0,buffer.length,null);if(!n)break;sha.update(buffer.subarray(0,n));}return sha.digest('hex');}finally{fs.closeSync(fd);}};
const json=file=>JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''));
function git(repo,...args){return execFileSync('git',['-C',repo,...args],{encoding:'utf8',windowsHide:true,maxBuffer:4194304}).trim();}
function regressionScopeStatus(qualification,selection={}){
 if(!qualification||typeof qualification!=='object'||!selection||typeof selection!=='object'||Array.isArray(selection))return 'NOT VERIFIED';
 const pending=[selection.pendingSourceQualification===undefined?[]:selection.pendingSourceQualification,selection.pendingToolQualification===undefined?[]:selection.pendingToolQualification,qualification.sql?.currentSourceAffectedSuitesPending===undefined?[]:qualification.sql.currentSourceAffectedSuitesPending];
 return qualification.sql?.status==='VERIFIED'&&qualification.browser?.status==='VERIFIED'&&(qualification.tooling===undefined||qualification.tooling?.status==='VERIFIED')&&pending.every(items=>Array.isArray(items)&&items.length===0)?'VERIFIED':'NOT VERIFIED';
}
function nativeToolStatus(record,projectRoot=root){
 try{
  const required=['scripts/backup-restore-job.cjs','scripts/backup-restore-process.cjs','scripts/backup-restore-job.test.cjs','scripts/backup-sql-process.cjs','scripts/backup-sql-restore-process.test.cjs','scripts/backup-bundle.cjs','scripts/backup-restored-files.test.cjs','scripts/bounded-test-process.cjs','scripts/capture-development-evidence.cjs','scripts/project-storage.cjs','scripts/release-package.cjs','scripts/development-evidence-policy.test.cjs','scripts/requirements-traceability.cjs','scripts/requirements-traceability.test.cjs','deploy/windows/Backup-VInternSql.ps1','deploy/windows/Use-ReleaseStorage.ps1'];
  if(!Number.isSafeInteger(record?.guard?.observedMinimumAvailableRamBytes)||!Number.isSafeInteger(record?.guard?.observedMinimumAvailableDiskBytes))return 'NOT VERIFIED';
  if(record?.status!=='VERIFIED'||record.testsExecuted!==true||record.sourceUnchanged!==true||!Number.isSafeInteger(record.passed)||record.passed<179||record.passed!==record.expectedTests||record.failed!==0||record.guard?.exitCode!==0||record.guard.safeStop||record.guard.observedMinimumAvailableRamBytes<805306368||record.guard.observedMinimumAvailableDiskBytes<1073741824||!record.source||required.some(name=>!Object.hasOwn(record.source,name)))return 'NOT VERIFIED';
  const entries=Object.entries(record.source);if(entries.length>128||entries.some(([name,sha256])=>! /^(scripts\/[-a-zA-Z0-9.]+\.cjs|deploy\/windows\/[-a-zA-Z0-9.]+\.(ps1|psm1))$/.test(name)||! /^[a-f0-9]{64}$/.test(sha256)||hash(path.join(projectRoot,'V-INTERN-BE',name))!==sha256))return 'NOT VERIFIED';
  const file=require('./project-storage.cjs').resolveProjectPath(projectRoot,record.log);if(fs.statSync(file).size>16777216||hash(file)!==record.logSha256)return 'NOT VERIFIED';const text=fs.readFileSync(file,'utf8');
  return new RegExp('^# pass '+record.passed+'$','m').test(text)&&/^# fail 0$/m.test(text)&&/^# skipped 0$/m.test(text)&&/^# cancelled 0$/m.test(text)&&/^# todo 0$/m.test(text)?'VERIFIED':'NOT VERIFIED';
 }catch{return 'NOT VERIFIED';}
}
function snapshot(){
 const rows=require('./requirements-traceability.cjs').parseRequirementsMatrix(fs.readFileSync(path.join(root,'V-INTERN-BE/docs/development-qualification/REQUIREMENTS_TRACEABILITY_MATRIX.md'),'utf8'));
 const selection=json(path.join(evidence,'selected-qualification-runs.json'));
 const selectedFile=name=>{if(typeof name!=='string'||!/^[-a-zA-Z0-9._]+\.(json|log)$/.test(name))throw Error('Select project evidence basenames only');return path.join(evidence,name);};
 const stamp=Date.now(),directory=path.join(evidence,'snapshot-'+stamp);fs.mkdirSync(directory);
 const sources=[];
 for(const name of ['V-INTERN-BE','V-INTERN FE']){
  const repo=path.join(root,name),files=git(repo,'ls-files','--cached','--others','--exclude-standard').split(/\r?\n/).filter(file=>/^(src\/|test\/|scripts\/|deploy\/|package(?:-lock)?\.json$|.*config\.[cm]?[jt]s$|tsconfig.*\.json$)/.test(file));
  const records=files.filter(file=>fs.existsSync(path.join(repo,file))&&fs.statSync(path.join(repo,file)).isFile()).map(file=>({path:name+'/'+file,sha256:hash(path.join(repo,file))}));
  const diff=git(repo,'diff','--no-ext-diff','--binary');fs.writeFileSync(path.join(directory,name.replaceAll(' ','-')+'.patch'),diff);
  sources.push({repository:name,branch:git(repo,'branch','--show-current'),head:git(repo,'rev-parse','HEAD'),status:git(repo,'status','--short'),files:records});
 }
 fs.writeFileSync(path.join(directory,'source-hashes.json'),JSON.stringify(sources,null,2));
 const protectedConfig=json(path.join(evidence,'protected-config-hashes.json')).map(before=>{const actual=hash(path.join(root,before.path));return {path:before.path.replaceAll('\\','/'),sha256:actual,unchanged:actual.toLowerCase()===before.sha256.toLowerCase()};});
 const reportNames=selection.sqlReports;
 const suites=[],sqlReports=reportNames.map(name=>{const file=selectedFile(name);if(!fs.existsSync(file))return {path:name,status:'NOT VERIFIED'};const report=json(file);suites.push(...(report.suites??[]));return {path:name,status:report.status??'NOT VERIFIED',sha256:hash(file),completedAt:report.completedAt??null};});
 const registry=fs.readdirSync(path.join(root,'V-INTERN-BE/test')).filter(file=>/\.(e2e|sql)-spec\.ts$/.test(file)),byFile=new Map(suites.map(s=>[s.file,s])),missing=registry.filter(file=>!byFile.has(file)),failed=[...byFile.values()].filter(s=>!s.success);
 const be=json(selectedFile(selection.backendUnit)),browserDir=selection.browserDirectory,browser=browserDir&&/^browser-\d+$/.test(browserDir)&&fs.existsSync(path.join(evidence,browserDir,'result.json'))?json(path.join(evidence,browserDir,'result.json')):null;
 const commands=json(selectedFile(selection.commandsReceipt));
 const command=id=>{const receipt=commands.find(c=>c.id===id);if(!receipt||receipt.exitCode!==0||receipt.sha256!==hash(selectedFile(receipt.file)))throw Error('Unverified or changed command receipt: '+id);return {status:'VERIFIED',exitCode:receipt.exitCode,evidence:receipt.file,sha256:receipt.sha256,provenance:receipt.provenance};};
 let frontendTests;
 if(selection.frontendUnitResult){
  const selected=selection.frontendUnitResult,file=selectedFile(selected.path);
  if(!/^[a-f0-9]{64}$/.test(selected.sha256??'')||fs.statSync(file).size>16777216||hash(file)!==selected.sha256)throw Error('Changed or oversized Frontend result');
  const {validateVitestReport,vitestRegistry}=require('./vitest-evidence.cjs');
  let expected;
  if(selected.registrySource){
   const historical=selected.registrySource;
   if(!selection.pendingSourceQualification?.includes('frontendUnit')||!/^snapshot-\d+\/source-hashes\.json$/.test(historical.path??'')||
    !/^[a-f0-9]{64}$/.test(historical.sha256??''))throw Error('Invalid historical Frontend registry selection');
   const registrySource=path.join(evidence,historical.path);
   if(fs.statSync(registrySource).size>2097152||hash(registrySource)!==historical.sha256)throw Error('Changed or oversized historical Frontend registry');
   const prior=json(registrySource).find(repo=>repo.repository==='V-INTERN FE');
   expected=prior?.files?.filter(row=>/^V-INTERN FE\/src\/.+\.test\.tsx?$/.test(row.path)).map(row=>path.join(root,row.path));
  }else expected=vitestRegistry(path.join(root,'V-INTERN FE'));
  const measured=validateVitestReport(json(file),expected);
  frontendTests=['',String(measured.passed)];
 }else{
  frontendTests=fs.readFileSync(selectedFile(commands.find(c=>c.id==='frontendUnit').file),'utf8').replace(/\x1b\[[0-9;]*m/g,'').match(/Tests\s+(\d+)\s+passed/);if(!frontendTests)throw Error('Frontend test count is not verified');
 }
 const artifacts=fs.readdirSync(evidence).filter(file=>/\.(json|jsonl|log|csv|md|xml|sql)$/.test(file)&&fs.statSync(path.join(evidence,file)).isFile()).map(file=>({path:'.runtime/cv-monitor-20261204/'+file,bytes:fs.statSync(path.join(evidence,file)).size,sha256:hash(path.join(evidence,file))}));
 function collectArtifacts(folder,depth=0){
  if(depth>3||fs.lstatSync(folder).isSymbolicLink())throw Error('Evidence directory boundary rejected');
  for(const file of fs.readdirSync(folder)){
   const full=path.join(folder,file),info=fs.lstatSync(full);if(info.isSymbolicLink())throw Error('Evidence reparse path rejected');
   if(info.isDirectory()){if(depth<3)collectArtifacts(full,depth+1);continue;}
   if(!info.isFile()||!/[.](json|jsonl|log|csv|md|xml|sql|png|webm)$/.test(file))continue;
   if(artifacts.length>=10000)throw Error('Evidence manifest exceeds bounded file count');
   artifacts.push({path:path.relative(root,full).replaceAll('\\','/'),bytes:info.size,sha256:hash(full)});
  }
 }
 if(browser)collectArtifacts(path.join(evidence,browserDir));
 const domainEvidence=path.join(root,'.runtime','domain-operations-20261204');if(fs.existsSync(domainEvidence))collectArtifacts(domainEvidence);
 const archiveEvidence=path.join(root,'.runtime','owned-sql-archives');if(fs.existsSync(archiveEvidence))collectArtifacts(archiveEvidence);
 const corpusPath=path.join(root,'V-INTERN-BE/docs/ai-quality/corpus-v3'),corpus=json(path.join(corpusPath,'manifest.json'));
 const buildIdFile=path.join(root,'V-INTERN FE/.next-qualification/BUILD_ID');
 const currentBuildId=fs.existsSync(buildIdFile)?fs.readFileSync(buildIdFile,'utf8').trim():null;
 const context={schemaVersion:1,capturedAt:new Date().toISOString(),scope:'Continuation development snapshot, not whole-program completion or production acceptance',priorContext:'V-INTERN-BE/docs/production-readiness/AI_RUNTIME_CONTEXT.json',sourceSnapshot:path.relative(root,path.join(directory,'source-hashes.json')).replaceAll('\\','/'),sourceSnapshotTiming:'Captured after the selected runs; source hashes are not claimed to have been measured at each earlier test start',repositories:sources.map(({files,...repository})=>({...repository,sourceFiles:files.length})),protectedConfiguration:protectedConfig,primaryMutationPerformed:false,ai:{scope:'Only this qualification; existing shared services are not instrumented by this count',realInferenceCalls:0,modelDownloads:0,runtimeInstallations:0,cloudModelCalls:0,langsmithRemoteExports:0,humanReviewed:0,independentVerified:0,approved:0,semanticAcceptance:'NOT VERIFIED'},qualification:{backendUnit:{status:be.success?'VERIFIED':'FAILED',passed:be.numPassedTests,failed:be.numFailedTests,suites:be.numTotalTestSuites,evidence:selection.backendUnit},frontendUnit:{...command('frontendUnit'),passed:Number(frontendTests[1]),scope:'Actual full run; see pinned log'},backendBuild:command('backendBuild'),backendLint:{...command('backendLint'),errors:0,warnings:0},frontendTypecheck:command('frontendTypecheck'),frontendBuild:command('frontendBuild'),frontendLint:{...command('frontendLint'),errors:0,warnings:0},sql:{status:missing.length?'NOT VERIFIED':failed.length?'FAILED':'VERIFIED',registrySuites:registry.length,completedSuites:byFile.size,passed:[...byFile.values()].reduce((n,s)=>n+s.passed,0),failed:[...byFile.values()].reduce((n,s)=>n+s.failed,0),missing,failedSuites:failed.map(s=>s.file),reports:sqlReports},browser:{status:browser?.status??'NOT VERIFIED',buildId:browser?.buildId??null,currentBuildId,evidenceDirectory:browserDir,scope:'CV Admin flow/Candidate verification; Instructor/Student entry and permission smoke only'},corpus:{version:corpus.version,counts:corpus.counts,samplesSha256:corpus.samplesSha256,manifestSha256:hash(path.join(corpusPath,'manifest.json')),deterministicEvidence:'quality-corpus-deterministic-v3.json',semanticAcceptance:'NOT VERIFIED'}},runtime:{node:process.version,platform:process.platform,osRelease:os.release(),logicalCpus:os.cpus().length,totalRamBytes:os.totalmem(),availableRamSnapshotBytes:os.freemem(),availableDiskSnapshotBytes:fs.statfsSync(root).bavail*fs.statfsSync(root).bsize,peaks:'Unknown; snapshots are not continuous measurements'},gates:{developmentImplementation:'PARTIAL IMPLEMENTATION',functionalQualification:'NOT VERIFIED',testedRegressionScopes:missing.length||failed.length?'NOT VERIFIED':'VERIFIED',deterministicCorpus:'VERIFIED',realAiQuality:'NOT VERIFIED',independentReview:'BLOCKED BY MANUAL STEP',realGpuModelCapacity:'BLOCKED BY HARDWARE',productionAcceptance:'NOT VERIFIED',remainingNonHardwareGaps:'See REQUIREMENTS_TRACEABILITY_MATRIX.md, LOAD_QUALIFICATION_LIMITS.md and risk register; partial implementation is not ready for production validation'},artifacts};
 if(browser&&context.qualification.browser.buildId!==context.qualification.browser.currentBuildId)context.qualification.browser.status='NOT VERIFIED';
 if(!currentBuildId){context.qualification.browser.status='NOT VERIFIED';context.qualification.browser.reason='Current qualification BUILD_ID absent; no previous build substituted';}
 context.qualification.sql.scope='All registered suites, selected current run plus explicit focused reruns; individual fixture success is not capacity or semantic quality acceptance';
 context.qualification.sql.finalWholeProgramQualification='NOT VERIFIED';
 context.qualification.sql.sourceCoverage='Earlier whole-registry baseline plus explicitly selected affected-scope reruns; timestamps and source snapshot must be reviewed. This does not certify one final all-suite run after every subsequent implementation.';
 const workerResultFile=browser?path.join(evidence,browserDir,'worker-result.json'):null;
 context.qualification.workerBrowser=workerResultFile&&fs.existsSync(workerResultFile)?{...json(workerResultFile),evidence:browserDir+'/worker-result.json'}:{status:'NOT VERIFIED'};
 if(context.qualification.workerBrowser.buildId!==context.qualification.browser.currentBuildId)context.qualification.workerBrowser.status='NOT VERIFIED';
 const resolutionFile=browser?path.join(evidence,browserDir,'resolution-result.json'):null;
 context.qualification.repositoryKnowledgeBrowser=resolutionFile&&fs.existsSync(resolutionFile)?{...json(resolutionFile),evidence:browserDir+'/resolution-result.json'}:{status:'NOT VERIFIED'};
 if(context.qualification.repositoryKnowledgeBrowser.buildId!==context.qualification.browser.currentBuildId)context.qualification.repositoryKnowledgeBrowser.status='NOT VERIFIED';
 const planningBrowserFile=browser?path.join(evidence,browserDir,'planning-result.json'):null;
 context.qualification.planningBrowser=planningBrowserFile&&fs.existsSync(planningBrowserFile)?{...json(planningBrowserFile),evidence:browserDir+'/planning-result.json'}:{status:'NOT VERIFIED'};
 if(context.qualification.planningBrowser.buildId!==context.qualification.browser.currentBuildId)context.qualification.planningBrowser.status='NOT VERIFIED';
 if(selection.windowsDeploymentReceipt){
  const receipt=json(selectedFile(selection.windowsDeploymentReceipt));
  if(!/^\.runtime\/domain-operations-20261204\/[-a-zA-Z0-9._]+\.log$/.test(receipt.file??''))throw Error('Invalid deployment evidence path');
  const log=path.join(root,receipt.file),output=fs.readFileSync(log,'utf8');
  const passed=output.match(/^# pass (\d+)$/m),failedCount=output.match(/^# fail (\d+)$/m),tests=output.match(/^# tests (\d+)$/m);
  if(receipt.exitCode!==0||receipt.sha256!==hash(log)||!passed||!failedCount||!tests||Number(passed[1])!==Number(tests[1])||Number(failedCount[1])!==0)throw Error('Deployment qualification receipt is not verified');
  context.qualification.windowsDeployment={status:'MOCK VERIFIED',passed:Number(passed[1]),failed:0,evidence:selection.windowsDeploymentReceipt,
   scope:receipt.scope,servicesInstalled:receipt.servicesInstalled,servicesStarted:receipt.servicesStarted,servicesStopped:receipt.servicesStopped,
   realServiceLifecycleVerified:false,productionAcceptance:'NOT VERIFIED'};
 }
 if(selection.browserSafeStopReceipt){
  const stopped=json(selectedFile(selection.browserSafeStopReceipt));
  context.qualification.currentBuildBrowserAttempt={...stopped,evidence:selection.browserSafeStopReceipt};
  if(stopped.status==='SAFE_STOP')context.qualification.browser.status='NOT VERIFIED';
 }
 if(selection.backendStrictTypecheckReceipt){
  const file=selectedFile(selection.backendStrictTypecheckReceipt),receipt=json(file);
  context.qualification.backendStrictTypecheck={...receipt,evidence:selection.backendStrictTypecheckReceipt,sha256:hash(file)};
  if(receipt.status!=='VERIFIED'||receipt.guard?.exitCode!==0||receipt.guard?.safeStop)context.qualification.backendStrictTypecheck.status='NOT VERIFIED';
 }
 if(selection.targetedReports){
  if(!Array.isArray(selection.targetedReports)||selection.targetedReports.length>16)throw Error('Bounded targeted evidence selection required');
  context.qualification.targetedReports=selection.targetedReports.map(name=>{const file=selectedFile(name),record=json(file);return {path:name,sha256:hash(file),status:record.status??'NOT VERIFIED',scope:'Incremental evidence only; never substitutes for complete current-source gates'};});
 }
 if(selection.pendingSourceQualification!==undefined){
  const allowed=['backendUnit','backendBuild','backendLint','backendStrictTypecheck','frontendUnit','frontendTypecheck','frontendBuild','frontendLint','browser'];
  if(!Array.isArray(selection.pendingSourceQualification)||selection.pendingSourceQualification.some(key=>!allowed.includes(key)))throw Error('Invalid pending qualification gates');
  for(const key of selection.pendingSourceQualification){
   const prior=context.qualification[key]??{status:'NOT VERIFIED'};context.qualification[key]={...prior,lastCompletedRunStatus:prior.status,status:'NOT VERIFIED',
    currentSourceNote:'Source changed after this selected completed run; its count/result is historical until the affected full gate is rerun.'};
  }
  if(selection.frontendUnitResult?.registrySource)context.qualification.frontendUnit.historicalRegistry=selection.frontendUnitResult.registrySource;
 }
 if(selection.affectedSqlSuitesPending!==undefined&&(!Array.isArray(selection.affectedSqlSuitesPending)||selection.affectedSqlSuitesPending.length>registry.length||selection.affectedSqlSuitesPending.some(file=>!registry.includes(file))))throw Error('Invalid affected SQL suite selection');
 context.qualification.sql.currentSourceAffectedSuitesPending=selection.affectedSqlSuitesPending===undefined?[]:selection.affectedSqlSuitesPending;
 if(context.qualification.sql.currentSourceAffectedSuitesPending.length)context.qualification.sql.status='NOT VERIFIED';
 if(selection.pendingSourceQualification?.length||context.qualification.sql.currentSourceAffectedSuitesPending.length)context.gates.testedRegressionScopes='NOT VERIFIED';
 if(selection.pendingToolQualification!==undefined){
  if(!Array.isArray(selection.pendingToolQualification)||selection.pendingToolQualification.length>16||selection.pendingToolQualification.some(key=>!['backupRestore','deploymentStorage','evidencePolicy'].includes(key)))throw Error('Invalid pending tooling qualification gates');
  context.qualification.tooling={status:'NOT VERIFIED',pendingSourceChanges:selection.pendingToolQualification,scope:'Separate native tooling gates; historical completed runs do not qualify changed source'};
  if(selection.toolQualificationReceipt){const file=selectedFile(selection.toolQualificationReceipt);context.qualification.tooling.latestAttempt={...json(file),evidence:selection.toolQualificationReceipt,sha256:hash(file)};}
  if(selection.pendingToolQualification.length===0&&context.qualification.tooling.latestAttempt)context.qualification.tooling.status=nativeToolStatus(context.qualification.tooling.latestAttempt);
 }
 context.qualification.corpus.deterministicEvidence=selection.corpusDeterministic??'quality-corpus-deterministic-v3.json';
 const corpusEvidence=json(selectedFile(context.qualification.corpus.deterministicEvidence));
 if(corpusEvidence.status!=='VERIFIED'||corpusEvidence.modelCalls!==0||corpusEvidence.humanReviewed!==0)throw Error('Deterministic corpus evidence must not imply model or human acceptance');
 context.qualification.corpus.deterministicEvidenceSha256=hash(selectedFile(context.qualification.corpus.deterministicEvidence));
 context.documentation=['REQUIREMENTS_TRACEABILITY_MATRIX.md','RISK_REGISTER.md','RELEASE_CHECKLIST.md','CV_PROCESSING_MONITOR.md','BACKUP_AND_SECURITY_GATES.md','LOAD_QUALIFICATION_LIMITS.md','HTTP_ACTIVITY_METRICS.md','NETWORK_METRICS.md','OPERATIONAL_ALERTS.md','SQL_BACKUP_STORAGE_GUARD.md','SQL_BACKUP_ORCHESTRATION.md','ENCRYPTED_OFFHOST_BACKUP.md','CV_RESTORE_CONSISTENCY.md','BACKUP_IO_BOUNDARIES.md'].map(file=>({path:'V-INTERN-BE/docs/development-qualification/'+file,sha256:hash(path.join(root,'V-INTERN-BE/docs/development-qualification',file))}));
 context.documentation.push({path:'V-INTERN-BE/docs/ai-quality/QUALITY_WORKFLOW.md',sha256:hash(path.join(root,'V-INTERN-BE/docs/ai-quality/QUALITY_WORKFLOW.md'))});
 context.documentation.push({path:'V-INTERN-BE/docs/development-qualification/DOMAIN_WORKER_OPERATIONS.md',sha256:hash(path.join(root,'V-INTERN-BE/docs/development-qualification/DOMAIN_WORKER_OPERATIONS.md'))});
 for(const file of ['PLANNING_JOB_LIFECYCLE.md','WINDOWS_RELEASE_PACKAGE.md','CODE_REVIEW_OPERATIONAL_HISTORY.md','OLLAMA_NETWORK_BOUNDARY.md','GPU_METRICS.md','BACKUP_MONITORING.md','WINDOWS_BACKUP_SCHEDULING.md','HTTP_ACTIVITY_METRICS.md'])context.documentation.push({path:'V-INTERN-BE/docs/development-qualification/'+file,sha256:hash(path.join(root,'V-INTERN-BE/docs/development-qualification',file))});
 context.documentation.push({path:'V-INTERN-BE/docs/development-qualification/RESTORE_READBACK_AND_SQL_AUTHORITY.md',sha256:hash(path.join(root,'V-INTERN-BE/docs/development-qualification/RESTORE_READBACK_AND_SQL_AUTHORITY.md'))});
 context.qualification.sql.selectedRunsComplete=sqlReports.every(report=>report.status==='VERIFIED');
 if(!context.qualification.sql.selectedRunsComplete&&context.qualification.sql.status==='VERIFIED')context.qualification.sql.status='NOT VERIFIED';
 if(selection.currentSqlCoverage){
  const chosen=selection.currentSqlCoverage,file=selectedFile(chosen.path),coverage=json(file);
  if(hash(file)!==chosen.sha256||coverage.status!=='VERIFIED'||coverage.registeredSuites!==registry.length||coverage.qualifiedSuites!==registry.length||coverage.passed!==context.qualification.sql.passed||coverage.failed!==0||coverage.skipped!==0||
   !Array.isArray(coverage.records)||coverage.records.length!==registry.length||new Set(coverage.records.map(row=>row.file)).size!==registry.length||coverage.records.some(row=>!registry.includes(row.file)||!Number.isSafeInteger(row.passed)||row.passed<1)||coverage.records.reduce((n,row)=>n+row.passed,0)!==coverage.passed)throw Error('Incomplete current SQL registry proof');
  for(const row of coverage.records)if(hash(selectedFile(row.report+'.'+row.file+'.json'))!==row.jestSha256)throw Error('Changed current SQL assertion evidence');
  if(!Array.isArray(coverage.sourceReports)||coverage.sourceReports.length<3||coverage.sourceReports.length>8)throw Error('Incomplete current SQL source receipts');
  for(const row of coverage.sourceReports){if(!/^\.runtime\/cv-monitor-20261204\/[-a-zA-Z0-9._]+\.json$/.test(row.path)||hash(path.join(root,row.path))!==row.sha256)throw Error('Changed source qualification receipt');}
  context.qualification.sql.currentRegisteredSuiteCoverage={status:'VERIFIED',suites:registry.length,passed:coverage.passed,failed:0,skipped:0,evidence:chosen.path,sha256:chosen.sha256,scope:coverage.scope};
  context.qualification.sql.singleUnbrokenDefaultRun=coverage.singleUnbrokenDefaultRun;
  context.qualification.sql.sourceCoverage=coverage.scope;
 }
 context.gates.testedRegressionScopes=regressionScopeStatus(context.qualification,selection);
 if(protectedConfig.some(file=>!file.unchanged))throw Error('Protected configuration changed; preserve snapshot and investigate');
 const content=JSON.stringify(context,null,2);fs.writeFileSync(path.join(directory,'qualification-context.json'),content);fs.writeFileSync(path.join(root,'V-INTERN-BE/docs/development-qualification/QUALIFICATION_CONTEXT.json'),content);
 fs.writeFileSync(path.join(root,'V-INTERN-BE/docs/development-qualification/REQUIREMENTS_TRACEABILITY_MATRIX.json'),JSON.stringify({updatedAt:context.capturedAt,exactEvidence:'QUALIFICATION_CONTEXT.json',requirements:rows},null,2));
 return {snapshotDirectory:path.relative(root,directory),sqlStatus:context.qualification.sql.status,sqlSuites:byFile.size,sqlMissing:missing,backendPassed:be.numPassedTests,protectedConfigurationUnchanged:true,requirements:rows.length};
}
module.exports={snapshot,regressionScopeStatus,nativeToolStatus};if(require.main===module)console.log(JSON.stringify(snapshot()));
