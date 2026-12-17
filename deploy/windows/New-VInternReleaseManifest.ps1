[CmdletBinding()]
param(
 [Parameter(Mandatory)][string]$PackageDirectory,
 [Parameter(Mandatory)][ValidatePattern('^[a-f0-9]{64}$')][string]$ExpectedPackageHash,
 [Parameter(Mandatory)][string]$ApiEnvironmentFile,
 [Parameter(Mandatory)][string]$WebEnvironmentFile,
 [Parameter(Mandatory)][string]$NodeExecutable,
 [Parameter(Mandatory)][string]$OutputManifest,
 [Parameter(Mandatory)][string]$StorageRoot,
 [switch]$DryRun
)
$ErrorActionPreference='Stop'
$projectRoot=[IO.Path]::GetFullPath($StorageRoot).TrimEnd([char[]]'\/')
if(-not [IO.Path]::IsPathRooted($StorageRoot) -or $projectRoot -eq [IO.Path]::GetPathRoot($projectRoot)){throw 'Dedicated absolute project storage required'}
& (Join-Path $PSScriptRoot 'Use-ReleaseStorage.ps1') -ProjectRoot $projectRoot
function Local([string]$value){
 if(-not [IO.Path]::IsPathRooted($value)){throw 'Absolute project paths required'}
 $full=[IO.Path]::GetFullPath($value)
 if(-not $full.StartsWith($projectRoot+[IO.Path]::DirectorySeparatorChar,[StringComparison]::OrdinalIgnoreCase)){throw 'Release/config paths must remain under project storage'}
 $cursor=$full
 while($cursor -ne $projectRoot){if(Test-Path -LiteralPath $cursor){if((Get-Item -LiteralPath $cursor -Force).Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Reparse release/config path forbidden'}};$cursor=[IO.Path]::GetDirectoryName($cursor)}
 return $full
}
$package=Local $PackageDirectory;$apiEnv=Local $ApiEnvironmentFile;$webEnv=Local $WebEnvironmentFile;$output=Local $OutputManifest
if(Test-Path -LiteralPath $output){throw 'Refusing to overwrite a release manifest'}
foreach($envFile in @($apiEnv,$webEnv)){if(-not(Test-Path -LiteralPath $envFile -PathType Leaf)){throw 'Private environment file is missing'};if($envFile.StartsWith($package+[IO.Path]::DirectorySeparatorChar,[StringComparison]::OrdinalIgnoreCase)){throw 'Private environment must be outside immutable package artifacts'}}
$node=(Get-Item -LiteralPath $NodeExecutable -ErrorAction Stop).FullName
if([IO.Path]::GetFileNameWithoutExtension($node) -ne 'node'){throw 'Existing shared Node executable required'}
$verifyConfig=Local (Join-Path $projectRoot ('.runtime\tmp\release-verify-'+[Guid]::NewGuid().ToString()+'.json'))
@{directory=$package;expectedManifestHash=$ExpectedPackageHash}|ConvertTo-Json -Compress|Set-Content -LiteralPath $verifyConfig -Encoding utf8
$previousRoot=$env:PROJECT_STORAGE_ROOT
try{
 $env:PROJECT_STORAGE_ROOT=$projectRoot
 $verified=& $node (Join-Path $PSScriptRoot '..\..\scripts\release-package.cjs') verify $verifyConfig
 if($LASTEXITCODE -ne 0){throw 'Release package integrity verification failed'}
 if(($verified|ConvertFrom-Json).status -ne 'VERIFIED'){throw 'Release package is not verified'}
}finally{$env:PROJECT_STORAGE_ROOT=$previousRoot}
$manifestFile=Local (Join-Path $package 'release-package.json')
$metadata=Get-Content -LiteralPath $manifestFile -Raw|ConvertFrom-Json
if($metadata.runtime.platform -ne 'win32' -or $metadata.runtime.architecture -ne [Runtime.InteropServices.RuntimeInformation]::OSArchitecture.ToString().ToLower()){throw 'Windows package architecture mismatch'}
$abi=& $node -p 'process.versions.modules'
if($LASTEXITCODE -ne 0 -or $abi -ne $metadata.runtime.nodeModulesAbi){throw 'Node module ABI mismatch; use the qualified Node runtime'}
function PackagePath([string]$relative){
 if(-not $relative -or [IO.Path]::IsPathRooted($relative) -or $relative.Contains('\') -or $relative.Contains(':') -or @($relative.Split('/')|Where-Object {$_ -in @('','..','.')}).Count){throw 'Invalid portable package path'}
 $full=Local (Join-Path $package $relative)
 if(-not $full.StartsWith($package+[IO.Path]::DirectorySeparatorChar,[StringComparison]::OrdinalIgnoreCase)){throw 'Package path escape'}
 return $full
}
$apiEntry=PackagePath $metadata.entrypoints.api;$webEntry=PackagePath $metadata.entrypoints.web;$webWorkdir=PackagePath $metadata.webWorkingDirectory
$artifacts=@(@{path=$manifestFile;sha256=$ExpectedPackageHash})
foreach($artifact in $metadata.files){$artifacts+=@{path=(PackagePath $artifact.path);sha256=$artifact.sha256}}
$configuration=[ordered]@{schemaVersion=1;releaseId=$metadata.releaseId;backendRevision=$metadata.backendRevision;frontendRevision=$metadata.frontendRevision;buildTimeApiBaseUrl=$metadata.buildTimeApiBaseUrl;
 packageManifestHash=$ExpectedPackageHash;services=@{api=@{executable=$node;workingDirectory=([IO.Path]::GetDirectoryName([IO.Path]::GetDirectoryName($apiEntry)));environmentFile=$apiEnv;arguments=@($apiEntry)};
 web=@{executable=$node;workingDirectory=$webWorkdir;environmentFile=$webEnv;arguments=@($webEntry)}};artifacts=$artifacts}
foreach($name in @('api','web')){$configuration.services[$name].environmentSha256=(Get-FileHash -LiteralPath $configuration.services[$name].environmentFile -Algorithm SHA256).Hash.ToLowerInvariant()}
if(-not $DryRun){$parent=Split-Path -Parent $output;New-Item -ItemType Directory -Path $parent -Force|Out-Null;[IO.File]::WriteAllText($output,($configuration|ConvertTo-Json -Depth 8),[Text.UTF8Encoding]::new($false))}
Write-Output (@{status='VERIFIED';scope='Verified package mapped to private runtime paths; no services installed, no database or environment file modified';dryRun=[bool]$DryRun;output=$output;artifacts=$artifacts.Count;productionAcceptance='NOT VERIFIED'}|ConvertTo-Json -Compress)
