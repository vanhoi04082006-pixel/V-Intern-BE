[CmdletBinding()]
param([Parameter(Mandatory)][string]$Manifest,[Parameter(Mandatory)][string]$ManifestHash,[Parameter(Mandatory)][string]$StorageRoot,[Parameter(Mandatory)][string]$Authority,[Parameter(Mandatory)][string]$Installer)
$ErrorActionPreference='Stop'
Set-StrictMode -Version Latest
Import-Module $Authority -Force
$script:passed=0
function Check([bool]$Condition,[string]$Name){if(-not $Condition){throw ('Assertion failed: '+$Name)};$script:passed++}
function Reject([scriptblock]$Action,[string]$Name){$failed=$false;try{& $Action|Out-Null}catch{$failed=$true};Check $failed $Name}
function Copy-Expected($Expected){$copy=[ordered]@{};foreach($key in $Expected.Keys){$copy[$key]=$Expected[$key]};return $copy}
$plan=Get-VInternBackupSchedulePlan -Manifest $Manifest -ExpectedManifestHash $ManifestHash -StorageRoot $StorageRoot
Check ($plan.Expected.principal -eq 'S-1-5-19' -and $plan.Expected.multipleInstances -eq 2) 'Least privilege and no overlapping task'
$preflight=& $Installer -Manifest $Manifest -ExpectedManifestHash $ManifestHash -StorageRoot $StorageRoot|ConvertFrom-Json
Check ($preflight.mode -eq 'preflight' -and -not $preflight.taskInstalled) 'Installer default is read-only preflight'
Reject {Get-VInternBackupSchedulePlan -Manifest $Manifest -ExpectedManifestHash ('0'*64) -StorageRoot $StorageRoot} 'Wrong pinned manifest hash'
$script:observed=$null;$script:creates=0
$driver=@{Read={param($p) return $script:observed};Create={param($p) $script:creates++;$script:observed=Copy-Expected $p.Expected}}
$id=[Guid]::NewGuid()
$result=Register-VInternBackupSchedule -Plan $plan -RequestId $id -Driver $driver
Check ($result.status -eq 'VERIFIED' -and $script:creates -eq 1) 'Injected native create/readback'
$replay=Register-VInternBackupSchedule -Plan $plan -RequestId $id -Driver $driver
Check ($replay.requestId -eq $id.ToString() -and $script:creates -eq 1) 'Exact replay performs no second create'
$script:observed.execute='unrelated.exe'
Reject {Register-VInternBackupSchedule -Plan $plan -RequestId ([Guid]::NewGuid()) -Driver $driver} 'Unrelated task not adopted'
Check ($script:creates -eq 1) 'No overwrite on ownership mismatch'
$script:observed=$null
Reject {Register-VInternBackupSchedule -Plan $plan -RequestId $id -Driver $driver} 'Completed replay missing actual task does not recreate'
$badDriver=@{Read={param($p) return $null};Create={param($p) $script:creates++;throw 'synthetic unknown registration outcome'}}
$unknownId=[Guid]::NewGuid()
Reject {Register-VInternBackupSchedule -Plan $plan -RequestId $unknownId -Driver $badDriver} 'Unknown creation preserved'
$before=$script:creates
Reject {Register-VInternBackupSchedule -Plan $plan -RequestId $unknownId -Driver $badDriver} 'Unknown creation not replayed'
Check ($before -eq $script:creates) 'Unknown replay zero create dispatch'
$missingResultId=[Guid]::NewGuid();$history=Join-Path $plan.Directory 'installation-history'
Write-BackupScheduleRecord (Join-Path $history ($missingResultId.ToString()+'.intent.json')) @{manifestHash=$ManifestHash;status='PROCESSING'}
Reject {Register-VInternBackupSchedule -Plan $plan -RequestId $missingResultId -Driver $driver} 'Interrupted intent requires reconciliation'
$script:observed=Copy-Expected $plan.Expected;$script:observed.intervalTicks++
Reject {Register-VInternBackupSchedule -Plan $plan -RequestId ([Guid]::NewGuid()) -Driver $driver} 'Changed schedule interval rejected'
foreach($change in @(@{endBoundary='2026-01-01T00:00:00Z'},@{repetitionDuration='PT1H'},@{stopAtDurationEnd=$true},@{executionTicks=1},@{randomDelayTicks=1},@{runOnlyIfIdle=$true})){
 $script:observed=Copy-Expected $plan.Expected;foreach($key in $change.Keys){$script:observed[$key]=$change[$key]}
 Reject {Register-VInternBackupSchedule -Plan $plan -RequestId ([Guid]::NewGuid()) -Driver $driver} 'Expired/altered trigger or execution policy rejected'
}
@{status='VERIFIED';passed=$script:passed;failed=0;realTaskRegistrations=0;realTaskExecutions=0;scope='Real native PowerShell contract/preflight/files plus injected Task Scheduler mutation driver'}|ConvertTo-Json -Compress
