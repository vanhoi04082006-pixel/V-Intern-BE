Set-StrictMode -Version Latest
$ErrorActionPreference='Stop'

function Get-VInternSqlBackupBudget {
 [CmdletBinding()]
 param([Parameter(Mandatory)][long]$SourceBytes,[Parameter(Mandatory)][long]$AvailableBytes,[long]$MinimumRemainingBytes=1073741824,[long]$MaximumSourceBytes=1099511627776)
 if($SourceBytes -le 0 -or $AvailableBytes -lt 0 -or $MinimumRemainingBytes -lt 536870912 -or $MaximumSourceBytes -lt 1){throw 'INVALID_SQL_BACKUP_BUDGET'}
 if($SourceBytes -gt $MaximumSourceBytes){throw 'SAFE_STOP_SQL_BACKUP_SOURCE_BUDGET'}
 # Decimal prevents signed64-bit overflow when adding a reserve to a source counter.
 $required=[decimal]$SourceBytes+[decimal]$MinimumRemainingBytes
 if($required -gt [decimal]$AvailableBytes){throw 'SAFE_STOP_SQL_BACKUP_DISK_BUDGET'}
 return [ordered]@{sourceAllocatedBytes=$SourceBytes;requiredAvailableBytes=[long]$required;minimumRemainingBytes=$MinimumRemainingBytes;maximumSourceBytes=$MaximumSourceBytes}
}

Export-ModuleMember -Function Get-VInternSqlBackupBudget
