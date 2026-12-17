[CmdletBinding()]
param([Parameter(Mandatory)][string]$Manifest,[Parameter(Mandatory)][string]$OutputDirectory,[Parameter(Mandatory)][string]$PowerShellExecutable,[string]$LogDirectory,[string]$StorageRoot=$env:PROJECT_STORAGE_ROOT)
$ErrorActionPreference='Stop'
$projectRoot=if($StorageRoot){if(-not [IO.Path]::IsPathRooted($StorageRoot)){throw 'StorageRoot must be absolute'};[IO.Path]::GetFullPath($StorageRoot)}else{[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..\..'))}
if($projectRoot -eq [IO.Path]::GetPathRoot($projectRoot)){throw 'Use a dedicated project directory, not a drive root'}
$projectRoot=$projectRoot.TrimEnd([char[]]'\/')
& (Join-Path $PSScriptRoot 'Use-ReleaseStorage.ps1') -ProjectRoot $projectRoot
function Local([string]$p){
 if(-not [IO.Path]::IsPathRooted($p)){throw 'Absolute project paths required'}
 $full=[IO.Path]::GetFullPath($p)
 if(-not $full.StartsWith($projectRoot+[IO.Path]::DirectorySeparatorChar,[StringComparison]::OrdinalIgnoreCase)){throw 'Manifest and outputs must stay under project root'}
 $cursor=$full
 while($cursor -ne $projectRoot){
  $item=Get-Item -LiteralPath $cursor -Force -ErrorAction SilentlyContinue
  if($item -and ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Reparse service/config/log path forbidden'}
  $cursor=[IO.Path]::GetDirectoryName($cursor)
 }
 return $full
}
$manifestPath=Local $Manifest;$output=Local $OutputDirectory
$logPath=Local $(if($LogDirectory){$LogDirectory}else{Join-Path $output 'logs'})
$cursor=$output;while($cursor -ne $projectRoot){if(Test-Path -LiteralPath $cursor){if((Get-Item -LiteralPath $cursor -Force).Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Reparse output forbidden'}};$cursor=[IO.Path]::GetDirectoryName($cursor)}
$config=Get-Content -LiteralPath $manifestPath -Raw|ConvertFrom-Json
if($config.schemaVersion -ne 1 -or $config.backendRevision -notmatch '^[a-f0-9]{40}$' -or $config.frontendRevision -notmatch '^[a-f0-9]{40}$'){throw 'Exact release pair revisions are required'}
$pwsh=(Get-Item -LiteralPath $PowerShellExecutable).FullName
New-Item -ItemType Directory -Path $output -Force|Out-Null
$escape={param($s)[Security.SecurityElement]::Escape([string]$s)}
foreach($name in 'api','web','ollama'){
 if(-not $config.services.$name){continue}
 $id='VIntern-'+$name;$xmlPath=Join-Path $output ($id+'.xml');if(Test-Path -LiteralPath $xmlPath){throw 'Refusing to overwrite service configuration'}
 $runner=Join-Path $PSScriptRoot 'Start-VInternService.ps1'
 $arguments='-NoLogo -NoProfile -NonInteractive -File "'+$runner+'" -Service '+$name+' -Manifest "'+$manifestPath+'" -StorageRoot "'+$projectRoot+'"'
 # Generate only. Installing a verified official WinSW binary and service identity is an operator step.
 $xml="<service><id>$id</id><name>$id</name><description>V-Intern $name; qualified release pair; private runtime</description><executable>$(& $escape $pwsh)</executable><arguments>$(& $escape $arguments)</arguments><workingdirectory>$(& $escape $projectRoot)</workingdirectory><serviceaccount><username>NT AUTHORITY\LocalService</username></serviceaccount><startmode>Automatic</startmode><delayedAutoStart>true</delayedAutoStart><stoptimeout>45 sec</stoptimeout><onfailure action=`"restart`" delay=`"10 sec`"/><onfailure action=`"restart`" delay=`"30 sec`"/><resetfailure>1 hour</resetfailure><logpath>$(& $escape $logPath)</logpath><log mode=`"roll-by-size`"><sizeThreshold>10240</sizeThreshold><keepFiles>8</keepFiles></log></service>"
 [IO.File]::WriteAllText($xmlPath,$xml,[Text.UTF8Encoding]::new($false))
}
Write-Output 'Generated service XML only. No service installed, no inference, no model downloaded.'
