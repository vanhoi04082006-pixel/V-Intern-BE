[CmdletBinding()]
param([string]$ProjectRoot=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..\..')))
$ErrorActionPreference='Stop'
if(-not [IO.Path]::IsPathRooted($ProjectRoot)){throw 'Project storage root must be absolute'}
$ProjectRoot=[IO.Path]::GetFullPath($ProjectRoot)
if($ProjectRoot -eq [IO.Path]::GetPathRoot($ProjectRoot)){throw 'Use a dedicated project directory'}
function AssertStorageAncestors([string]$candidate){
 $cursor=[IO.Path]::GetFullPath($candidate)
 while($cursor){
  $item=Get-Item -LiteralPath $cursor -Force -ErrorAction SilentlyContinue
  if($item -and ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Storage ancestors must not be reparse paths'}
  $parent=[IO.Path]::GetDirectoryName($cursor);if($parent -eq $cursor){break};$cursor=$parent
 }
}
$runtime=Join-Path $ProjectRoot '.runtime'
AssertStorageAncestors $runtime
$powerShellCache=Join-Path $runtime 'powershell'
AssertStorageAncestors $powerShellCache
if((Test-Path -LiteralPath $powerShellCache) -and ((Get-Item -LiteralPath $powerShellCache -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'PowerShell cache must not redirect outside storage'}
if((Test-Path -LiteralPath $runtime) -and ((Get-Item -LiteralPath $runtime -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Runtime storage must not be a reparse path'}
$paths=@{TEMP='tmp';TMP='tmp';TMPDIR='tmp';NPM_CONFIG_CACHE='npm-cache';NODE_COMPILE_CACHE='node-cache';PLAYWRIGHT_BROWSERS_PATH='browsers';PUPPETEER_CACHE_DIR='puppeteer';PIP_CACHE_DIR='pip-cache';DB_FILES_ROOT='sql'}
foreach($entry in $paths.GetEnumerator()){AssertStorageAncestors (Join-Path $runtime $entry.Value)}
$env:PROJECT_STORAGE_ROOT=$ProjectRoot
New-Item -ItemType Directory -Path $powerShellCache -Force | Out-Null
$env:PSModuleAnalysisCachePath=Join-Path $powerShellCache ('ModuleAnalysisCache-'+$PSVersionTable.PSVersion.Major)
foreach($entry in $paths.GetEnumerator()){
 $target=Join-Path $runtime $entry.Value
 if((Test-Path -LiteralPath $target) -and ((Get-Item -LiteralPath $target -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Cache paths must not redirect outside storage'}
 New-Item -ItemType Directory -Path $target -Force|Out-Null
 [Environment]::SetEnvironmentVariable($entry.Key,$target,'Process')
}
