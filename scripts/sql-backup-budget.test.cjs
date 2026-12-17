require('./project-storage.cjs')();
const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path'),{execFileSync}=require('node:child_process');
const modulePath=path.resolve(__dirname,'../deploy/windows/SqlBackupBudget.psm1').replaceAll("'","''");
function budget(args){const command=`$ErrorActionPreference='Stop';Import-Module '${modulePath}' -Force;try{Get-VInternSqlBackupBudget ${args}|ConvertTo-Json -Compress}catch{Write-Output $_.Exception.Message;exit 7}`;try{return {exit:0,text:execFileSync('pwsh.exe',['-NoProfile','-NonInteractive','-Command',command],{encoding:'utf8',windowsHide:true,timeout:10000}).trim()};}catch(error){return {exit:error.status,text:String(error.stdout??'').trim()};}}
test('allows only source allocation plus the explicit remaining-disk reserve',()=>{
 const result=budget('-SourceBytes 16777216 -AvailableBytes 1090519040');assert.equal(result.exit,0);assert.deepEqual(JSON.parse(result.text),{sourceAllocatedBytes:16777216,requiredAvailableBytes:1090519040,minimumRemainingBytes:1073741824,maximumSourceBytes:1099511627776});
});
test('stops one byte below reserve and when source exceeds its declared byte budget',()=>{
 assert.match(budget('-SourceBytes 16777216 -AvailableBytes 1090519039').text,/SAFE_STOP_SQL_BACKUP_DISK_BUDGET/);
 assert.match(budget('-SourceBytes 16777216 -AvailableBytes 2147483648 -MaximumSourceBytes 1000').text,/SAFE_STOP_SQL_BACKUP_SOURCE_BUDGET/);
});
test('rejects invalid counters or weakening the minimum512MiB reserve',()=>{
 for(const args of ['-SourceBytes 0 -AvailableBytes 2147483648','-SourceBytes -1 -AvailableBytes 2147483648','-SourceBytes 1 -AvailableBytes -1','-SourceBytes 1 -AvailableBytes 2147483648 -MinimumRemainingBytes 536870911','-SourceBytes 1 -AvailableBytes 2147483648 -MaximumSourceBytes 0'])assert.notEqual(budget(args).exit,0);
});
test('uses overflow-safe arithmetic at the maximum signed64-bit source size',()=>{
 const result=budget('-SourceBytes 9223372036854775807 -AvailableBytes 9223372036854775807 -MaximumSourceBytes 9223372036854775807');assert.equal(result.exit,7);assert.match(result.text,/SAFE_STOP_SQL_BACKUP_DISK_BUDGET/);
});
