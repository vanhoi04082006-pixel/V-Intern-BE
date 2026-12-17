require('./project-storage.cjs')();const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {runWindowsSqlRestore}=require('./backup-sql-process.cjs'),root=path.resolve(__dirname,'../..'),hash=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'),pin=file=>({path:file,sha256:hash(file)});
const params='param([string]$ServerInstance,[string]$Database,[string]$BackupDirectory,[string]$StorageRoot,[long]$MinimumRemainingBytes,[long]$MaximumSourceBytes,[int]$SqlCommandTimeoutSeconds,[switch]$TrustServerCertificate,[string]$ExistingBackup,[string]$RestoreTestDatabase,[switch]$FullCheck,[string]$ExpectedBackupSha256,[string]$ExpectedSourceDatabase,[switch]$ReadOnlyRestore)\n';
function fixture(body){assert.ok(process.env.VINTERN_TEST_PWSH,'Existing shared Windows PowerShell required');const base=fs.mkdtempSync(path.join(root,'.runtime/sql-restore-process-')),directory=path.join(base,'output'),script=path.join(base,'Backup-VInternSql.ps1'),budget=path.join(base,'SqlBackupBudget.psm1'),storage=path.join(base,'Use-ReleaseStorage.ps1'),backupFile=path.join(base,'synthetic.bak');fs.mkdirSync(directory);fs.writeFileSync(script,params+(body??"@{status='VERIFIED';sourceDatabase=$Database;restoreDatabase=$RestoreTestDatabase;backup=$ExistingBackup;sha256=$ExpectedBackupSha256;backupBytes=(Get-Item -LiteralPath $ExistingBackup).Length;verifyOnly='VERIFIED';sourceHashVerification='VERIFIED';restoreCheckDb='VERIFIED';checkDbMode=$(if($FullCheck){'FULL'}else{'PHYSICAL_ONLY'});restoreReadOnly=$(if($ReadOnlyRestore){'VERIFIED'}else{'NOT VERIFIED'});root=$StorageRoot}|ConvertTo-Json -Compress"));fs.writeFileSync(budget,'# protocol fixture, never a SQL connection');fs.writeFileSync(storage,'# protocol fixture, never a service/task installation');fs.writeFileSync(backupFile,'SYNTHETIC_PROTOCOL_BACKUP');return {base,root,directory,logFile:path.join(directory,'process.log'),backupFile,expectedBackupSha256:hash(backupFile),sql:{serverInstance:'.\\SYNTHETIC',database:'VIntern_RestoreTest_1796500000000_1',minimumRemainingBytes:1073741824,maximumSourceBytes:1048576,trustServerCertificate:false,powerShell:pin(process.env.VINTERN_TEST_PWSH),script:pin(script),budget:pin(budget),storage:pin(storage)}};}
test('runs only the bounded full-restore argv contract from an owned pinned runtime snapshot',async()=>{
 const f=fixture(),result=await runWindowsSqlRestore(f);assert.equal(result.status,'VERIFIED');assert.equal(result.restoreDatabase,f.sql.database);assert.equal(result.sha256,f.expectedBackupSha256);assert.equal(result.checkDbMode,'FULL');assert.equal(result.sourceHashVerification,'VERIFIED');assert.equal(result.restoreReadOnly,'VERIFIED');assert.equal(result.root,root);
});
test('rejects primary, unpinned or changed-source inputs before native dispatch',async()=>{
 for(const patch of [f=>({...f,sql:{...f.sql,database:'VIntern_M2_BROWSER'}}),f=>({...f,expectedBackupSha256:'a'.repeat(64)}),f=>({...f,sql:{...f.sql,storage:undefined}})]){const f=fixture();await assert.rejects(runWindowsSqlRestore(patch(f)),error=>error.ownedChildClosed===true);assert.equal(fs.existsSync(f.logFile),false);}
});
test('release-source replacement after pin validation cannot replace the staged executable script',async()=>{
 const f=fixture(),open=fs.openSync,close=fs.closeSync;let descriptor,changed=false;fs.openSync=function(file,...args){const fd=open.call(this,file,...args);if(String(file)===f.sql.script.path)descriptor=fd;return fd;};fs.closeSync=function(fd){const result=close.call(this,fd);if(fd===descriptor&&!changed){changed=true;fs.writeFileSync(f.sql.script.path,"Write-Output '{}' ");}return result;};
 try{const result=await runWindowsSqlRestore(f);assert.equal(changed,true);assert.equal(result.checkDbMode,'FULL');assert.equal(result.restoreDatabase,f.sql.database);}finally{fs.openSync=open;fs.closeSync=close;}
});
test('non-full or inconsistent native restore metadata cannot satisfy acceptance',async()=>{
 const f=fixture("@{status='VERIFIED';restoreDatabase=$RestoreTestDatabase;sha256=$ExpectedBackupSha256;verifyOnly='VERIFIED';sourceHashVerification='VERIFIED';restoreCheckDb='VERIFIED';checkDbMode='PHYSICAL_ONLY'}|ConvertTo-Json -Compress");await assert.rejects(runWindowsSqlRestore(f),error=>error.code==='SQL_RESTORE_RESULT_REJECTED'&&error.ownedChildClosed===true);
});
test('a full checked target without native readonly acknowledgement cannot qualify',async()=>{
 for(const acknowledgement of ['',"restoreReadOnly='NOT VERIFIED';"]){
  const f=fixture("@{status='VERIFIED';sourceDatabase=$Database;restoreDatabase=$RestoreTestDatabase;backup=$ExistingBackup;sha256=$ExpectedBackupSha256;backupBytes=(Get-Item -LiteralPath $ExistingBackup).Length;verifyOnly='VERIFIED';sourceHashVerification='VERIFIED';restoreCheckDb='VERIFIED';checkDbMode='FULL';"+acknowledgement+"}|ConvertTo-Json -Compress");
  await assert.rejects(runWindowsSqlRestore(f),error=>error.code==='SQL_RESTORE_RESULT_REJECTED'&&error.ownedChildClosed===true);
 }
});
test('native readonly mode rejects incomplete check or legacy naming before SQL dispatch',()=>{
 const f=fixture(),script=path.resolve(__dirname,'../deploy/windows/Backup-VInternSql.ps1');
 const cases=[{name:'VIntern_RestoreTest_1796500000000_1',full:false,code:'SQL_RESTORE_READONLY_REQUIRES_ISOLATED_FULL_CHECK'},{name:'VIntern_RestoreTest_1796500000000',full:true,code:'SQL_RESTORE_READONLY_ISOLATED_NAME_REQUIRED'}];
 for(const item of cases){
  const args=['-NoLogo','-NoProfile','-NonInteractive','-File',script,'-ServerInstance','.\\SYNTHETIC','-Database','VIntern_Synthetic_Source','-BackupDirectory',f.directory,'-StorageRoot',root,'-RestoreTestDatabase',item.name,'-ReadOnlyRestore',...(item.full?['-FullCheck']:[])];
  assert.throws(()=>require('node:child_process').execFileSync(process.env.VINTERN_TEST_PWSH,args,{encoding:'utf8',windowsHide:true,timeout:10000,stdio:['ignore','pipe','pipe']}),error=>String(error.stderr).includes(item.code));
 }
 assert.equal(fs.existsSync(f.logFile),false);
});
test('existing Windows PowerShell handles Unicode restore-source paths without a new runtime install',async()=>{
 const f=fixture(),builtin=path.join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe'),backupFile=path.join(f.base,'bản-sao.bak');fs.renameSync(f.backupFile,backupFile);const result=await runWindowsSqlRestore({...f,backupFile,sql:{...f.sql,powerShell:pin(builtin)}});assert.equal(result.backup,backupFile);assert.equal(result.checkDbMode,'FULL');
});
test('cancellation before dispatch remains known and creates no native log',async()=>{
 const f=fixture(),controller=new AbortController();controller.abort();await assert.rejects(runWindowsSqlRestore({...f,signal:controller.signal}),error=>error.code==='SQL_RESTORE_CANCELLED_BEFORE_SPAWN'&&error.ownedChildClosed===true);assert.equal(fs.existsSync(f.logFile),false);
});
test('source database authority is validated before dispatch and passed to the native gate',async()=>{
 for(const expectedSourceDatabase of ['', ' ', 'master', 'TEMPDB', 'x'.repeat(129), 'name\n', 42, {}]){
  const f=fixture();await assert.rejects(runWindowsSqlRestore({...f,expectedSourceDatabase}),error=>error.code==='SQL_RESTORE_START_FAILED'&&error.ownedChildClosed===true);
  assert.equal(fs.existsSync(f.logFile),false);
 }
 const f=fixture("@{status='VERIFIED';sourceDatabase=$ExpectedSourceDatabase;restoreReadOnly=$(if($ReadOnlyRestore){'VERIFIED'}else{'NOT VERIFIED'});restoreDatabase=$RestoreTestDatabase;backup=$ExistingBackup;sha256=$ExpectedBackupSha256;backupBytes=(Get-Item -LiteralPath $ExistingBackup).Length;verifyOnly='VERIFIED';sourceHashVerification='VERIFIED';restoreCheckDb='VERIFIED';checkDbMode='FULL'}|ConvertTo-Json -Compress");
 assert.equal((await runWindowsSqlRestore({...f,expectedSourceDatabase:'VIntern_Synthetic_Source'})).sourceDatabase,'VIntern_Synthetic_Source');
});
test('cancellation closes the owned restore process tree and never claims a dispatched result',async()=>{
 const f=fixture("$child=Start-Process -FilePath (Get-Process -Id $PID).Path -ArgumentList @('-NoProfile','-NonInteractive','-Command','Start-Sleep -Seconds 60') -WindowStyle Hidden -PassThru;[IO.File]::WriteAllText((Join-Path $BackupDirectory 'child.txt'),[string]$child.Id);Start-Sleep -Seconds 60"),controller=new AbortController(),running=runWindowsSqlRestore({...f,signal:controller.signal});
 const failed=assert.rejects(running,error=>error.code==='SQL_RESTORE_OUTCOME_UNKNOWN'&&error.ownedChildClosed===true);let childFile;
 try{for(let i=0;i<100&&!childFile;i++){for(const name of fs.readdirSync(f.directory).filter(name=>name.startsWith('.sr-'))){const candidate=path.join(f.directory,name,'io/child.txt');if(fs.existsSync(candidate))childFile=candidate;}if(!childFile)await new Promise(resolve=>setTimeout(resolve,30));}assert.ok(childFile,'owned nested restore child started');const pid=Number(fs.readFileSync(childFile,'utf8'));controller.abort();await failed;assert.throws(()=>process.kill(pid,0));}finally{controller.abort();await failed;}
});
test('concurrent restores sharing an output parent receive distinct private native directories',async()=>{
 const f=fixture(),second={...f,logFile:path.join(f.directory,'second.log'),sql:{...f.sql,database:'VIntern_RestoreTest_1796500000000_2'}};
 const [one,two]=await Promise.all([runWindowsSqlRestore(f),runWindowsSqlRestore(second)]);
 assert.notEqual(one.nativeOutputDirectory,two.nativeOutputDirectory);
 for(const value of [one,two]){assert.equal(path.relative(f.directory,value.nativeOutputDirectory).startsWith('.sr-'),true);assert.equal(path.basename(value.nativeOutputDirectory),'io');assert.equal(fs.statSync(value.nativeOutputDirectory).isDirectory(),true);}
 assert.equal(one.restoreDatabase,f.sql.database);assert.equal(two.restoreDatabase,second.sql.database);
});
test('post-spawn process-log failures preserve unknown outcome, PID and owned process closure',async()=>{
 for(const phase of ['initial','stdout','close']){
  const f=fixture(phase==='stdout'?"Write-Output 'FIXTURE_OUTPUT';Start-Sleep -Seconds 60":undefined);
  const open=fs.openSync,write=fs.writeSync,close=fs.closeSync;let descriptor,writes=0,injected=false;
  fs.openSync=function(file,...args){const fd=open.call(this,file,...args);if(path.resolve(file)===f.logFile)descriptor=fd;return fd;};
  fs.writeSync=function(fd,...args){if(fd===descriptor){writes++;if(!injected&&(phase==='initial'&&writes===1||phase==='stdout'&&writes===2)){injected=true;throw Object.assign(Error('synthetic log failure'),{code:'ENOSPC'});}}return write.call(this,fd,...args);};
  fs.closeSync=function(fd){const value=close.call(this,fd);if(fd===descriptor&&phase==='close'&&!injected){injected=true;throw Object.assign(Error('synthetic close failure'),{code:'EIO'});}return value;};
  try{await assert.rejects(runWindowsSqlRestore(f),error=>{assert.equal(error.code,'SQL_RESTORE_OUTCOME_UNKNOWN');assert.equal(error.ownedChildClosed,true);assert.ok(Number.isSafeInteger(error.ownedPid));assert.throws(()=>process.kill(error.ownedPid,0));return true;});assert.equal(injected,true);}finally{fs.openSync=open;fs.writeSync=write;fs.closeSync=close;}
 }
});
test('native file path limits fail before dispatch while keeping short paths portable',async()=>{
 const f=fixture(),directory=path.join(f.directory,'long-directory-'.repeat(9)),logFile=path.join(directory,'native.log');
 await assert.rejects(runWindowsSqlRestore({...f,directory,logFile}),error=>error.code==='SQL_RESTORE_START_FAILED'&&error.ownedPid===null&&error.ownedChildClosed===true);
 assert.equal(fs.existsSync(logFile),false);
 const result=await runWindowsSqlRestore(f);assert.equal(result.status,'VERIFIED');assert.equal(path.basename(result.nativeOutputDirectory),'io');assert.ok(path.join(result.nativeOutputDirectory,f.sql.database,'data-15.mdf').length<=240);
});
