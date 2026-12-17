[CmdletBinding()]
param([Parameter(Mandatory)][string]$Configuration,[Parameter(Mandatory)][string]$StorageRoot,[string]$NodeExecutable=(Get-Command node -ErrorAction Stop).Source,[switch]$Apply,[switch]$ConfirmProductionHost)
$ErrorActionPreference='Stop'
if(-not [IO.Path]::IsPathRooted($StorageRoot) -or -not [IO.Path]::IsPathRooted($Configuration)){throw 'Absolute project/configuration paths required'}
$root=[IO.Path]::GetFullPath($StorageRoot).TrimEnd([char[]]'\/')
if($root -eq [IO.Path]::GetPathRoot($root)){throw 'Dedicated storage root required'}
& (Join-Path $PSScriptRoot 'Use-ReleaseStorage.ps1') -ProjectRoot $root
$env:PROJECT_STORAGE_ROOT=$root
if($Apply -and -not $ConfirmProductionHost){throw 'Apply requires explicit ConfirmProductionHost; planning is the default'}
$mode=if($Apply){'apply'}else{'plan'}
$arguments=@((Join-Path $PSScriptRoot '..\..\scripts\release-transition.cjs'),$mode,$Configuration)
if($Apply){$arguments+='--operator-approved-production-host'}
& $NodeExecutable @arguments
exit $LASTEXITCODE
