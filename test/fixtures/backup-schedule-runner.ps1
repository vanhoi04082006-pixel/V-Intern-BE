[CmdletBinding()]
param([Parameter(Mandatory)][string]$Manifest,[Parameter(Mandatory)][string]$ManifestHash,[Parameter(Mandatory)][string]$StorageRoot,[Parameter(Mandatory)][string]$Runner,[Parameter(Mandatory)][string]$ReceiptDirectory,[Parameter(Mandatory)][string]$FixtureKey)
$ErrorActionPreference='Stop'
& $Runner -Manifest $Manifest -ExpectedManifestHash $ManifestHash -StorageRoot $StorageRoot
& $Runner -Manifest $Manifest -ExpectedManifestHash $ManifestHash -StorageRoot $StorageRoot
[IO.File]::WriteAllBytes($FixtureKey,[byte[]]@(1))
$knownFailure=$false
try{& $Runner -Manifest $Manifest -ExpectedManifestHash $ManifestHash -StorageRoot $StorageRoot}catch{if($_.Exception.Message -notlike '*Artifact backup failed*'){throw};$knownFailure=$true}
if(-not $knownFailure){throw 'Invalid encryption key did not fail the artifact backup'}
$terminal=Get-Content -LiteralPath (Join-Path $ReceiptDirectory 'scheduled-active.json') -Raw|ConvertFrom-Json
if($terminal.status -ne 'FAILED'){throw 'Known failed child was not persisted as terminal failure'}
$before=@(Get-ChildItem -LiteralPath $ReceiptDirectory -File|Select-Object -ExpandProperty Name|Sort-Object)
$active=Join-Path $ReceiptDirectory 'scheduled-active.json'
@{status='PROCESSING';requestId=[Guid]::NewGuid().ToString()}|ConvertTo-Json|Set-Content -LiteralPath $active
$blocked=$false
try{& $Runner -Manifest $Manifest -ExpectedManifestHash $ManifestHash -StorageRoot $StorageRoot}catch{if($_.Exception.Message -notlike '*outcome unknown*'){throw};$blocked=$true}
if(-not $blocked){throw 'Interrupted prior run was replayed'}
$after=@(Get-ChildItem -LiteralPath $ReceiptDirectory -File|Select-Object -ExpandProperty Name|Sort-Object)
if(($before -join ',') -cne ($after -join ',')){throw 'Blocked prior run created new receipt or dispatch'}
@{status='VERIFIED';completedRuns=2;knownFailureRecorded=$true;interruptedReplayBlocked=$true;nativeTaskRegistrations=0;scope='Real PowerShell runner and fresh Node artifact jobs; not SCM/Task Scheduler execution'}|ConvertTo-Json -Compress
