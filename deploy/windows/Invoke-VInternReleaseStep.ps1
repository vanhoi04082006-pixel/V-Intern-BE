[CmdletBinding()]
param(
 [Parameter(Mandatory)][string]$PlanFile,
 [Parameter(Mandatory)][ValidatePattern('^[a-f0-9]{64}$')][string]$ExpectedPlanHash,
 [Parameter(Mandatory)][ValidateSet('preflight','configure','installApi','installWeb','startApi','startWeb','stopApi','stopWeb','health')][string]$Step,
 [switch]$ReadOnly
)
$ErrorActionPreference='Stop'
try{
 if((Get-Item -LiteralPath $PlanFile).Length -gt 1048576 -or (Get-FileHash -LiteralPath $PlanFile -Algorithm SHA256).Hash -ne $ExpectedPlanHash){throw 'PLAN_INTEGRITY_FAILED'}
 $plan=Get-Content -LiteralPath $PlanFile -Raw|ConvertFrom-Json
 $root=[IO.Path]::GetFullPath($plan.root).TrimEnd([char[]]'\/')
 if(-not [IO.Path]::IsPathRooted($plan.root) -or $root -eq [IO.Path]::GetPathRoot($root)){throw 'DEDICATED_STORAGE_REQUIRED'}
 function Local([string]$value){
  if(-not [IO.Path]::IsPathRooted($value)){throw 'PROJECT_PATH_REQUIRED'}
  $full=[IO.Path]::GetFullPath($value)
  if(-not $full.StartsWith($root+[IO.Path]::DirectorySeparatorChar,[StringComparison]::OrdinalIgnoreCase)){throw 'PROJECT_PATH_REQUIRED'}
  $cursor=$full
  while($cursor -ne $root){if((Test-Path -LiteralPath $cursor) -and ((Get-Item -LiteralPath $cursor -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'REPARSE_PATH_REFUSED'};$cursor=[IO.Path]::GetDirectoryName($cursor)}
  return $full
 }
 [void](Local $PlanFile)
 $state=Local $plan.stateDirectory;$active=Local $plan.activeManifest;$wrapper=Local $plan.winSWExecutable
 if((Get-FileHash -LiteralPath $wrapper -Algorithm SHA256).Hash -ne $plan.winSWHash){throw 'WRAPPER_INTEGRITY_FAILED'}
 if($ReadOnly -and $Step -ne 'preflight'){throw 'READ_ONLY_REQUIRES_PREFLIGHT'}
 $identity=[Security.Principal.WindowsIdentity]::GetCurrent()
 if(-not $ReadOnly -and -not ([Security.Principal.WindowsPrincipal]::new($identity)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)){throw 'ADMINISTRATIVE_SERVICE_OPERATOR_REQUIRED'}
 & (Join-Path $PSScriptRoot 'Use-ReleaseStorage.ps1') -ProjectRoot $root
 Import-Module (Join-Path $PSScriptRoot 'ReleaseServiceAuthority.psm1') -Force
 $baseline=Join-Path $state 'service-config-integrity.json'
 function Observe([string]$name){return Get-CimInstance Win32_Service -Filter ("Name='VIntern-"+$name+"'")}
 function Owned([string]$name,[switch]$AllowMissing){
  $service=Observe $name
  if(-not $service){if($AllowMissing){return $null};throw 'EXPECTED_SERVICE_MISSING'}
  $records=Get-Content -LiteralPath $baseline -Raw|ConvertFrom-Json
  [void](Assert-VInternOwnedService -Name $name -ObservedService $service -ExpectedExecutable (Local (Join-Path $state ('VIntern-'+$name+'.exe'))) -ExpectedXml (Local (Join-Path $state ('VIntern-'+$name+'.xml'))) -ExpectedWrapperHash $plan.winSWHash -ExpectedXmlHash $records.$name.xmlHash)
  return $service
 }
 function EnvironmentValues([string]$file){
  $values=@{}
  foreach($line in Get-Content -LiteralPath (Local $file)){
   if($line -match '^([A-Z][A-Z0-9_]*)=(.*)$'){
    $key=$Matches[1];$value=$Matches[2]
    if($value.Length -ge 2 -and (($value.StartsWith('"') -and $value.EndsWith('"')) -or ($value.StartsWith("'") -and $value.EndsWith("'")))){$value=$value.Substring(1,$value.Length-2)}
    $values[$key]=$value
   }
  }
  return $values
 }
 function RuntimeContract([string]$manifest){
  $configuration=Get-Content -LiteralPath (Local $manifest) -Raw|ConvertFrom-Json
  $packageArtifacts=@($configuration.artifacts|Where-Object {[IO.Path]::GetFileName($_.path) -eq 'release-package.json'})
  if($packageArtifacts.Count -ne 1){throw 'PACKAGE_IDENTITY_REQUIRED'}
  $metadata=Get-Content -LiteralPath (Local $packageArtifacts[0].path) -Raw|ConvertFrom-Json
  foreach($name in @('api','web')){
   $node=$configuration.services.$name.executable
   if(-not [IO.Path]::IsPathRooted($node) -or [IO.Path]::GetFileNameWithoutExtension($node) -ine 'node'){throw 'NATIVE_RUNTIME_MISMATCH'}
   try{$nodeInfo=(& $node -p 'JSON.stringify({platform:process.platform,architecture:process.arch,nodeModulesAbi:process.versions.modules})' 2>$null)|ConvertFrom-Json}catch{throw 'NATIVE_RUNTIME_MISMATCH'}
   if($LASTEXITCODE -ne 0 -or $nodeInfo.platform -ne 'win32' -or $nodeInfo.platform -ne $metadata.runtime.platform -or $nodeInfo.architecture -ne $metadata.runtime.architecture -or $nodeInfo.nodeModulesAbi -ne $metadata.runtime.nodeModulesAbi){throw 'NATIVE_RUNTIME_MISMATCH'}
   $environmentFile=Local $configuration.services.$name.environmentFile
   if($configuration.services.$name.environmentSha256 -notmatch '^[a-f0-9]{64}$' -or (Get-FileHash -LiteralPath $environmentFile -Algorithm SHA256).Hash -ne $configuration.services.$name.environmentSha256){throw 'PRIVATE_ENVIRONMENT_CHANGED'}
   $values=EnvironmentValues $configuration.services.$name.environmentFile
   $url=[Uri]$(if($name -eq 'api'){$plan.apiHealthUrl}else{$plan.webHealthUrl})
   if($values.PORT -notmatch '^[0-9]{1,5}$' -or [int]$values.PORT -lt 1 -or [int]$values.PORT -gt 65535 -or $url.Port -ne [int]$values.PORT -or $url.Host -ne '127.0.0.1'){throw 'EXPLICIT_MATCHING_LOOPBACK_PORT_REQUIRED'}
   if($name -eq 'api'){
    if($url.AbsolutePath -ne '/api/v1/health' -or -not $values.CV_STORAGE_DIR){throw 'HEALTH_AND_PERSISTENT_CV_CONFIGURATION_REQUIRED'}
    $cv=Local $values.CV_STORAGE_DIR
    $artifact=@($configuration.artifacts|Where-Object {[IO.Path]::GetFileName($_.path) -eq 'release-package.json'})
    if($artifact.Count -ne 1){throw 'PACKAGE_IDENTITY_REQUIRED'}
    $packageDirectory=Split-Path -Parent (Local $artifact[0].path)
    foreach($protected in @($state,$packageDirectory,(Join-Path $root '.runtime\sql'))){
     $protected=[IO.Path]::GetFullPath($protected)
     if([string]::Equals($cv,$protected,[StringComparison]::OrdinalIgnoreCase) -or
      $cv.StartsWith($protected+[IO.Path]::DirectorySeparatorChar,[StringComparison]::OrdinalIgnoreCase) -or
      $protected.StartsWith($cv+[IO.Path]::DirectorySeparatorChar,[StringComparison]::OrdinalIgnoreCase)){throw 'CV_STORAGE_MUST_SURVIVE_RELEASE_REPLACEMENT'}
    }
   }
  }
  return $configuration
 }
 function ActiveConfiguration {
  $hash=(Get-FileHash -LiteralPath $active -Algorithm SHA256).Hash.ToLowerInvariant()
  if($hash -notin @($plan.targetManifestHash,$plan.currentManifestHash)){throw 'ACTIVE_RELEASE_CHANGED'}
  return RuntimeContract $active
 }
 function GrantDirectory([string]$directory,[Security.AccessControl.FileSystemRights]$rights,[switch]$Private){
  $directory=Local $directory;New-Item -ItemType Directory -Path $directory -Force|Out-Null
  $acl=Get-Acl -LiteralPath $directory
  if($Private){
   $acl=[Security.AccessControl.DirectorySecurity]::new();$acl.SetAccessRuleProtection($true,$false)
   foreach($sid in @('S-1-5-18','S-1-5-32-544')){$acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new([Security.Principal.SecurityIdentifier]::new($sid),'FullControl','ContainerInherit,ObjectInherit','None','Allow'))}
  }
  $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new([Security.Principal.SecurityIdentifier]::new('S-1-5-19'),$rights,'ContainerInherit,ObjectInherit','None','Allow'))
  Set-Acl -LiteralPath $directory -AclObject $acl
 }
 function PrivateEnvironment([string]$file){
  $acl=[Security.AccessControl.FileSecurity]::new();$acl.SetAccessRuleProtection($true,$false)
  foreach($sid in @('S-1-5-18','S-1-5-32-544')){$acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new([Security.Principal.SecurityIdentifier]::new($sid),'FullControl','Allow'))}
  $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new([Security.Principal.SecurityIdentifier]::new('S-1-5-19'),'Read','Allow'))
  Set-Acl -LiteralPath (Local $file) -AclObject $acl
 }
 if($Step -eq 'preflight'){
  [void](& (Join-Path $PSScriptRoot 'Test-VInternRelease.ps1') -Manifest $plan.targetManifest -StorageRoot $root -RequireArtifacts)
  [void](RuntimeContract $plan.targetManifest)
  if($plan.currentManifestHash){
   $currentConfiguration=RuntimeContract $active
   $targetConfiguration=Get-Content -LiteralPath (Local $plan.targetManifest) -Raw|ConvertFrom-Json
   $before=EnvironmentValues $currentConfiguration.services.api.environmentFile;$after=EnvironmentValues $targetConfiguration.services.api.environmentFile
   foreach($key in @('DB_HOST','DB_PORT','DB_NAME','DB_SCHEMA','DB_USERNAME','CV_STORAGE_DIR')){if($before[$key] -cne $after[$key]){throw 'DATABASE_OR_STORAGE_CHANGE_REQUIRES_SEPARATE_MIGRATION'}}
  }
  foreach($name in @('api','web')){
   if($plan.operation -eq 'install'){
    if((Observe $name) -or (Test-Path -LiteralPath (Join-Path $state ('VIntern-'+$name+'.exe'))) -or (Test-Path -LiteralPath (Join-Path $state ('VIntern-'+$name+'.xml')))){throw 'INSTALL_WOULD_REPLACE_EXISTING_SERVICE'}
   }else{[void](Owned $name)}
  }
 }elseif($Step -eq 'configure'){
  $configuration=ActiveConfiguration
  foreach($name in @('api','web')){if(Observe $name){$service=Owned $name;if($service.State -ne 'Stopped'){throw 'STOP_SERVICES_BEFORE_CONFIGURATION'}}}
  GrantDirectory $state ReadAndExecute -Private
  GrantDirectory (Join-Path $state 'logs') Modify -Private
  $packageArtifact=@($configuration.artifacts|Where-Object {[IO.Path]::GetFileName($_.path) -eq 'release-package.json'})
  if($packageArtifact.Count -ne 1){throw 'PACKAGE_IDENTITY_REQUIRED'}
  $packageDirectory=Split-Path -Parent (Local $packageArtifact[0].path)
  GrantDirectory $packageDirectory ReadAndExecute
  foreach($name in @('api','web')){PrivateEnvironment $configuration.services.$name.environmentFile}
  $values=EnvironmentValues $configuration.services.api.environmentFile
  GrantDirectory $values.CV_STORAGE_DIR Modify -Private
  foreach($child in @('tmp','node-cache','npm-cache','browsers','puppeteer','pip-cache','ai-pdf')){GrantDirectory (Join-Path $root ('.runtime\'+$child)) Modify -Private}
  # DOCX conversion creates an owned temporary child of .runtime, never grants access to SQL files.
  $runtimeAcl=Get-Acl -LiteralPath (Join-Path $root '.runtime')
  $runtimeAcl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new([Security.Principal.SecurityIdentifier]::new('S-1-5-19'),'ReadAndExecute,CreateDirectories','None','None','Allow'))
  Set-Acl -LiteralPath (Join-Path $root '.runtime') -AclObject $runtimeAcl
  $staging=Local (Join-Path $state ('staging\'+[Guid]::NewGuid().ToString()))
  [void](& (Local (Join-Path $packageDirectory 'deploy\windows\New-VInternServiceConfiguration.ps1')) -Manifest $active -OutputDirectory $staging -LogDirectory (Join-Path $state 'logs') -PowerShellExecutable $plan.powerShellExecutable -StorageRoot $root)
  $records=@{}
  foreach($name in @('api','web')){
   $exe=Local (Join-Path $state ('VIntern-'+$name+'.exe'));$xml=Local (Join-Path $state ('VIntern-'+$name+'.xml'))
   if(Test-Path -LiteralPath $exe){if((Get-FileHash -LiteralPath $exe -Algorithm SHA256).Hash -ne $plan.winSWHash){throw 'SERVICE_WRAPPER_CHANGED'}}else{Copy-Item -LiteralPath $wrapper -Destination $exe}
   Copy-Item -LiteralPath (Local (Join-Path $staging ('VIntern-'+$name+'.xml'))) -Destination $xml -Force
   $records[$name]=@{xmlHash=(Get-FileHash -LiteralPath $xml -Algorithm SHA256).Hash.ToLowerInvariant();wrapperHash=$plan.winSWHash}
  }
  [IO.File]::WriteAllText($baseline,($records|ConvertTo-Json -Depth 4),[Text.UTF8Encoding]::new($false))
 }elseif($Step -eq 'health'){
  [void](ActiveConfiguration)
  foreach($name in @('api','web')){
   $service=Owned $name;if($service.State -ne 'Running'){throw 'SERVICE_NOT_RUNNING'}
   $url=[Uri]$(if($name -eq 'api'){$plan.apiHealthUrl}else{$plan.webHealthUrl})
   $listeners=@(Get-NetTCPConnection -LocalAddress '127.0.0.1' -LocalPort $url.Port -State Listen -ErrorAction Stop)
   if($listeners.Count -ne 1){throw 'SERVICE_LISTENER_NOT_UNIQUE'}
   $ancestor=[uint32]$listeners[0].OwningProcess;$owned=$false
   for($depth=0;$depth -lt 8 -and $ancestor -gt 0;$depth++){
    if($ancestor -eq [uint32]$service.ProcessId){$owned=$true;break}
    $parent=Get-CimInstance Win32_Process -Filter ('ProcessId='+$ancestor)
    if(-not $parent){break};$ancestor=[uint32]$parent.ParentProcessId
   }
   if(-not $owned){throw 'HEALTH_LISTENER_IS_NOT_OWNED_SERVICE'}
  }
  $health=& $plan.powerShellExecutable -NoLogo -NoProfile -NonInteractive -File (Join-Path $PSScriptRoot 'Test-VInternHealth.ps1') -ApiUrl $plan.apiHealthUrl -WebUrl $plan.webHealthUrl
  if($LASTEXITCODE -ne 0 -or ($health|ConvertFrom-Json).status -ne 'VERIFIED'){throw 'RELEASE_HEALTH_FAILED'}
 }else{
  $name=if($Step.EndsWith('Api')){'api'}else{'web'};$id='VIntern-'+$name
  if($Step.StartsWith('install')){
   if(Observe $name){throw 'INSTALL_OUTCOME_REQUIRES_RECONCILIATION'}
   $records=Get-Content -LiteralPath $baseline -Raw|ConvertFrom-Json
   $exe=Local (Join-Path $state ($id+'.exe'))
   [void](Assert-VInternOwnedService -Name $name -ObservedService @{Name=$id;PathName=$exe} -ExpectedExecutable $exe -ExpectedXml (Local (Join-Path $state ($id+'.xml'))) -ExpectedWrapperHash $plan.winSWHash -ExpectedXmlHash $records.$name.xmlHash)
   $prefix=Join-Path $state ('logs\install-'+$name+'-'+[Guid]::NewGuid().ToString())
   $process=Start-Process -FilePath $exe -ArgumentList @('install') -WindowStyle Hidden -PassThru -RedirectStandardOutput ($prefix+'.out.log') -RedirectStandardError ($prefix+'.err.log')
   if(-not $process.WaitForExit(60000)){throw 'INSTALL_OUTCOME_REQUIRES_RECONCILIATION'}
   if($process.ExitCode -ne 0){throw 'SERVICE_INSTALL_FAILED'};[void](Owned $name)
  }else{
   $service=Owned $name -AllowMissing:($Step.StartsWith('stop'))
   if($service){
    $controller=Get-Service -Name $id
    if($Step.StartsWith('start')){if($controller.Status -ne 'Running'){$controller.Start()};$controller.WaitForStatus('Running',[TimeSpan]::FromSeconds(25))}
    else{if($controller.Status -ne 'Stopped'){$controller.Stop()};$controller.WaitForStatus('Stopped',[TimeSpan]::FromSeconds(60))}
   }
  }
 }
 @{status='VERIFIED';step=$Step;productionAcceptance='NOT VERIFIED'}|ConvertTo-Json -Compress|Write-Output
}catch{
 # Native output/private environment and HTTP bodies remain absent from automation stdout.
 $code=if($_.Exception.Message -cmatch '^[A-Z][A-Z0-9_]{0,63}$'){$_.Exception.Message}else{'WINDOWS_RELEASE_STEP_FAILED'}
 @{status='FAILED';errorCode=$code;productionAcceptance='NOT VERIFIED'}|ConvertTo-Json -Compress|Write-Output
 exit 1
}
