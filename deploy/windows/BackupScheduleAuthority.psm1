Set-StrictMode -Version Latest
$ErrorActionPreference='Stop'

function Resolve-BackupSchedulePath {
 param([string]$Root,[string]$Value,[switch]$SharedExecutable)
 if(-not [IO.Path]::IsPathRooted($Value) -or $Value.IndexOf('"') -ge 0 -or $Value -match '[\x00-\x1f]'){throw 'Invalid absolute backup schedule path'}
 if($SharedExecutable -and $Value -notmatch '^[A-Za-z]:[\\/]'){throw 'Shared executables must use a local drive path'}
 $full=[IO.Path]::GetFullPath($Value)
 if(-not $SharedExecutable -and -not $full.StartsWith($Root+[IO.Path]::DirectorySeparatorChar,[StringComparison]::OrdinalIgnoreCase)){throw 'Backup schedule paths must remain in project storage'}
 $cursor=$full
 while($cursor){
  $item=Get-Item -LiteralPath $cursor -Force -ErrorAction SilentlyContinue
  if($item -and ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Reparse backup schedule paths forbidden'}
  $parent=[IO.Path]::GetDirectoryName($cursor);if($parent -eq $cursor){break};$cursor=$parent
 }
 return $full
}
function Test-BackupScheduleHash {
 param([string]$File,[string]$Expected)
 if($Expected -cnotmatch '^[a-f0-9]{64}$' -or -not(Test-Path -LiteralPath $File -PathType Leaf) -or (Get-FileHash -LiteralPath $File -Algorithm SHA256).Hash.ToLowerInvariant() -cne $Expected){throw 'Backup schedule artifact integrity mismatch'}
}
function Get-VInternBackupSchedulePlan {
 [CmdletBinding()]
 param([Parameter(Mandatory)][string]$Manifest,[Parameter(Mandatory)][string]$ExpectedManifestHash,[Parameter(Mandatory)][string]$StorageRoot)
 if(-not [IO.Path]::IsPathRooted($StorageRoot)){throw 'Absolute dedicated storage root required'}
 $root=[IO.Path]::GetFullPath($StorageRoot).TrimEnd([char[]]'\/')
 if($root -eq [IO.Path]::GetPathRoot($StorageRoot).TrimEnd([char[]]'\/')){throw 'Dedicated project directory required'}
 $file=Resolve-BackupSchedulePath $root $Manifest
 if((Get-Item -LiteralPath $file).Length -gt 65536){throw 'Schedule manifest size limit'}
 Test-BackupScheduleHash $file $ExpectedManifestHash
 $json=Get-Content -LiteralPath $file -Raw
 $m=$json|ConvertFrom-Json -AsHashtable
 $sqlMode=$m.schemaVersion -eq 2
 # ConvertFrom-Json may coerce an ISO string to DateTime on newer PowerShell.
 # Read the original offset-bearing text without changing supported PS versions.
 $document=[Text.Json.JsonDocument]::Parse($json)
 try{$m.startBoundary=$document.RootElement.GetProperty('startBoundary').GetString()}finally{$document.Dispose()}
 $keys=@('schemaVersion','projectRoot','scheduleId','taskName','taskPath','files','startBoundary','intervalMinutes','executionMinutes','policy','scope')
 if($sqlMode){$keys+='jobKind'}
 if((($m.Keys|Sort-Object) -join ',') -cne (($keys|Sort-Object) -join ',') -or $m.schemaVersion -notin @(1,2) -or ($sqlMode -and $m.jobKind -ne 'sql-artifacts') -or -not [string]::Equals($m.projectRoot,$root,[StringComparison]::OrdinalIgnoreCase) -or $m.scheduleId -cnotmatch '^[a-z][a-z0-9-]{2,40}$' -or $m.taskPath -ne '\'){throw 'Invalid schedule manifest contract'}
 $algorithm=[Security.Cryptography.SHA256]::Create()
 try{$rootHash=[BitConverter]::ToString($algorithm.ComputeHash([Text.Encoding]::UTF8.GetBytes($root.ToLowerInvariant()))).Replace('-','').ToLowerInvariant().Substring(0,16)}finally{$algorithm.Dispose()}
 $prefix=if($sqlMode){'VIntern-SqlArtifactBackup-'}else{'VIntern-ArtifactBackup-'}
 if($m.taskName -cne ($prefix+$rootHash+'-'+$m.scheduleId)){throw 'Task identity does not belong to this project'}
 if($m.intervalMinutes -isnot [long] -and $m.intervalMinutes -isnot [int] -or $m.intervalMinutes -lt 60 -or $m.intervalMinutes -gt 10080 -or $m.executionMinutes -isnot [long] -and $m.executionMinutes -isnot [int] -or $m.executionMinutes -lt 1 -or $m.executionMinutes -gt 120 -or $m.executionMinutes -ge $m.intervalMinutes){throw 'Invalid bounded schedule timing'}
 if($m.startBoundary -notmatch '^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(Z|[+-]\d\d:\d\d)$'){throw 'Explicit schedule timezone required'}
 $start=[DateTimeOffset]::ParseExact($m.startBoundary,'yyyy-MM-ddTHH:mm:ssK',[Globalization.CultureInfo]::InvariantCulture)
 $policy=$m.policy
 if((($policy.Keys|Sort-Object) -join ',') -cne 'logonType,multipleInstances,principal,restartCount,runLevel,startWhenAvailable' -or $policy.principal -ne 'S-1-5-19' -or $policy.logonType -ne 'ServiceAccount' -or $policy.runLevel -ne 'Limited' -or $policy.multipleInstances -ne 'IgnoreNew' -or $policy.restartCount -ne 0 -or $policy.startWhenAvailable -isnot [bool] -or -not $policy.startWhenAvailable){throw 'Backup task policy mismatch'}
 $names=@{node='node.exe';powerShell='pwsh.exe';runner='Invoke-VInternScheduledBackup.ps1';authority='BackupScheduleAuthority.psm1';storage='Use-ReleaseStorage.ps1';job='backup-job.cjs';bundle='backup-bundle.cjs';projectStorage='project-storage.cjs';configuration=$null}
 if($sqlMode){$names.job='backup-sql-job.cjs';$names.artifactJob='backup-job.cjs';$names.sqlProcess='backup-sql-process.cjs';$names.sqlBackup='Backup-VInternSql.ps1';$names.sqlBudget='SqlBackupBudget.psm1'}
 if((($m.files.Keys|Sort-Object) -join ',') -cne (($names.Keys|Sort-Object) -join ',')){throw 'Pinned runtime inventory required'}
 foreach($key in $names.Keys){
  $entry=$m.files[$key]
  if((($entry.Keys|Sort-Object) -join ',') -cne 'path,sha256'){throw 'Invalid pinned runtime artifact'}
  $artifact=Resolve-BackupSchedulePath $root $entry.path -SharedExecutable:($key -eq 'powerShell')
  if($names[$key] -and [IO.Path]::GetFileName($artifact) -ine $names[$key]){throw 'Unexpected schedule executable/script name'}
  Test-BackupScheduleHash $artifact $entry.sha256
 }
 if([IO.Path]::GetDirectoryName($m.files.storage.path) -ine [IO.Path]::GetDirectoryName($m.files.runner.path) -or [IO.Path]::GetDirectoryName($m.files.authority.path) -ine [IO.Path]::GetDirectoryName($m.files.runner.path) -or [IO.Path]::GetDirectoryName($m.files.bundle.path) -ine [IO.Path]::GetDirectoryName($m.files.job.path) -or [IO.Path]::GetDirectoryName($m.files.projectStorage.path) -ine [IO.Path]::GetDirectoryName($m.files.job.path)){throw 'Paired backup runtime required'}
 if((Get-Item -LiteralPath $m.files.configuration.path).Length -gt 65536){throw 'Bounded job configuration required'}
 $job=Get-Content -LiteralPath $m.files.configuration.path -Raw|ConvertFrom-Json -AsHashtable
 $jobKeys=@('root','uploads','configuration','keyFile','secrets','outputDirectory','receiptDirectory','maxBytes')
 if($sqlMode){$jobKeys+='sql'}
 if(@($job.Keys|Where-Object {$_ -notin $jobKeys}).Count -ne 0){throw 'Scheduled jobs require fresh generated job IDs and selected pinned runtime'}
 if($job.ContainsKey('root') -and -not [string]::Equals($job.root,$root,[StringComparison]::OrdinalIgnoreCase)){throw 'Backup job root mismatch'}
 foreach($key in @('uploads','configuration','keyFile','outputDirectory','receiptDirectory')){Resolve-BackupSchedulePath $root $job[$key]|Out-Null}
 if($job.secrets -isnot [array] -or $job.secrets.Count -gt 64){throw 'Invalid bounded secrets list'}
 foreach($secret in $job.secrets){Resolve-BackupSchedulePath $root $secret|Out-Null}
 if($job.ContainsKey('maxBytes') -and (($job.maxBytes -isnot [int] -and $job.maxBytes -isnot [long]) -or $job.maxBytes -lt 1 -or $job.maxBytes -gt 1099511627776)){throw 'Invalid backup byte budget'}
 if($sqlMode){
  if(-not $job.ContainsKey('sql') -or $job.sql -isnot [Collections.IDictionary]){throw 'SQL job configuration required'}
  $sql=$job.sql;$sqlKeys=@('serverInstance','database','directory','trustServerCertificate','minimumRemainingBytes','maximumSourceBytes','commandTimeoutSeconds','processTimeoutSeconds','powerShell','script','budget')
  if(@($sql.Keys|Where-Object {$_ -notin $sqlKeys}).Count -ne 0 -or $sql.serverInstance -notmatch '^(\.|localhost)(\\[A-Za-z0-9_]+)?$' -or $sql.database -notmatch '^[A-Za-z][A-Za-z0-9_]{1,100}$' -or $sql.database -in @('master','model','msdb','tempdb')){throw 'Invalid SQL backup source'}
  if($sql.ContainsKey('trustServerCertificate') -and $sql.trustServerCertificate -isnot [bool]){throw 'Explicit SQL TLS policy required'}
  $commandTimeout=if($sql.ContainsKey('commandTimeoutSeconds')){$sql.commandTimeoutSeconds}else{180};$processTimeout=if($sql.ContainsKey('processTimeoutSeconds')){$sql.processTimeoutSeconds}else{600}
  if(($commandTimeout -isnot [int] -and $commandTimeout -isnot [long]) -or $commandTimeout -lt 1 -or $commandTimeout -gt 1800 -or ($processTimeout -isnot [int] -and $processTimeout -isnot [long]) -or $processTimeout -lt (2*$commandTimeout+30) -or $processTimeout -gt 7200 -or ($processTimeout+60) -gt ($m.executionMinutes*60)){throw 'Invalid SQL process/schedule timeout budget'}
  foreach($setting in @(@('minimumRemainingBytes',536870912,[long]::MaxValue),@('maximumSourceBytes',1,1099511627776))){
   $key=$setting[0];if($sql.ContainsKey($key) -and (($sql[$key] -isnot [int] -and $sql[$key] -isnot [long]) -or $sql[$key] -lt $setting[1] -or $sql[$key] -gt $setting[2])){throw 'Invalid SQL backup byte budget'}
  }
  $sqlDirectory=Resolve-BackupSchedulePath $root $sql.directory
  foreach($pair in @(@('powerShell','powerShell'),@('script','sqlBackup'),@('budget','sqlBudget'))){$entry=$sql[$pair[0]];$pinned=$m.files[$pair[1]];if($entry -isnot [Collections.IDictionary] -or (($entry.Keys|Sort-Object) -join ',') -cne 'path,sha256' -or $entry.path -ine $pinned.path -or $entry.sha256 -cne $pinned.sha256){throw 'SQL driver must match schedule inventory'}}
  foreach($key in @('artifactJob','sqlProcess')){if([IO.Path]::GetDirectoryName($m.files[$key].path) -ine [IO.Path]::GetDirectoryName($m.files.job.path)){throw 'Paired SQL job runtime required'}}
  foreach($key in @('sqlBackup','sqlBudget')){if([IO.Path]::GetDirectoryName($m.files[$key].path) -ine [IO.Path]::GetDirectoryName($m.files.runner.path)){throw 'Paired SQL deployment runtime required'}}
  foreach($other in @($job.uploads,$job.configuration,$job.keyFile,$job.outputDirectory,$job.receiptDirectory)+$job.secrets){$target=[IO.Path]::GetFullPath($other).TrimEnd([char[]]'\/');$source=$sqlDirectory.TrimEnd([char[]]'\/');if($source -ieq $target -or $source.StartsWith($target+'\',[StringComparison]::OrdinalIgnoreCase) -or $target.StartsWith($source+'\',[StringComparison]::OrdinalIgnoreCase)){throw 'SQL backup path overlap'}}
  if($file.StartsWith($sqlDirectory.TrimEnd([char[]]'\/')+'\',[StringComparison]::OrdinalIgnoreCase)){throw 'Schedule manifest must remain outside SQL backup data'}
 }
 foreach($source in @($job.uploads,$job.configuration)){
  foreach($destination in @($job.outputDirectory,$job.receiptDirectory)){
   $sourcePath=[IO.Path]::GetFullPath($source).TrimEnd([char[]]'\/');$targetPath=[IO.Path]::GetFullPath($destination).TrimEnd([char[]]'\/')
   if($sourcePath -ieq $targetPath -or $sourcePath.StartsWith($targetPath+'\',[StringComparison]::OrdinalIgnoreCase) -or $targetPath.StartsWith($sourcePath+'\',[StringComparison]::OrdinalIgnoreCase)){throw 'Backup source and outputs overlap'}
  }
 }
 $bundlePath=[IO.Path]::GetFullPath($job.outputDirectory).TrimEnd([char[]]'\/');$receiptPath=[IO.Path]::GetFullPath($job.receiptDirectory).TrimEnd([char[]]'\/')
 if($bundlePath -ieq $receiptPath -or $bundlePath.StartsWith($receiptPath+'\',[StringComparison]::OrdinalIgnoreCase) -or $receiptPath.StartsWith($bundlePath+'\',[StringComparison]::OrdinalIgnoreCase)){throw 'Backup output and receipt directories overlap'}
 $arguments='-NoLogo -NoProfile -NonInteractive -File "'+$m.files.runner.path+'" -Manifest "'+$file+'" -ExpectedManifestHash '+$ExpectedManifestHash+' -StorageRoot "'+$root+'"'
 $expected=[ordered]@{description=('V-INTERN ArtifactBackup '+$rootHash+' manifest '+$ExpectedManifestHash);execute=$m.files.powerShell.path;arguments=$arguments;workingDirectory=$root;principal='S-1-5-19';logonType=5;runLevel=0;multipleInstances=2;restartCount=0;startWhenAvailable=$true;executionTicks=[TimeSpan]::FromMinutes($m.executionMinutes).Ticks;startUtcTicks=$start.UtcTicks;intervalTicks=[TimeSpan]::FromMinutes($m.intervalMinutes).Ticks;endBoundary='';repetitionDuration='';stopAtDurationEnd=$false;randomDelayTicks=0;enabled=$true;triggerEnabled=$true;disallowStartIfOnBatteries=$false;stopIfGoingOnBatteries=$false;runOnlyIfIdle=$false;runOnlyIfNetworkAvailable=$false}
 return @{Manifest=$m;ManifestFile=$file;ManifestHash=$ExpectedManifestHash;Root=$root;Directory=[IO.Path]::GetDirectoryName($file);Start=$start;Expected=$expected;Job=$job}
}
function Test-BackupTaskDefinition {
 param($Actual,$Expected)
 if($null -eq $Actual){return $false}
 foreach($key in $Expected.Keys){if(-not $Actual.Contains($key) -or [string]$Actual[$key] -cne [string]$Expected[$key]){return $false}}
 return $true
}
function Get-NativeBackupTaskDriver {
 return @{
  Read={param($Plan)
   $tasks=@(Get-ScheduledTask -TaskPath '\' -TaskName $Plan.Manifest.taskName -ErrorAction SilentlyContinue)
   if($tasks.Count -eq 0){return $null};if($tasks.Count -ne 1){throw 'Ambiguous task identity'};$task=$tasks[0]
   if(@($task.Actions).Count -ne 1 -or @($task.Triggers).Count -ne 1){return @{invalid=$true}}
   $action=$task.Actions[0];$trigger=$task.Triggers[0]
   if($trigger.CimClass.CimClassName -ne 'MSFT_TaskTimeTrigger'){return @{invalid=$true}}
   $user=$task.Principal.UserId;if($user -ieq 'NT AUTHORITY\LOCAL SERVICE'){$user='S-1-5-19'}
   return [ordered]@{description=$task.Description;execute=$action.Execute;arguments=$action.Arguments;workingDirectory=$action.WorkingDirectory;principal=$user;logonType=[int]$task.Principal.LogonType;runLevel=[int]$task.Principal.RunLevel;multipleInstances=[int]$task.Settings.MultipleInstances;restartCount=[int]$task.Settings.RestartCount;startWhenAvailable=[bool]$task.Settings.StartWhenAvailable;executionTicks=([Xml.XmlConvert]::ToTimeSpan($task.Settings.ExecutionTimeLimit)).Ticks;startUtcTicks=([DateTimeOffset]::Parse($trigger.StartBoundary)).UtcTicks;intervalTicks=([Xml.XmlConvert]::ToTimeSpan($trigger.Repetition.Interval)).Ticks;endBoundary=[string]$trigger.EndBoundary;repetitionDuration=[string]$trigger.Repetition.Duration;stopAtDurationEnd=[bool]$trigger.Repetition.StopAtDurationEnd;randomDelayTicks=$(if($trigger.RandomDelay){([Xml.XmlConvert]::ToTimeSpan($trigger.RandomDelay)).Ticks}else{0});enabled=($task.State -ne 'Disabled');triggerEnabled=[bool]$trigger.Enabled;disallowStartIfOnBatteries=[bool]$task.Settings.DisallowStartIfOnBatteries;stopIfGoingOnBatteries=[bool]$task.Settings.StopIfGoingOnBatteries;runOnlyIfIdle=[bool]$task.Settings.RunOnlyIfIdle;runOnlyIfNetworkAvailable=[bool]$task.Settings.RunOnlyIfNetworkAvailable}
  }
  Create={param($Plan)
   $m=$Plan.Manifest;$e=$Plan.Expected
   $service=New-Object -ComObject 'Schedule.Service';$service.Connect();$definition=$service.NewTask(0)
   $definition.RegistrationInfo.Description=$e.description
   $definition.Principal.UserId='S-1-5-19';$definition.Principal.LogonType=5;$definition.Principal.RunLevel=0
   $definition.Settings.Enabled=$true;$definition.Settings.MultipleInstances=2;$definition.Settings.StartWhenAvailable=$true;$definition.Settings.RestartCount=0
   $definition.Settings.ExecutionTimeLimit=[Xml.XmlConvert]::ToString([TimeSpan]::FromMinutes($m.executionMinutes))
   $definition.Settings.DisallowStartIfOnBatteries=$false;$definition.Settings.StopIfGoingOnBatteries=$false;$definition.Settings.RunOnlyIfIdle=$false;$definition.Settings.RunOnlyIfNetworkAvailable=$false
   $action=$definition.Actions.Create(0);$action.Path=$e.execute;$action.Arguments=$e.arguments;$action.WorkingDirectory=$e.workingDirectory
   $trigger=$definition.Triggers.Create(1);$trigger.StartBoundary=$Plan.Start.ToString('yyyy-MM-ddTHH:mm:sszzz');$trigger.Enabled=$true
   $trigger.Repetition.Interval=[Xml.XmlConvert]::ToString([TimeSpan]::FromMinutes($m.intervalMinutes))
   $trigger.Repetition.StopAtDurationEnd=$false;$trigger.RandomDelay='PT0S'
   # TASK_CREATE=2 is explicit: never TASK_CREATE_OR_UPDATE and never force-replace.
   $service.GetFolder('\').RegisterTaskDefinition($m.taskName,$definition,2,'S-1-5-19',$null,5,$null)|Out-Null
  }
 }
}
function Write-BackupScheduleRecord {
 param([string]$Path,$Value)
 $bytes=[Text.UTF8Encoding]::new($false).GetBytes(($Value|ConvertTo-Json -Depth 12))
 $stream=[IO.File]::Open($Path,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
 try{$stream.Write($bytes,0,$bytes.Length);$stream.Flush($true)}finally{$stream.Dispose()}
}
function Set-BackupScheduleRunState {
 param([string]$Path,$Value)
 $replacement=$Path+'.next-'+[Guid]::NewGuid().ToString()
 Write-BackupScheduleRecord $replacement $Value
 [IO.File]::Move($replacement,$Path,$true)
}
function Register-VInternBackupSchedule {
 [CmdletBinding()]
 param([Parameter(Mandatory)]$Plan,[Parameter(Mandatory)][Guid]$RequestId,$Driver=(Get-NativeBackupTaskDriver))
 if($RequestId -eq [Guid]::Empty){throw 'Explicit request UUID required'}
 $history=Resolve-BackupSchedulePath $Plan.Root (Join-Path $Plan.Directory 'installation-history')
 New-Item -ItemType Directory -Path $history -Force|Out-Null
 $lockPath=Resolve-BackupSchedulePath $Plan.Root (Join-Path $Plan.Directory 'installation.lock')
 $lock=[IO.File]::Open($lockPath,[IO.FileMode]::OpenOrCreate,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)
 try{
  $intent=Join-Path $history ($RequestId.ToString()+'.intent.json');$resultFile=Join-Path $history ($RequestId.ToString()+'.result.json')
  $actual=& $Driver.Read $Plan
  if($null -ne $actual -and -not(Test-BackupTaskDefinition $actual $Plan.Expected)){throw 'Unrelated or changed task exists; no overwrite permitted'}
  if(Test-Path -LiteralPath $intent){
   $prior=Get-Content -LiteralPath $intent -Raw|ConvertFrom-Json
   if($prior.manifestHash -cne $Plan.ManifestHash){throw 'Backup schedule request intent conflict'}
   if(-not(Test-Path -LiteralPath $resultFile)){throw 'Backup schedule installation outcome unknown; inspect and reconcile'}
   $priorResult=Get-Content -LiteralPath $resultFile -Raw|ConvertFrom-Json
   if($priorResult.status -ne 'VERIFIED' -or $null -eq $actual){throw 'Backup schedule installation outcome unknown; no automatic replay'}
   return $priorResult
  }
  $record=[ordered]@{schemaVersion=1;requestId=$RequestId.ToString();manifestHash=$Plan.ManifestHash;taskName=$Plan.Manifest.taskName;actorSid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value;startedAt=[DateTime]::UtcNow.ToString('o');status='PROCESSING'}
  Write-BackupScheduleRecord $intent $record
  $registered=$false
  try{
   if($null -eq $actual){$registered=$true;& $Driver.Create $Plan;$actual=& $Driver.Read $Plan}
   if(-not(Test-BackupTaskDefinition $actual $Plan.Expected)){throw 'Backup task readback mismatch'}
   $result=[ordered]@{schemaVersion=1;requestId=$RequestId.ToString();manifestHash=$Plan.ManifestHash;status='VERIFIED';taskInstalled=$registered;completedAt=[DateTime]::UtcNow.ToString('o');scope='Exact Task Scheduler definition readback; actual scheduled-run/SQL/off-host acceptance separate'}
   Write-BackupScheduleRecord $resultFile $result;return $result
  }catch{
   if(-not(Test-Path -LiteralPath $resultFile)){Write-BackupScheduleRecord $resultFile @{schemaVersion=1;requestId=$RequestId.ToString();manifestHash=$Plan.ManifestHash;status='NOT VERIFIED';dispatchAttempted=$registered;errorCode='BACKUP_TASK_OUTCOME_UNKNOWN';completedAt=[DateTime]::UtcNow.ToString('o')}}
   throw 'Backup task installation/readback failed; inspect private history; no automatic retry'
  }
 }finally{$lock.Dispose()}
}
Export-ModuleMember -Function Get-VInternBackupSchedulePlan,Register-VInternBackupSchedule,Write-BackupScheduleRecord,Set-BackupScheduleRunState
