[CmdletBinding()]
param([Parameter(Mandatory)][ValidateSet('api','web','ollama')][string]$Service,[Parameter(Mandatory)][string]$Manifest,[string]$StorageRoot=$env:PROJECT_STORAGE_ROOT)
$ErrorActionPreference='Stop'
$projectRoot=if($StorageRoot){if(-not [IO.Path]::IsPathRooted($StorageRoot)){throw 'StorageRoot must be absolute'};[IO.Path]::GetFullPath($StorageRoot)}else{[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..\..'))}
if($projectRoot -eq [IO.Path]::GetPathRoot($projectRoot)){throw 'Use a dedicated project directory, not a drive root'}
$projectRoot=$projectRoot.TrimEnd([char[]]'\/')
& (Join-Path $PSScriptRoot 'Use-ReleaseStorage.ps1') -ProjectRoot $projectRoot
function Assert-LocalPath([string]$Value) {
  $resolved=[IO.Path]::GetFullPath($Value)
  if(-not $resolved.StartsWith($projectRoot+[IO.Path]::DirectorySeparatorChar,[StringComparison]::OrdinalIgnoreCase)){throw 'Service paths must stay inside project storage'}
  $cursor=$resolved
  while($cursor -and $cursor -ne $projectRoot){if(Test-Path -LiteralPath $cursor){$item=Get-Item -LiteralPath $cursor -Force;if($item.Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Reparse service paths are forbidden'}};$cursor=[IO.Path]::GetDirectoryName($cursor)}
  return $resolved
}
$manifestPath=Assert-LocalPath $Manifest
$config=Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
if($config.schemaVersion -ne 1){throw 'Unsupported release manifest'}
$entry=$config.services.$Service
if(-not $entry){throw 'Service is absent from release manifest'}
$workdir=Assert-LocalPath $entry.workingDirectory
$envPath=Assert-LocalPath $entry.environmentFile
# dotenv parsing without command interpolation, expansion, or executing values.
foreach($line in Get-Content -LiteralPath $envPath){
 if($line -match '^\s*(#|$)'){continue}
 if($line -notmatch '^([A-Z][A-Z0-9_]*)=(.*)$'){throw 'Unsupported environment line; use one literal assignment per line'}
 $key=$Matches[1];$value=$Matches[2]
 if($value.Length -ge 2 -and (($value.StartsWith('"') -and $value.EndsWith('"')) -or ($value.StartsWith("'") -and $value.EndsWith("'")))){$value=$value.Substring(1,$value.Length-2)}
 [Environment]::SetEnvironmentVariable($key,$value,'Process')
}
if($env:PROJECT_STORAGE_ROOT -and [IO.Path]::GetFullPath($env:PROJECT_STORAGE_ROOT) -ne $projectRoot){throw 'Environment storage root must match the service storage root'}
$env:PROJECT_STORAGE_ROOT=$projectRoot
& (Join-Path $PSScriptRoot 'Use-ReleaseStorage.ps1') -ProjectRoot $projectRoot
if($Service -eq 'api'){
 if($env:NODE_ENV -ne 'production' -or $env:AI_PROVIDER -ne 'ollama' -or $env:AI_LOCAL_ONLY -ne 'true' -or $env:AI_MOCK_ENABLED -ne 'false'){throw 'Production API must explicitly select local Ollama with mock disabled'}
 if($env:OPERATIONS_ALERTS_MONITOR_ENABLED -and $env:OPERATIONS_ALERTS_MONITOR_ENABLED -cnotin @('true','false')){throw 'Operational alert monitoring requires an exact true or false value'}
 if($env:OPERATIONS_ALERTS_MONITOR_ENABLED -ceq 'true' -and $env:OPERATIONS_ALERTS_SOURCE_ID -cnotmatch '^[a-z0-9][a-z0-9._:-]{0,63}$'){throw 'Enabled operational alert monitoring requires an explicit valid logical source ID'}
 if($env:BIND_HOST -ne '127.0.0.1'){throw 'Native API must bind loopback behind HTTPS proxy'}
 foreach($key in 'LANGSMITH_TRACING','LANGCHAIN_TRACING_V2'){if([Environment]::GetEnvironmentVariable($key,'Process') -ne 'false'){throw 'Unrestricted automatic tracing must be disabled'}}
}
if($Service -eq 'web' -and ($env:NODE_ENV -ne 'production' -or $env:HOSTNAME -ne '127.0.0.1')){throw 'Production standalone web must bind loopback'}
if($Service -eq 'ollama'){
 [void](Assert-LocalPath $entry.executable)
 if($env:VINTERN_PRODUCTION_AI_APPROVED -ne 'true'){throw 'Ollama is opt-in on the future production host only'}
 if($env:OLLAMA_NO_CLOUD -ne '1' -or $env:OLLAMA_HOST -notmatch '^127\.0\.0\.1:[0-9]+$'){throw 'Native Ollama must be private and cloud-disabled'}
 foreach($key in 'OLLAMA_MODELS','TEMP','TMP'){ $localValue=Assert-LocalPath ([Environment]::GetEnvironmentVariable($key,'Process')); [Environment]::SetEnvironmentVariable($key,$localValue,'Process') }
}
$executable=Get-Item -LiteralPath $entry.executable -ErrorAction Stop
# Existing shared Node/PowerShell runtime can stay outside project; entrypoints/data cannot.
$arguments=@($entry.arguments)
if($Service -ne 'ollama'){
 if($arguments.Count -ne 1){throw 'Use one Node application entrypoint'}
 $arguments[0]=Assert-LocalPath $arguments[0]
 if(-not(Test-Path -LiteralPath $arguments[0] -PathType Leaf)){throw 'Build entrypoint missing'}
}elseif(($arguments -join ' ') -ne 'serve'){throw 'Only ollama serve is permitted; no automatic model pulls'}
Set-Location -LiteralPath $workdir
& $executable.FullName @arguments
exit $LASTEXITCODE
