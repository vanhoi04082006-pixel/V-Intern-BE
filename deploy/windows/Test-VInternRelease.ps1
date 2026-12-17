[CmdletBinding()]
param([Parameter(Mandatory)][string]$Manifest,[string]$StorageRoot=$env:PROJECT_STORAGE_ROOT,[switch]$RequireArtifacts)
$ErrorActionPreference='Stop'
$projectRoot=if($StorageRoot){[IO.Path]::GetFullPath($StorageRoot)}else{[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..\..'))}
if(-not [IO.Path]::IsPathRooted($projectRoot) -or $projectRoot -eq [IO.Path]::GetPathRoot($projectRoot)){throw 'A dedicated absolute project storage root is required'}
$projectRoot=$projectRoot.TrimEnd([char[]]'\/')
& (Join-Path $PSScriptRoot 'Use-ReleaseStorage.ps1') -ProjectRoot $projectRoot
function Local([string]$Value){
 if(-not [IO.Path]::IsPathRooted($Value)){throw 'Release paths must be absolute'}
 $full=[IO.Path]::GetFullPath($Value)
 if(-not $full.StartsWith($projectRoot+[IO.Path]::DirectorySeparatorChar,[StringComparison]::OrdinalIgnoreCase)){throw 'Release data must stay inside project storage'}
 $cursor=$full
 while($cursor -ne $projectRoot){if(Test-Path -LiteralPath $cursor){if((Get-Item -LiteralPath $cursor -Force).Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Reparse release paths forbidden'}};$cursor=[IO.Path]::GetDirectoryName($cursor)}
 return $full
}
function EnvironmentValues([string]$File){
 if((Get-Item -LiteralPath $File).Length -gt 1048576){throw 'Bounded private environment file required'}
 $values=@{}
 foreach($line in Get-Content -LiteralPath $File){
  if($line -match '^\s*(#|$)'){continue}
  if($line -notmatch '^([A-Z][A-Z0-9_]*)=(.*)$'){throw 'Invalid environment assignment'}
  $key=$Matches[1];$value=$Matches[2]
  if($values.ContainsKey($key)){throw 'Duplicate environment key'}
  if($value.Length -ge 2 -and (($value.StartsWith('"') -and $value.EndsWith('"')) -or ($value.StartsWith("'") -and $value.EndsWith("'")))){$value=$value.Substring(1,$value.Length-2)}
  $values[$key]=$value
 }
 return $values
}
function SpeechConfiguration([hashtable]$Values,[string]$WorkingDirectory,[string]$Node,[hashtable]$VerifiedArtifacts){
 foreach($key in @('INTERVIEW_MEETING_ENABLED','INTERVIEW_MEETING_SIGNALS_ENABLED','INTERVIEW_MEETING_SIGNAL_RETENTION_ENABLED')){
  if($Values.ContainsKey($key) -and $Values[$key] -cnotin @('true','false')){throw 'SPEECH_RELEASE_CONFIG_INVALID'}
 }
 if($Values.INTERVIEW_MEETING_SIGNALS_ENABLED -ceq 'true' -and $Values.INTERVIEW_MEETING_ENABLED -cne 'true'){throw 'SPEECH_RELEASE_CONFIG_INVALID'}
 foreach($pair in @(@('SPEECH_STT_PROVIDER','whispercpp'),@('SPEECH_TTS_PROVIDER','piper_http'))){
  if($Values.ContainsKey($pair[0]) -and $Values[$pair[0]] -cnotin @('disabled',$pair[1])){throw 'SPEECH_RELEASE_CONFIG_INVALID'}
 }
 foreach($rule in @(@('SPEECH_LOCAL_CONCURRENCY',1,8),@('SPEECH_UPLOAD_HTTP_SLOTS',1,8),@('SPEECH_OUTPUT_HTTP_SLOTS',1,8),@('SPEECH_REQUEST_TIMEOUT_MS',1000,120000),@('SPEECH_HTTP_TIMEOUT_MS',1000,180000))){
  if($Values.ContainsKey($rule[0])){
   $number=0L
   if($Values[$rule[0]] -notmatch '^[1-9][0-9]{0,5}$' -or -not [long]::TryParse($Values[$rule[0]],[ref]$number) -or $number -lt $rule[1] -or $number -gt $rule[2]){throw 'SPEECH_RELEASE_CONFIG_INVALID'}
  }
 }
 foreach($rule in @(@('SPEECH_STT_MODEL_LABEL','^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,127}$'),@('SPEECH_TTS_VOICE','^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$'),@('SPEECH_STT_AUTH_TOKEN','^[\x21-\x7e]{1,2048}$'),@('SPEECH_TTS_AUTH_TOKEN','^[\x21-\x7e]{1,2048}$'))){
  if($Values[$rule[0]] -and $Values[$rule[0]] -cnotmatch $rule[1]){throw 'SPEECH_RELEASE_CONFIG_INVALID'}
 }
 if($Values.SPEECH_ALLOWED_NETWORKS_JSON){
  try{$networks=ConvertFrom-Json -InputObject $Values.SPEECH_ALLOWED_NETWORKS_JSON -NoEnumerate -ErrorAction Stop}catch{throw 'SPEECH_RELEASE_CONFIG_INVALID'}
  if($networks -isnot [Array] -or $networks.Count -gt 32){throw 'SPEECH_RELEASE_CONFIG_INVALID'}
  foreach($network in $networks){if($network -isnot [string] -or $network.Length -gt 64){throw 'SPEECH_RELEASE_CONFIG_INVALID'}}
 }
 $configured=$Values.SPEECH_STT_PROVIDER -ceq 'whispercpp' -or $Values.SPEECH_TTS_PROVIDER -ceq 'piper_http'
 if(-not $configured){return [ordered]@{status='disabled';connectivityVerified=$false;qualityVerified=$false}}
 $configuration=Local (Join-Path $WorkingDirectory 'dist\recruitment\speech\speech-configuration.js')
 $provider=Local (Join-Path $WorkingDirectory 'dist\recruitment\speech\speech-provider.js')
 if(-not(Test-Path -LiteralPath $configuration -PathType Leaf) -or -not(Test-Path -LiteralPath $provider -PathType Leaf)){throw 'SPEECH_RELEASE_MODULE_MISSING'}
 foreach($relative in @('recruitment\speech\speech-configuration.js','recruitment\speech\speech-provider.js','recruitment\speech\speech-http.js','recruitment\speech\audio-wave.js','ai\transport\ollama-network.js','ai\ai-errors.js')){
  $file=Local (Join-Path $WorkingDirectory ('dist\'+$relative))
  if(-not $VerifiedArtifacts.ContainsKey($file) -or -not(Test-Path -LiteralPath $file -PathType Leaf) -or (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash -ne $VerifiedArtifacts[$file]){throw 'SPEECH_RELEASE_ARTIFACT_INTEGRITY_REQUIRED'}
 }
 # Reuse released runtime validation with only the fields needed by the constructors.
 # Credentials have already been checked locally for format.
 $speech=@{}
 foreach($key in @('SPEECH_STT_PROVIDER','SPEECH_TTS_PROVIDER','SPEECH_STT_BASE_URL','SPEECH_TTS_BASE_URL','SPEECH_STT_MODEL_LABEL','SPEECH_TTS_VOICE','SPEECH_REQUEST_TIMEOUT_MS','SPEECH_ALLOWED_NETWORKS_JSON')){
  if($Values.ContainsKey($key)){$speech[$key]=$Values[$key]}
 }
 $validation=@'
try {
 const fs=require('node:fs'),input=fs.readFileSync(0,'utf8');
 if(Buffer.byteLength(input)>262144)throw Error();
 const values=JSON.parse(input),{speechOptions}=require(process.argv[1]),{SpeechProvider}=require(process.argv[2]);
 for(const role of ['stt','tts'])new SpeechProvider(role,speechOptions({get:key=>values[key]},role));
} catch { process.exitCode=1; }
'@
 $inputJson=$speech|ConvertTo-Json -Compress -Depth 4
 if([Text.Encoding]::UTF8.GetByteCount($inputJson) -gt 262144){throw 'SPEECH_RELEASE_CONFIG_INVALID'}
 $start=[Diagnostics.ProcessStartInfo]::new($Node)
 $start.WorkingDirectory=$WorkingDirectory
 $start.UseShellExecute=$false
 $start.CreateNoWindow=$true
 $start.RedirectStandardInput=$true
 $start.RedirectStandardOutput=$true
 $start.RedirectStandardError=$true
 $start.StandardInputEncoding=[Text.UTF8Encoding]::new($false)
 $start.Environment.Clear()
 foreach($key in @('SystemRoot','TEMP','TMP')){
  $value=[Environment]::GetEnvironmentVariable($key,'Process')
  if($value){$start.Environment[$key]=$value}
 }
 foreach($argument in @('--max-old-space-size=64','-e',$validation,$configuration,$provider)){[void]$start.ArgumentList.Add($argument)}
 $process=$null
 try{
  $process=[Diagnostics.Process]::Start($start)
  $stdout=$process.StandardOutput.BaseStream.CopyToAsync([IO.Stream]::Null)
  $stderr=$process.StandardError.BaseStream.CopyToAsync([IO.Stream]::Null)
  $write=$process.StandardInput.WriteAsync($inputJson)
  if(-not $write.Wait(3000)){throw 'Speech configuration input timed out'}
  $process.StandardInput.Close()
  if(-not $process.WaitForExit(5000) -or $process.ExitCode -ne 0){throw 'Speech configuration check failed'}
 }catch{throw 'SPEECH_RELEASE_CONFIG_INVALID'}finally{
  if($process){
   try{if(-not $process.HasExited){$process.Kill($true);[void]$process.WaitForExit(2000)}}finally{$process.Dispose()}
  }
 }
 return [ordered]@{status='configuration_validated';connectivityVerified=$false;qualityVerified=$false}
}
$manifestFile=Local $Manifest
$config=Get-Content -LiteralPath $manifestFile -Raw|ConvertFrom-Json
if($config.schemaVersion -ne 1 -or $config.backendRevision -notmatch '^[a-f0-9]{40}$' -or $config.frontendRevision -notmatch '^[a-f0-9]{40}$'){throw 'Exact paired release revisions are required'}
if(-not $config.services.api -or -not $config.services.web){throw 'A paired API/web release is required'}
if($RequireArtifacts -and @($config.artifacts).Count -eq 0){throw 'Artifact hashes are required for release acceptance'}
$verifiedArtifacts=@{}
foreach($artifact in $config.artifacts){
 if($artifact.sha256 -notmatch '^[a-fA-F0-9]{64}$'){throw 'Invalid artifact hash'}
 $file=Local $artifact.path
 if(-not(Test-Path -LiteralPath $file -PathType Leaf) -or (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash -ne $artifact.sha256){throw 'Artifact integrity mismatch'}
 $verifiedArtifacts[$file]=$artifact.sha256
}
$checked=@()
foreach($name in @('api','web')){
 $service=$config.services.$name
 $workdir=Local $service.workingDirectory;$envFile=Local $service.environmentFile
 if(-not(Test-Path -LiteralPath $workdir -PathType Container) -or -not(Test-Path -LiteralPath $envFile -PathType Leaf)){throw 'Release directory or private environment file is missing'}
 if(-not [IO.Path]::IsPathRooted($service.executable) -or -not(Test-Path -LiteralPath $service.executable -PathType Leaf)){throw 'Existing shared Node executable is required'}
 if([IO.Path]::GetFileNameWithoutExtension($service.executable) -ne 'node'){throw 'API/web services must use the Node runtime'}
 if(@($service.arguments).Count -ne 1){throw 'One Node entrypoint per service is required'}
 $entry=Local $service.arguments[0]
 if(-not $entry.StartsWith($workdir+[IO.Path]::DirectorySeparatorChar,[StringComparison]::OrdinalIgnoreCase) -or -not(Test-Path -LiteralPath $entry -PathType Leaf)){throw 'Build entrypoint must exist within its release directory'}
 $values=EnvironmentValues $envFile
 if($service.environmentSha256 -and ($service.environmentSha256 -notmatch '^[a-f0-9]{64}$' -or (Get-FileHash -LiteralPath $envFile -Algorithm SHA256).Hash -ne $service.environmentSha256)){throw 'PRIVATE_ENVIRONMENT_CHANGED'}
 if($values.NODE_ENV -ne 'production'){throw 'Explicit production environment required'}
 if($values.NODE_TLS_REJECT_UNAUTHORIZED -eq '0'){throw 'TLS certificate verification cannot be disabled'}
 if($values.PROJECT_STORAGE_ROOT -and [IO.Path]::GetFullPath($values.PROJECT_STORAGE_ROOT).TrimEnd([char[]]'\/') -ne $projectRoot){throw 'Service storage root mismatch'}
 if($name -eq 'api'){
  if($values.AI_PROVIDER -ne 'ollama' -or $values.AI_LOCAL_ONLY -ne 'true' -or $values.AI_MOCK_ENABLED -ne 'false' -or $values.BIND_HOST -ne '127.0.0.1'){throw 'Production API requires Ollama local-only, mock disabled and loopback bind'}
  if($values.OPERATIONS_ALERTS_MONITOR_ENABLED -and $values.OPERATIONS_ALERTS_MONITOR_ENABLED -cnotin @('true','false')){throw 'Operational alert monitoring requires an exact true or false value'}
  if($values.OPERATIONS_ALERTS_MONITOR_ENABLED -ceq 'true' -and $values.OPERATIONS_ALERTS_SOURCE_ID -cnotmatch '^[a-z0-9][a-z0-9._:-]{0,63}$'){throw 'Enabled operational alert monitoring requires an explicit valid logical source ID'}
  if($values.LANGSMITH_TRACING -ne 'false' -or $values.LANGCHAIN_TRACING_V2 -ne 'false'){throw 'Unrestricted automatic tracing must be disabled'}
  if(-not $values.DB_NAME -or $values.DB_NAME -match '^VIntern_(E2E|LocalAI|Sandbox|Test)'){throw 'Production database name is required'}
  if($values.DB_ENCRYPT -ne 'true' -or $values.DB_TRUST_SERVER_CERTIFICATE -ne 'false'){throw 'Production SQL requires validated TLS'}
  if(-not $values.OLLAMA_BASE_URL -or -not $values.OLLAMA_MODEL){throw 'Explicit Ollama endpoint and local model are required'}
  $endpoint=[Uri]$values.OLLAMA_BASE_URL
  if($endpoint.UserInfo -or $endpoint.Query -or $endpoint.Fragment -or $endpoint.AbsolutePath -ne '/' -or $endpoint.Scheme -notin @('http','https')){throw 'Invalid Ollama origin'}
  if($values.OLLAMA_BEARER_TOKEN -and $endpoint.Scheme -ne 'https'){throw 'Ollama bearer requires HTTPS'}
  foreach($key in @('OLLAMA_GLOBAL_CONCURRENCY','OLLAMA_MODEL_CONCURRENCY','OLLAMA_FEATURE_CONCURRENCY','OLLAMA_QUEUE_LIMIT','OLLAMA_ADMISSION_TIMEOUT_MS')){if($values[$key] -notmatch '^[1-9][0-9]*$'){throw 'Explicit positive admission limits are required'}}
  $speech=SpeechConfiguration $values $workdir $service.executable $verifiedArtifacts
 }elseif($values.HOSTNAME -ne '127.0.0.1'){throw 'Standalone web must bind loopback'}
 $serviceCheck=[ordered]@{service=$name;entrypointPresent=$true;environmentValidated=$true;secretsIncludedInReport=$false}
 if($name -eq 'api'){$serviceCheck.speech=$speech}
 $checked+= $serviceCheck
}
if(-not $config.buildTimeApiBaseUrl){throw 'Record NEXT_PUBLIC_API_BASE_URL from the qualified web build'}
$publicApi=[Uri]$config.buildTimeApiBaseUrl
if(-not $publicApi.IsAbsoluteUri -or $publicApi.Scheme -ne 'https' -or $publicApi.UserInfo -or $publicApi.Query -or $publicApi.Fragment -or $publicApi.AbsolutePath -ne '/api/v1'){throw 'The qualified frontend build must use the intended HTTPS API /api/v1 origin'}
$result=[ordered]@{status='VERIFIED';scope='Static release pair, paths, environment and optional artifact integrity only; no services installed, no SQL/model/network changes';backendRevision=$config.backendRevision;frontendRevision=$config.frontendRevision;services=$checked;artifactsChecked=@($config.artifacts).Count;buildTimeApiBaseUrl=$config.buildTimeApiBaseUrl;runtimePublicApiOverrideSupported=$false;hardwareVerified=$false;httpsEndpointVerified=$false;sqlConnectionVerified=$false}
Write-Output ($result|ConvertTo-Json -Depth 5 -Compress)
