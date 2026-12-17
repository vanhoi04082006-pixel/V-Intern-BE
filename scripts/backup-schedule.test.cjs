require('./project-storage.cjs')();
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),test=require('node:test'),assert=require('node:assert/strict');
const {planBackupSchedule,createBackupSchedule}=require('./backup-schedule.cjs');
const root=path.resolve(__dirname,'../..');
function hash(file){const digest=crypto.createHash('sha256'),fd=fs.openSync(file,'r'),buffer=Buffer.alloc(65536);try{let count;while((count=fs.readSync(fd,buffer,0,buffer.length,null))>0)digest.update(buffer.subarray(0,count));return digest.digest('hex');}finally{fs.closeSync(fd);}}
function fixture(){
 const directory=fs.mkdtempSync(path.join(root,'.runtime/backup-schedule-fixture-'));
 const put=(name,content='synthetic fixture; never executed')=>{const file=path.join(directory,name);fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,content);return {path:file,sha256:hash(file)};};
 const jobConfig={uploads:path.join(directory,'uploads'),configuration:path.join(directory,'configuration'),keyFile:path.join(directory,'key.bin'),secrets:[],outputDirectory:path.join(directory,'bundles'),receiptDirectory:path.join(directory,'receipts'),maxBytes:1048576};
 const files={node:put('tools/node.exe'),powerShell:put('tools/pwsh.exe'),runner:put('deploy/Invoke-VInternScheduledBackup.ps1'),authority:put('deploy/BackupScheduleAuthority.psm1'),storage:put('deploy/Use-ReleaseStorage.ps1'),job:put('scripts/backup-job.cjs'),bundle:put('scripts/backup-bundle.cjs'),projectStorage:put('scripts/project-storage.cjs'),configuration:put('private/backup.json',JSON.stringify(jobConfig))};
 return {directory,files,jobConfig,config:{scheduleId:'daily-artifacts',files,startBoundary:'2026-12-06T02:00:00+07:00',intervalMinutes:1440,executionMinutes:30,output:path.join(directory,'schedule')}};
}
test('creates a pinned project-local schedule manifest with overlap and replay-safe task policy',()=>{
 const f=fixture(),plan=planBackupSchedule(root,f.config);assert.equal(plan.manifest.scope,'Artifact backup only; SQL/off-host/full DR acceptance separate');
 assert.equal(plan.manifest.policy.multipleInstances,'IgnoreNew');assert.equal(plan.manifest.policy.restartCount,0);assert.equal(plan.manifest.policy.principal,'S-1-5-19');
 const result=createBackupSchedule(root,f.config);assert.equal(result.status,'VERIFIED');assert.equal(result.taskInstalled,false);assert.equal(hash(result.manifest),result.manifestSha256);
 const manifest=JSON.parse(fs.readFileSync(result.manifest));assert.equal(manifest.taskName,plan.manifest.taskName);assert.equal(manifest.files.job.sha256,f.files.job.sha256);
 assert.throws(()=>createBackupSchedule(root,f.config),/Fresh/);
});
test('rejects missing pins, changed artifacts, unrelated command files and source overlap',()=>{
 const f=fixture();assert.throws(()=>planBackupSchedule(root,{...f.config,files:{...f.files,node:{path:f.files.node.path,sha256:'0'.repeat(64)}}}));
 fs.appendFileSync(f.files.job.path,'changed');assert.throws(()=>planBackupSchedule(root,f.config),/integrity/);
 const g=fixture();assert.throws(()=>planBackupSchedule(root,{...g.config,output:g.directory}));
 assert.throws(()=>planBackupSchedule(root,{...g.config,files:{...g.files,runner:g.files.storage}}));
});
test('requires explicit timezone and bounded trigger/timeout settings',()=>{
 const f=fixture();for(const changed of [{startBoundary:'2026-12-06T02:00:00'},{startBoundary:'2026-02-30T02:00:00+07:00'},{startBoundary:'2026-12-06T02:00:00+15:00'},{startBoundary:'invalid'},{intervalMinutes:0},{intervalMinutes:1},{executionMinutes:NaN},{executionMinutes:1441},{scheduleId:'../escape'}])assert.throws(()=>planBackupSchedule(root,{...f.config,...changed}));
});
test('scheduled configuration cannot reuse a fixed job ID or silently copy a stale SQL artifact',()=>{
 for(const extra of [{jobId:crypto.randomUUID()},{sqlBackup:null},{sqlBackup:'old.bak'}]){const f=fixture();fs.writeFileSync(f.files.configuration.path,JSON.stringify({...f.jobConfig,...extra}));f.files.configuration.sha256=hash(f.files.configuration.path);assert.throws(()=>planBackupSchedule(root,f.config));}
});
test('rejects paths outside project storage and reparse executable/config paths',()=>{
 const f=fixture();assert.throws(()=>planBackupSchedule(root,{...f.config,output:path.parse(root).root}));
 const link=path.join(f.directory,'linked');fs.symlinkSync(path.join(f.directory,'private'),link,'junction');
 assert.throws(()=>planBackupSchedule(root,{...f.config,files:{...f.files,configuration:{...f.files.configuration,path:path.join(link,'backup.json')}}}));
});
test('native Windows preflight and injected create/readback preserve ownership and unknown outcomes',()=>{
 assert.equal(process.platform,'win32','This native suite requires Windows; no silent skip');
 assert.ok(process.env.VINTERN_TEST_PWSH,'Explicit existing shared PowerShell executable required');
 const f=fixture(),deploy=path.resolve(__dirname,'../deploy/windows');
 for(const [key,name] of [['runner','Invoke-VInternScheduledBackup.ps1'],['authority','BackupScheduleAuthority.psm1'],['storage','Use-ReleaseStorage.ps1']]){
  fs.copyFileSync(path.join(deploy,name),f.files[key].path);f.files[key].sha256=hash(f.files[key].path);
 }
 const installer=path.join(f.directory,'deploy/Install-VInternBackupSchedule.ps1');fs.copyFileSync(path.join(deploy,'Install-VInternBackupSchedule.ps1'),installer);
 const result=createBackupSchedule(root,f.config);
 const output=require('node:child_process').execFileSync(process.env.VINTERN_TEST_PWSH,['-NoLogo','-NoProfile','-NonInteractive','-File',path.resolve(__dirname,'../test/fixtures/backup-schedule-native.ps1'),'-Manifest',result.manifest,'-ManifestHash',result.manifestSha256,'-StorageRoot',root,'-Authority',f.files.authority.path,'-Installer',installer],{encoding:'utf8',windowsHide:true,timeout:20000,maxBuffer:16384,env:process.env});
 const receipt=JSON.parse(output.trim());assert.equal(receipt.status,'VERIFIED');assert.equal(receipt.passed,19);assert.equal(receipt.realTaskRegistrations,0);assert.equal(receipt.realTaskExecutions,0);
});
test('native scheduled runner creates fresh correlated real bundles then refuses an interrupted prior run',()=>{
 assert.equal(process.platform,'win32');assert.ok(process.env.VINTERN_TEST_PWSH);assert.ok(process.env.VINTERN_TEST_NODE);
 const f=fixture(),deploy=path.resolve(__dirname,'../deploy/windows');
 for(const [key,name] of [['runner','Invoke-VInternScheduledBackup.ps1'],['authority','BackupScheduleAuthority.psm1'],['storage','Use-ReleaseStorage.ps1']]){fs.copyFileSync(path.join(deploy,name),f.files[key].path);f.files[key].sha256=hash(f.files[key].path);}
 for(const [key,name] of [['job','backup-job.cjs'],['bundle','backup-bundle.cjs'],['projectStorage','project-storage.cjs']]){fs.copyFileSync(path.join(__dirname,name),f.files[key].path);f.files[key].sha256=hash(f.files[key].path);}
 f.files.node={path:process.env.VINTERN_TEST_NODE,sha256:hash(process.env.VINTERN_TEST_NODE)};f.files.powerShell={path:process.env.VINTERN_TEST_PWSH,sha256:hash(process.env.VINTERN_TEST_PWSH)};
 fs.mkdirSync(f.jobConfig.uploads);fs.mkdirSync(f.jobConfig.configuration);fs.writeFileSync(path.join(f.jobConfig.uploads,'synthetic-cv'),'synthetic CV');fs.writeFileSync(path.join(f.jobConfig.configuration,'release.json'),'{}');fs.writeFileSync(f.jobConfig.keyFile,crypto.randomBytes(32));
 const schedule=createBackupSchedule(root,f.config),args=['-NoLogo','-NoProfile','-NonInteractive','-File',path.resolve(__dirname,'../test/fixtures/backup-schedule-runner.ps1'),'-Manifest',schedule.manifest,'-ManifestHash',schedule.manifestSha256,'-StorageRoot',root,'-Runner',f.files.runner.path,'-ReceiptDirectory',f.jobConfig.receiptDirectory,'-FixtureKey',f.jobConfig.keyFile];
 const execute=()=>require('node:child_process').execFileSync(process.env.VINTERN_TEST_PWSH,args,{encoding:'utf8',windowsHide:true,timeout:20000,maxBuffer:16384,env:process.env});
 const runnerResult=JSON.parse(execute().trim());assert.equal(runnerResult.completedRuns,2);assert.equal(runnerResult.knownFailureRecorded,true);assert.equal(runnerResult.interruptedReplayBlocked,true);assert.equal(runnerResult.nativeTaskRegistrations,0);
 const entries=fs.readdirSync(f.jobConfig.receiptDirectory),jobs=entries.filter(name=>/^[a-f0-9-]{36}\.json$/.test(name));assert.equal(jobs.length,3);let verified=0,failed=0;
 const verify=require('./backup-bundle.cjs').verify;
 for(const name of jobs){const job=JSON.parse(fs.readFileSync(path.join(f.jobConfig.receiptDirectory,name)));assert.equal(job.jobId,name.slice(0,-5));if(job.status==='VERIFIED'){verified++;assert.equal(verify({root,bundle:job.bundle,expectedManifestHash:job.manifestHash}).sqlIncluded,false);}else{failed++;assert.equal(job.status,'FAILED');assert.equal(job.errorCode,'BACKUP_FAILED');}const intent=JSON.parse(fs.readFileSync(path.join(f.jobConfig.receiptDirectory,job.jobId+'.schedule-intent.json')));assert.equal(intent.requestId,job.jobId);}
 assert.equal(verified,2);assert.equal(failed,1);
 const active=path.join(f.jobConfig.receiptDirectory,'scheduled-active.json');assert.equal(JSON.parse(fs.readFileSync(active)).status,'PROCESSING');
});
