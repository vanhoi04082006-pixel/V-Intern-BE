[CmdletBinding()]
param([Parameter(Mandatory)][string]$ApiUrl,[Parameter(Mandatory)][string]$WebUrl,[ValidateRange(1,10)][int]$Attempts=5,[ValidateRange(1,5)][int]$TimeoutSeconds=3,[ValidateRange(0,5)][int]$RetryDelaySeconds=1,[ValidateRange(1,60)][int]$BudgetSeconds=45)
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Net.Http
foreach($value in @($ApiUrl,$WebUrl)){
 $uri=[Uri]$value
 if(-not $uri.IsAbsoluteUri -or $uri.Scheme -notin @('http','https') -or $uri.Host -notin @('127.0.0.1','localhost','[::1]','::1') -or $uri.UserInfo -or $uri.Query -or $uri.Fragment){throw 'Health checks require explicit loopback HTTP(S) URLs without credentials or redirects'}
}
$began=[DateTime]::UtcNow;$deadline=$began.AddSeconds($BudgetSeconds);$observations=@();$success=$false
function Read-Endpoint([string]$url){
 $remaining=($deadline-[DateTime]::UtcNow).TotalMilliseconds
 if($remaining -le 0){return @{status=$null;code='HEALTH_BUDGET_EXHAUSTED';body=$null}}
 $handler=[Net.Http.HttpClientHandler]::new();$handler.AllowAutoRedirect=$false;$handler.UseDefaultCredentials=$false;$handler.UseCookies=$false;$handler.UseProxy=$false
 $client=[Net.Http.HttpClient]::new($handler);$client.Timeout=[TimeSpan]::FromSeconds($TimeoutSeconds)
 $cancel=[Threading.CancellationTokenSource]::new();$cancel.CancelAfter([int][Math]::Min($remaining,$TimeoutSeconds*1000))
 $response=$null;$stream=$null
 try{
  $response=$client.GetAsync($url,[Net.Http.HttpCompletionOption]::ResponseHeadersRead,$cancel.Token).GetAwaiter().GetResult();$status=[int]$response.StatusCode
  if($status -ge 300 -and $status -lt 400){return @{status=$status;code='HEALTH_REDIRECT_REFUSED';body=$null}}
  if($status -ne 200){return @{status=$status;code='HEALTH_HTTP_FAILURE';body=$null}}
  $stream=$response.Content.ReadAsStreamAsync().GetAwaiter().GetResult();$buffer=New-Object byte[] 4096;$memory=[IO.MemoryStream]::new()
  try{
   while(($count=$stream.ReadAsync($buffer,0,$buffer.Length,$cancel.Token).GetAwaiter().GetResult()) -gt 0){if($memory.Length+$count -gt 65536){return @{status=$status;code='HEALTH_RESPONSE_TOO_LARGE';body=$null}};$memory.Write($buffer,0,$count)}
   return @{status=$status;code=$null;body=[Text.Encoding]::UTF8.GetString($memory.ToArray())}
  }finally{$memory.Dispose()}
 }catch{return @{status=$null;code='HEALTH_ENDPOINT_UNAVAILABLE';body=$null}}
 finally{if($stream){$stream.Dispose()};if($response){$response.Dispose()};$cancel.Dispose();$client.Dispose();$handler.Dispose()}
}
for($attempt=1;$attempt -le $Attempts -and [DateTime]::UtcNow -lt $deadline;$attempt++){
 $api=Read-Endpoint $ApiUrl;$web=Read-Endpoint $WebUrl;$apiReady=$false
 if(-not $api.code){
  try{
   $body=$api.body|ConvertFrom-Json
   $apiReady=$body.status -is [string] -and $body.status -ceq 'ok' -and
    $body.checks.backend -ceq 'ok' -and $body.checks.database -ceq 'ok' -and
    $body.checks.aiProvider -ceq 'ollama' -and $body.checks.aiSimulation -is [bool] -and -not $body.checks.aiSimulation
   if(-not $apiReady){$api.code='HEALTH_API_CONTRACT_FAILED'}
  }catch{$api.code='HEALTH_API_CONTRACT_FAILED'}
 }
 $observations+=@{attempt=$attempt;apiStatus=$api.status;apiErrorCode=$api.code;webStatus=$web.status;webErrorCode=$web.code;elapsedMs=[int]([DateTime]::UtcNow-$began).TotalMilliseconds}
 if($apiReady -and -not $web.code){$success=$true;break}
 if($RetryDelaySeconds -gt 0 -and $attempt -lt $Attempts -and [DateTime]::UtcNow.AddSeconds($RetryDelaySeconds) -lt $deadline){Start-Sleep -Seconds $RetryDelaySeconds}
}
@{status=if($success){'VERIFIED'}else{'FAILED'};scope='Loopback HTTP API/Web readiness and reported SQL/configuration contract only; no inference or external integration call';attempts=$observations;elapsedMs=[int]([DateTime]::UtcNow-$began).TotalMilliseconds;ollamaRuntimeVerified=$false;httpsEdgeVerified=$false;productionAcceptance='NOT VERIFIED'}|ConvertTo-Json -Depth 5 -Compress|Write-Output
if(-not $success){exit 1}
