[CmdletBinding()]
param([Parameter(Mandatory)][string]$ServerInstance,[Parameter(Mandatory)][ValidatePattern('^[A-Za-z][A-Za-z0-9_]{1,100}$')][string]$Database,[Parameter(Mandatory)][string]$BackupDirectory,[string]$ExistingBackup,[ValidatePattern('^VIntern_RestoreTest_[0-9_]+$')][string]$RestoreTestDatabase,[switch]$FullCheck,[switch]$TrustServerCertificate,[string]$StorageRoot=$env:PROJECT_STORAGE_ROOT,[long]$MinimumRemainingBytes=1073741824,[long]$MaximumSourceBytes=1099511627776,[ValidateRange(1,1800)][int]$SqlCommandTimeoutSeconds=180,[ValidatePattern('^[a-f0-9]{64}$')][string]$ExpectedBackupSha256,[ValidateLength(1,128)][string]$ExpectedSourceDatabase,[switch]$ReadOnlyRestore)
$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false);$OutputEncoding=[Console]::OutputEncoding
$projectRoot=if($StorageRoot){if(-not [IO.Path]::IsPathRooted($StorageRoot)){throw 'StorageRoot must be absolute'};[IO.Path]::GetFullPath($StorageRoot)}else{[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..\..'))}
if($projectRoot -eq [IO.Path]::GetPathRoot($projectRoot)){throw 'Use a dedicated project directory, not a drive root'}
$projectRoot=$projectRoot.TrimEnd([char[]]'\/')
& (Join-Path $PSScriptRoot 'Use-ReleaseStorage.ps1') -ProjectRoot $projectRoot
if($ServerInstance -notmatch '^(\.|localhost)(\\[A-Za-z0-9_]+)?$'){throw 'Run this native script locally on the SQL Server host'}
if($PSBoundParameters.ContainsKey('ExpectedSourceDatabase') -and ([string]::IsNullOrWhiteSpace($ExpectedSourceDatabase) -or $ExpectedSourceDatabase -match '[\x00-\x1f\x7f]' -or $ExpectedSourceDatabase -in @('master','model','msdb','tempdb'))){throw 'SQL_RESTORE_EXPECTED_SOURCE_INVALID'}
if($ReadOnlyRestore -and (-not $RestoreTestDatabase -or -not $FullCheck)){throw 'SQL_RESTORE_READONLY_REQUIRES_ISOLATED_FULL_CHECK'}
if($ReadOnlyRestore -and $RestoreTestDatabase -notmatch '^VIntern_RestoreTest_[0-9]{10,17}_[0-9]{1,6}$'){throw 'SQL_RESTORE_READONLY_ISOLATED_NAME_REQUIRED'}
function Local([string]$p){$full=[IO.Path]::GetFullPath($p);if(-not $full.StartsWith($projectRoot+[IO.Path]::DirectorySeparatorChar,[StringComparison]::OrdinalIgnoreCase)){throw 'All artifacts must remain under project root'};$cursor=$full;while($cursor -ne $projectRoot){if(Test-Path -LiteralPath $cursor){if((Get-Item -LiteralPath $cursor -Force).Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Reparse backup paths forbidden'}};$cursor=[IO.Path]::GetDirectoryName($cursor)};if($full.Contains("'") -or $full.Contains("`n") -or $full.Contains('|')){throw 'Unsupported SQL file path'};return $full}
function BackupFileHash([IO.Stream]$stream){$algorithm=[Security.Cryptography.SHA256]::Create();try{$stream.Position=0;return [BitConverter]::ToString($algorithm.ComputeHash($stream)).Replace('-','').ToLowerInvariant()}finally{$stream.Position=0;$algorithm.Dispose()}}
function WriteNewSql([string]$file,[string]$text){$stream=[IO.File]::Open($file,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::Read);try{$body=[Text.UTF8Encoding]::new($false).GetBytes($text);$stream.Write($body,0,$body.Length);$stream.Flush($true)}finally{$stream.Dispose()}}
function BackupHeader([string]$file){
 $builder=[System.Data.SqlClient.SqlConnectionStringBuilder]::new();$builder['Data Source']='lpc:'+$ServerInstance;$builder['Initial Catalog']='master';$builder['Integrated Security']=$true;$builder['Encrypt']=$true;$builder['TrustServerCertificate']=$TrustServerCertificate.IsPresent;$builder['Pooling']=$false;$builder['Connect Timeout']=10
 $connection=[System.Data.SqlClient.SqlConnection]::new($builder.ConnectionString);$command=$null;$reader=$null
 try{
  $connection.Open();$command=$connection.CreateCommand();$command.CommandTimeout=$SqlCommandTimeoutSeconds;$command.CommandText='RESTORE HEADERONLY FROM DISK=@file;'
  [void]$command.Parameters.Add('@file',[System.Data.SqlDbType]::NVarChar,4000);$command.Parameters['@file'].Value=$file;$reader=$command.ExecuteReader()
  if(-not $reader.Read()){throw 'SQL_BACKUP_HEADER_MISSING'}
  $source=[string]$reader['DatabaseName'];$kind=[int]$reader['BackupType'];$checksums=[bool]$reader['HasBackupChecksums'];$damaged=[bool]$reader['IsDamaged'];$guid=[string]$reader['BackupSetGUID']
  if($reader.Read() -or $kind -ne 1 -or -not $checksums -or $damaged -or [string]::IsNullOrWhiteSpace($source) -or $source -in @('master','model','msdb','tempdb')){throw 'SQL_BACKUP_FULL_CHECKSUM_SINGLE_SET_REQUIRED'}
  return @{database=$source;backupSetGuid=$guid}
 }finally{if($null -ne $reader){$reader.Dispose()};if($null -ne $command){$command.Dispose()};$connection.Dispose()}
}
$folder=Local $BackupDirectory;New-Item -ItemType Directory -Path $folder -Force|Out-Null
$drive=Get-PSDrive -Name ([IO.Path]::GetPathRoot($folder).Substring(0,1));if($drive.Free -lt 536870912){throw 'SAFE_STOP_DISK_BUDGET'}
$stamp=[Guid]::NewGuid().ToString('N');$sqlcmd=(Get-Command sqlcmd -ErrorAction Stop).Source
$sqlArgs=@('-S',('lpc:'+$ServerInstance),'-E','-b','-l','10','-t',[string]$SqlCommandTimeoutSeconds,'-f','65001','-W','-h','-1','-s','|');if($TrustServerCertificate){$sqlArgs+= '-C'}
$scriptPath=Join-Path $folder ($stamp+'.sql');$logPath=Join-Path $folder ($stamp+'.log');$reportPath=Join-Path $folder ($stamp+'.json')
$backup=if($ExistingBackup){Local $ExistingBackup}else{Join-Path $folder ($Database+'-'+$stamp+'.bak')}
if(@($backup,$scriptPath,$logPath,$reportPath)|Where-Object {$_.Length -gt 240}){throw 'SQL_NATIVE_PATH_TOO_LONG_CONFIGURE_SHORTER_PROJECT_OUTPUT'}
if($ExistingBackup -and -not(Test-Path -LiteralPath $backup -PathType Leaf)){throw 'Backup missing'}
if(-not $ExistingBackup -and(Test-Path -LiteralPath $backup)){throw 'Backup collision; no overwrite'}
$report=[ordered]@{operationDatabase=$Database;sourceDatabase=$(if($ExistingBackup){$null}else{$Database});backup=$backup;restoreDatabase=$RestoreTestDatabase;startedAt=[DateTime]::UtcNow.ToString('o');scope='SQL COPY_ONLY/CHECKSUM and optional isolated restore; not off-host disaster recovery'}
$backupLease=$null
try{
 if($MinimumRemainingBytes -lt 1073741824 -or $MaximumSourceBytes -lt 1 -or $MaximumSourceBytes -gt 1099511627776){throw 'SQL_BACKUP_RESOURCE_CONFIGURATION'}
 if($ExistingBackup -and $RestoreTestDatabase -and -not $ExpectedBackupSha256){throw 'SQL_RESTORE_TRUSTED_BACKUP_HASH_REQUIRED'}
 $machine=@(& $sqlcmd @sqlArgs -Q "SET NOCOUNT ON; SELECT CONVERT(nvarchar(128),SERVERPROPERTY('ComputerNamePhysicalNetBIOS'));")
 if($LASTEXITCODE -ne 0 -or $machine.Count -ne 1 -or -not [string]::Equals($machine[0].Trim(),[Environment]::MachineName,[StringComparison]::OrdinalIgnoreCase)){throw 'SQL_LOCAL_PHYSICAL_HOST_REQUIRED'}
 if($ExistingBackup){$backupLease=[IO.File]::Open($backup,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read);if($backupLease.Length -gt $MaximumSourceBytes){throw 'SAFE_STOP_RESTORE_BACKUP_SIZE'};$inputHash=BackupFileHash $backupLease;if($ExpectedBackupSha256 -and $inputHash -ne $ExpectedBackupSha256){throw 'SQL_RESTORE_BACKUP_HASH_MISMATCH'};if($ExpectedBackupSha256){$report.sourceHashVerification='VERIFIED'}}
 if(-not $ExistingBackup){
  Import-Module (Join-Path $PSScriptRoot 'SqlBackupBudget.psm1') -Force
  $size=@(& $sqlcmd @sqlArgs -Q "SET NOCOUNT ON; SELECT COUNT(*) fileCount,COALESCE(SUM(CONVERT(bigint,size))*8192,0) allocatedBytes,COALESCE(SUM(CASE WHEN type IN(0,1) THEN 0 ELSE 1 END),0) unsupportedFiles FROM sys.master_files WHERE database_id=DB_ID(N'$Database');")
  if($LASTEXITCODE -ne 0 -or $size.Count -ne 1 -or $size[0].Trim() -notmatch '^(\d+)\|(\d+)\|(\d+)$'){throw 'SQL_BACKUP_SOURCE_METADATA_UNAVAILABLE'}
  $sourceFiles=[int]$Matches[1];$sourceBytes=[long]$Matches[2];$unsupportedFiles=[int]$Matches[3]
  if($sourceFiles -lt 2 -or $sourceFiles -gt 16 -or $unsupportedFiles -ne 0){throw 'SQL_BACKUP_SOURCE_LAYOUT_UNSUPPORTED'}
  $report.preflight=Get-VInternSqlBackupBudget -SourceBytes $sourceBytes -AvailableBytes (Get-PSDrive -Name $drive.Name).Free -MinimumRemainingBytes $MinimumRemainingBytes -MaximumSourceBytes $MaximumSourceBytes
 }
 $query="SET NOCOUNT ON;`n"
 if(-not $ExistingBackup){$query+="BACKUP DATABASE [$Database] TO DISK=N'$backup' WITH COPY_ONLY,CHECKSUM;`n"}
 $query+="RESTORE VERIFYONLY FROM DISK=N'$backup' WITH CHECKSUM;`n"
 WriteNewSql $scriptPath $query;& $sqlcmd @sqlArgs -i $scriptPath -o $logPath;if($LASTEXITCODE -ne 0){throw 'SQL backup verification failed; inspect private log'}
 if($null -eq $backupLease){$backupLease=[IO.File]::Open($backup,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)}
 $report.verifyOnly='VERIFIED';$report.backupBytes=$backupLease.Length;$report.sha256=BackupFileHash $backupLease
 $header=BackupHeader $backup;if(-not $ExistingBackup -and -not [string]::Equals($header.database,$Database,[StringComparison]::OrdinalIgnoreCase)){throw 'SQL_BACKUP_SOURCE_DATABASE_MISMATCH'}
 $report.sourceDatabase=$header.database;$report.backupSetGuid=$header.backupSetGuid
 if($ExpectedSourceDatabase -and -not [string]::Equals($header.database,$ExpectedSourceDatabase,[StringComparison]::Ordinal)){throw 'SQL_RESTORE_SOURCE_DATABASE_MISMATCH'}
 if($RestoreTestDatabase){
  $fileListPath=Join-Path $folder ($stamp+'-files.log');& $sqlcmd @sqlArgs -Q "SET NOCOUNT ON; RESTORE FILELISTONLY FROM DISK=N'$backup';" -o $fileListPath;if($LASTEXITCODE -ne 0){throw 'Cannot inspect backup file layout'}
  $files=@(Get-Content -LiteralPath $fileListPath | Where-Object { $_.Contains('|') } | ForEach-Object {$cols=$_.Split('|');if($cols.Count -lt 5 -or $cols[2].Trim() -notin @('D','L') -or $cols[0].Contains("'") -or $cols[4].Trim() -notmatch '^\d+$'){throw 'Unsupported backup file layout'};[pscustomobject]@{logical=$cols[0].Trim();type=$cols[2].Trim();bytes=[long]$cols[4].Trim()}})
  if($files.Count -lt 2 -or $files.Count -gt 16){throw 'Unexpected backup file count'}
  $restoreBytes=($files|Measure-Object -Property bytes -Sum).Sum;if($restoreBytes -gt $MaximumSourceBytes){throw 'SAFE_STOP_RESTORE_SOURCE_BUDGET'}
  $required=$restoreBytes+$MinimumRemainingBytes;if((Get-PSDrive -Name $drive.Name).Free -lt $required){throw 'SAFE_STOP_RESTORE_DISK_BUDGET'}
  $restoreFolder=Local (Join-Path $folder $RestoreTestDatabase);if(Test-Path -LiteralPath $restoreFolder){throw 'Restore folder exists; never replace'};New-Item -ItemType Directory -Path $restoreFolder|Out-Null
  if((Get-Item -LiteralPath $restoreFolder -Force).Attributes -band [IO.FileAttributes]::Compressed){throw 'RESTORE_DATA_FOLDER_MUST_NOT_BE_COMPRESSED'}
  $moves=@();for($i=0;$i -lt $files.Count;$i++){$extension=if($files[$i].type -eq 'L'){'ldf'}else{'mdf'};$target=Join-Path $restoreFolder ('data-'+$i+'.'+$extension);if($target.Length -gt 240){throw 'SQL_NATIVE_PATH_TOO_LONG_CONFIGURE_SHORTER_PROJECT_OUTPUT'};$moves+="MOVE N'$($files[$i].logical)' TO N'$target'"}
  $checkOptions=if($FullCheck){'NO_INFOMSGS,MAXDOP=1'}else{'PHYSICAL_ONLY,TABLOCK,NO_INFOMSGS,MAXDOP=1'}
  $query="SET NOCOUNT ON; IF DB_ID(N'$RestoreTestDatabase') IS NOT NULL THROW 51000,'Restore database exists; no replacement allowed',1; RESTORE DATABASE [$RestoreTestDatabase] FROM DISK=N'$backup' WITH CHECKSUM,$($moves -join ','),RECOVERY; DBCC CHECKDB ([$RestoreTestDatabase]) WITH $checkOptions; SELECT 'RESTORE_COUNTS',COUNT(*) FROM [$RestoreTestDatabase].dbo.migrations;"
  if($ReadOnlyRestore){$query+="; ALTER DATABASE [$RestoreTestDatabase] SET READ_ONLY WITH NO_WAIT; IF NOT EXISTS(SELECT 1 FROM sys.databases WHERE name=N'$RestoreTestDatabase' AND is_read_only=1) THROW 51000,'Isolated readonly restore acknowledgement missing',1;"}
  $restoreScriptPath=Join-Path $folder ($stamp+'-restore.sql');WriteNewSql $restoreScriptPath $query;& $sqlcmd @sqlArgs -i $restoreScriptPath -o ($logPath+'.restore');if($LASTEXITCODE -ne 0){throw 'Restore/DBCC qualification failed; source preserved'}
  $report.restoreCheckDb='VERIFIED';$report.checkDbMode=if($FullCheck){'FULL'}else{'PHYSICAL_ONLY_TABLOCK'}
  if($ReadOnlyRestore){$report.restoreReadOnly='VERIFIED'}
 }
 $report.status='VERIFIED'
}catch{$report.status='FAILED';$report.error=$_.Exception.Message;throw}
finally{if($null -ne $backupLease){$backupLease.Dispose()};$report.completedAt=[DateTime]::UtcNow.ToString('o');$report|ConvertTo-Json -Depth 5|Set-Content -LiteralPath $reportPath -Encoding utf8;Write-Output ($report|ConvertTo-Json -Compress)}
