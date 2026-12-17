const {execFileSync}=require('node:child_process');
const {digest}=require('./backup-sql-job.cjs');
/** Local OS identity + authoritative SQL server-wide activity only; no business table or mutation. */
function readSqlBackupReadiness({plan,pids}){
 if(process.platform!=='win32'||!Array.isArray(pids)||pids.length>2||pids.some(pid=>!Number.isSafeInteger(pid)||pid<1)||digest(plan.sql.powerShell.path)!==plan.sql.powerShell.sha256)throw Error('BACKUP_READINESS_UNAVAILABLE');
 const encoded=Buffer.from(JSON.stringify({server:plan.sql.serverInstance,trust:plan.sql.trustServerCertificate,pids})).toString('base64');
 const script=`$ErrorActionPreference='Stop'
$inputData=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encoded}'))|ConvertFrom-Json
$actor=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$running=0;foreach($entry in $inputData.pids){if(Get-Process -Id ([int]$entry) -ErrorAction SilentlyContinue){$running++}}
$arguments=@('-S',[string]$inputData.server,'-E','-b','-l','5','-t','5','-y','0','-w','65535','-d','master');if($inputData.trust){$arguments+='-C'}
$query="SET NOCOUNT ON; SELECT CASE WHEN IS_SRVROLEMEMBER('sysadmin')=1 OR HAS_PERMS_BY_NAME(NULL,NULL,'VIEW SERVER STATE')=1 OR HAS_PERMS_BY_NAME(NULL,NULL,'VIEW SERVER PERFORMANCE STATE')=1 THEN 1 ELSE 0 END canObserve,(SELECT COUNT(*) FROM sys.dm_exec_requests WHERE command LIKE 'BACKUP%' OR command LIKE 'RESTORE%') activeBackups FOR JSON PATH;"
$output=& (Get-Command sqlcmd -ErrorAction Stop).Source @arguments -Q $query
if($LASTEXITCODE -ne 0){throw 'SQL read-only activity probe failed'}
$raw=$output -join '';if($raw.IndexOf('[') -lt 0){throw 'SQL activity response missing'};$rows=@($raw.Substring($raw.IndexOf('['))|ConvertFrom-Json)
if($rows.Count -ne 1 -or $rows[0].canObserve -ne 1){throw 'Authoritative SQL server visibility required'}
@{actorSid=$actor;authoritative=$true;processesIdle=($running -eq 0);sqlIdle=($rows[0].activeBackups -eq 0)}|ConvertTo-Json -Compress`;
 try{const output=execFileSync(plan.sql.powerShell.path,['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],{encoding:'utf8',windowsHide:true,timeout:15000,maxBuffer:32768,stdio:['ignore','pipe','pipe']});return JSON.parse(output.trim());}catch{throw Error('BACKUP_READINESS_UNAVAILABLE');}
}
module.exports={readSqlBackupReadiness};
