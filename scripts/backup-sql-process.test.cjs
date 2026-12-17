require('./project-storage.cjs')();const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {runWindowsSqlBackup}=require('./backup-sql-process.cjs'),root=path.resolve(__dirname,'../..');
const hash=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'),pin=file=>({path:file,sha256:hash(file)});
const params='param([string]$ServerInstance,[string]$Database,[string]$BackupDirectory,[string]$StorageRoot,[long]$MinimumRemainingBytes,[long]$MaximumSourceBytes,[int]$SqlCommandTimeoutSeconds,[switch]$TrustServerCertificate)\n';
function fixture(body){assert.ok(process.env.VINTERN_TEST_PWSH,'Explicit existing shared PowerShell required');const directory=fs.mkdtempSync(path.join(root,'.runtime/sql-process-fixture-')),script=path.join(directory,'Backup-VInternSql.ps1'),budget=path.join(directory,'SqlBackupBudget.psm1');fs.writeFileSync(script,params+body);fs.writeFileSync(budget,'# synthetic module never imported by protocol fixture');return {root,directory,logFile:path.join(directory,'process.log'),sql:{serverInstance:'.\\SYNTHETIC',database:'VIntern_Synthetic',minimumRemainingBytes:1073741824,maximumSourceBytes:1048576,trustServerCertificate:false,powerShell:pin(process.env.VINTERN_TEST_PWSH),script:pin(script),budget:pin(budget)}};}
test('runs the pinned native argv contract and reads bounded metadata without a SQL connection',async()=>{
 const f=fixture("@{status='VERIFIED';sourceDatabase=$Database;server=$ServerInstance;minimum=$MinimumRemainingBytes;maximum=$MaximumSourceBytes;root=$StorageRoot;commandTimeout=$SqlCommandTimeoutSeconds}|ConvertTo-Json -Compress");
 const result=await runWindowsSqlBackup(f);assert.equal(result.status,'VERIFIED');assert.equal(result.sourceDatabase,'VIntern_Synthetic');assert.equal(result.server,'.\\SYNTHETIC');assert.equal(result.minimum,1073741824);assert.equal(result.root,root);assert.equal(result.commandTimeout,180);
});
test('refuses changed pins and cancellation before process creation',async()=>{
 const f=fixture('throw "not invoked"');fs.appendFileSync(f.sql.script.path,'# changed');await assert.rejects(runWindowsSqlBackup(f),error=>error.code==='SQL_BACKUP_START_FAILED');assert.equal(fs.existsSync(f.logFile),false);
 const other=fixture('throw "not invoked"'),controller=new AbortController();controller.abort();await assert.rejects(runWindowsSqlBackup({...other,signal:controller.signal}),error=>error.code==='SQL_BACKUP_CANCELLED_BEFORE_SPAWN');assert.equal(fs.existsSync(other.logFile),false);
});
test('malformed or nonzero native responses fail without automatic process replay',async()=>{
 for(const body of ['Write-Output "not-json"','Write-Output "failure";exit 7']){const f=fixture(body);await assert.rejects(runWindowsSqlBackup(f),error=>error.code==='SQL_BACKUP_FAILED'&&error.ownedChildClosed===true);}
});
test('cancellation closes the owned native process tree and reports an unknown dispatched outcome',async()=>{
 const f=fixture("$child=Start-Process -FilePath (Get-Process -Id $PID).Path -ArgumentList @('-NoProfile','-NonInteractive','-Command','Start-Sleep -Seconds 60') -WindowStyle Hidden -PassThru;[IO.File]::WriteAllText((Join-Path $BackupDirectory 'owned-child.txt'),[string]$child.Id);Start-Sleep -Seconds 60"),controller=new AbortController(),childFile=path.join(f.directory,'owned-child.txt');
 const execution=runWindowsSqlBackup({...f,signal:controller.signal});const began=Date.now();while(!fs.existsSync(childFile)&&Date.now()-began<10000)await new Promise(resolve=>setTimeout(resolve,25));assert.equal(fs.existsSync(childFile),true);const pid=Number(fs.readFileSync(childFile,'utf8'));controller.abort();await assert.rejects(execution,error=>error.code==='SQL_BACKUP_OUTCOME_UNKNOWN'&&error.ownedChildClosed===true);assert.throws(()=>process.kill(pid,0));
});
