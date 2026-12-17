[CmdletBinding()]
param([Parameter(Mandatory)][string]$Manifest,[Parameter(Mandatory)][string]$ExpectedManifestHash,[Parameter(Mandatory)][string]$StorageRoot)
$ErrorActionPreference='Stop'
$PSNativeCommandUseErrorActionPreference=$false
if(-not [IO.Path]::IsPathRooted($StorageRoot) -or -not [IO.Path]::IsPathRooted($Manifest)){throw 'Absolute project paths required'}
$root=[IO.Path]::GetFullPath($StorageRoot).TrimEnd([char[]]'\/');$file=[IO.Path]::GetFullPath($Manifest)
if(-not $file.StartsWith($root+'\',[StringComparison]::OrdinalIgnoreCase) -or (Get-Item -LiteralPath $file).Length -gt 65536 -or $ExpectedManifestHash -cnotmatch '^[a-f0-9]{64}$' -or (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLowerInvariant() -cne $ExpectedManifestHash){throw 'Manifest boundary/integrity mismatch'}
$raw=Get-Content -LiteralPath $file -Raw|ConvertFrom-Json -AsHashtable
$module=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot 'BackupScheduleAuthority.psm1'))
if($raw.files.authority.path -ine $module -or (Get-FileHash -LiteralPath $module -Algorithm SHA256).Hash.ToLowerInvariant() -cne $raw.files.authority.sha256){throw 'Backup authority integrity mismatch'}
Import-Module $module -Force
$plan=Get-VInternBackupSchedulePlan -Manifest $file -ExpectedManifestHash $ExpectedManifestHash -StorageRoot $root
 $jobScope=if($plan.Manifest.schemaVersion -eq 2){'SQL verification then artifact job; atomic consistency/restore/off-host/full DR acceptance separate'}else{'Artifact job process only; SQL/off-host/full DR acceptance separate'}
if($plan.Manifest.files.runner.path -ine $PSCommandPath){throw 'Scheduled runner identity mismatch'}
$env:PROJECT_STORAGE_ROOT=$root;$env:NODE_DISABLE_COMPILE_CACHE='1'
& $plan.Manifest.files.storage.path -ProjectRoot $root
$receipts=[IO.Path]::GetFullPath($plan.Job.receiptDirectory);New-Item -ItemType Directory -Path $receipts -Force|Out-Null
$lock=[IO.File]::Open((Join-Path $receipts 'scheduled-run.lock'),[IO.FileMode]::OpenOrCreate,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)
$id=[Guid]::NewGuid().ToString();$started=[DateTime]::UtcNow.ToString('o')
try{
 $active=Join-Path $receipts 'scheduled-active.json'
 if(Test-Path -LiteralPath $active){
  if((Get-Item -LiteralPath $active).Length -gt 65536){throw 'Scheduled backup outcome unknown; reconcile active receipt'}
  $prior=Get-Content -LiteralPath $active -Raw|ConvertFrom-Json
  if($prior.status -notin @('VERIFIED','FAILED','CANCELLED') -or -not $prior.completedAt){throw 'Scheduled backup outcome unknown; reconcile active receipt'}
 }
 Write-BackupScheduleRecord (Join-Path $receipts ($id+'.schedule-intent.json')) @{schemaVersion=1;requestId=$id;manifestHash=$ExpectedManifestHash;status='PROCESSING';startedAt=$started;scope=$jobScope}
 Set-BackupScheduleRunState $active @{schemaVersion=1;requestId=$id;manifestHash=$ExpectedManifestHash;status='PROCESSING';startedAt=$started}
 $log=Join-Path $receipts ($id+'.schedule.log')
 & $plan.Manifest.files.node.path --max-old-space-size=256 $plan.Manifest.files.job.path $plan.Manifest.files.configuration.path --job-id $id *> $log
 $childExit=$LASTEXITCODE
 if((Get-Item -LiteralPath $log).Length -gt 65536){throw 'Scheduled backup output contract exceeded'}
 $jobReceipt=Join-Path $receipts ($id+'.json')
 if(-not(Test-Path -LiteralPath $jobReceipt -PathType Leaf) -or (Get-Item -LiteralPath $jobReceipt).Length -gt 65536){throw 'Scheduled backup outcome unknown; inspect correlated job receipt'}
 $job=Get-Content -LiteralPath $jobReceipt -Raw|ConvertFrom-Json
 if($job.schemaVersion -ne 1 -or $job.jobId -ne $id -or $job.status -notin @('VERIFIED','FAILED','CANCELLED','RECONCILIATION_REQUIRED') -or -not $job.completedAt -or ($childExit -eq 0) -ne ($job.status -eq 'VERIFIED')){throw 'Scheduled backup process/receipt outcome mismatch; reconcile explicitly'}
 $result=@{schemaVersion=1;requestId=$id;manifestHash=$ExpectedManifestHash;status=$job.status;startedAt=$started;completedAt=[DateTime]::UtcNow.ToString('o');childExitCode=$childExit;scope=$jobScope}
 Write-BackupScheduleRecord (Join-Path $receipts ($id+'.schedule-result.json')) $result
 Set-BackupScheduleRunState $active $result
 if($job.status -eq 'RECONCILIATION_REQUIRED'){throw 'Scheduled SQL backup outcome unknown; reconcile private job/lock; automatic retry disabled'}
 if($job.status -eq 'CANCELLED'){throw 'Scheduled backup cancelled before SQL dispatch'}
 if($childExit -ne 0){if($plan.Manifest.schemaVersion -eq 2){throw 'SQL/artifact backup failed; inspect private receipt/log; automatic retry disabled'};throw 'Artifact backup failed; inspect private receipt/log; automatic retry disabled'}
}finally{$lock.Dispose()}
