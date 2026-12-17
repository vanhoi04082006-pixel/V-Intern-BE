[CmdletBinding(SupportsShouldProcess)]
param([Parameter(Mandatory)][string]$Manifest,[Parameter(Mandatory)][string]$ExpectedManifestHash,[Parameter(Mandatory)][string]$StorageRoot,[Guid]$RequestId,[switch]$Apply)
$ErrorActionPreference='Stop'
if(-not [IO.Path]::IsPathRooted($StorageRoot) -or -not [IO.Path]::IsPathRooted($Manifest)){throw 'Absolute project paths required'}
$root=[IO.Path]::GetFullPath($StorageRoot).TrimEnd([char[]]'\/');$file=[IO.Path]::GetFullPath($Manifest)
if(-not $file.StartsWith($root+'\',[StringComparison]::OrdinalIgnoreCase) -or (Get-Item -LiteralPath $file).Length -gt 65536 -or $ExpectedManifestHash -cnotmatch '^[a-f0-9]{64}$' -or (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLowerInvariant() -cne $ExpectedManifestHash){throw 'Manifest boundary/integrity mismatch'}
$raw=Get-Content -LiteralPath $file -Raw|ConvertFrom-Json -AsHashtable
$module=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot 'BackupScheduleAuthority.psm1'))
if($raw.files.authority.path -ine $module -or (Get-FileHash -LiteralPath $module -Algorithm SHA256).Hash.ToLowerInvariant() -cne $raw.files.authority.sha256){throw 'Backup authority integrity mismatch'}
Import-Module $module -Force
$plan=Get-VInternBackupSchedulePlan -Manifest $file -ExpectedManifestHash $ExpectedManifestHash -StorageRoot $root
if(-not $Apply -or -not $PSCmdlet.ShouldProcess($plan.Manifest.taskName,'Create exact owned artifact backup task; no overwrite')){
 @{status='VERIFIED';taskInstalled=$false;mode='preflight';taskName=$plan.Manifest.taskName;manifestHash=$ExpectedManifestHash;scope='Read-only configuration/hash validation; not actual task registration'}|ConvertTo-Json -Compress
 return
}
if($RequestId -eq [Guid]::Empty){throw 'Apply requires an explicit request UUID'}
Register-VInternBackupSchedule -Plan $plan -RequestId $RequestId|ConvertTo-Json -Compress
