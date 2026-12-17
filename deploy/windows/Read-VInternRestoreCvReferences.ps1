[CmdletBinding()]
param(
 [Parameter(Mandatory)][ValidatePattern('^(\.|localhost)(\\[A-Za-z0-9_]+)?$')][string]$ServerInstance,
 [Parameter(Mandatory)][ValidatePattern('^VIntern_RestoreTest_[0-9]{10,17}_[0-9]{1,6}$')][string]$Database,
 [ValidatePattern('^$|^[AI]\|[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}\|[0-9]{10}$')][string]$After='',
 [ValidateRange(1,500)][int]$Take=250,
 [switch]$TrustServerCertificate
)
$ErrorActionPreference='Stop'
$connection=$null;$command=$null;$reader=$null
try {
 $builder=[System.Data.SqlClient.SqlConnectionStringBuilder]::new()
 # Use canonical SQL keywords: PowerShell adapts this builder as a dictionary.
 # An alias must not redirect a local-looking instance to a remote host.
 $builder['Data Source']='lpc:'+$ServerInstance;$builder['Initial Catalog']=$Database
 $builder['Integrated Security']=$true;$builder['Encrypt']=$true;$builder['TrustServerCertificate']=$TrustServerCertificate.IsPresent
 $builder['Pooling']=$false;$builder['Connect Timeout']=5;$builder['Application Name']='VIntern-Isolated-Cv-Restore-Check'
 $connection=[System.Data.SqlClient.SqlConnection]::new($builder.ConnectionString);$connection.Open()
 $command=$connection.CreateCommand();$command.CommandTimeout=5
 $command.CommandText="SELECT CONVERT(nvarchar(128),SERVERPROPERTY('ComputerNamePhysicalNetBIOS')),is_read_only,COL_LENGTH('dbo.interview_admissions','cvFileSha256') FROM sys.databases WHERE database_id=DB_ID();"
 $reader=$command.ExecuteReader()
 if(-not $reader.Read() -or -not [string]::Equals($reader.GetString(0),[Environment]::MachineName,[StringComparison]::OrdinalIgnoreCase)){throw 'ISOLATED_CV_LOCAL_SQL_REQUIRED'}
 if(-not $reader.GetBoolean(1)){throw 'ISOLATED_CV_DATABASE_NOT_READ_ONLY'}
 $hasSnapshotHash=-not $reader.IsDBNull(2)
 $reader.Dispose();$reader=$null
 # Fixed SELECT-only projection. No names, emails, payloads, arbitrary SQL or primary targets.
 $command.CommandText=@'
SET NOCOUNT ON;
WITH refs AS (
 SELECT 'A|'+LOWER(CONVERT(char(36),id))+'|0000000000' refKey,
 LOWER(CONVERT(char(36),fileId)) fileId,LOWER(fileSha256) sha256
 FROM dbo.cv_applications WHERE fileId IS NOT NULL
 UNION ALL
 SELECT 'I|'+LOWER(CONVERT(char(36),i.bookingId))+'|'+RIGHT('0000000000'+CONVERT(varchar(10),i.bookingVersion),10),
 LOWER(CONVERT(char(36),i.cvFileId)),
 /*ADMITTED_HASH*/
 FROM dbo.interview_admissions i LEFT JOIN dbo.cv_applications a ON a.id=i.applicationId
 WHERE i.cvFileId IS NOT NULL
)
SELECT TOP (@take) refKey,fileId,sha256 FROM refs
WHERE refKey COLLATE Latin1_General_100_BIN2 > @after COLLATE Latin1_General_100_BIN2
ORDER BY refKey COLLATE Latin1_General_100_BIN2;
'@
 # Both alternatives are fixed source text, preserving support for older backups.
 $hashExpression='CASE WHEN a.fileId=i.cvFileId THEN LOWER(a.fileSha256) ELSE NULL END'
 if($hasSnapshotHash){$hashExpression='COALESCE(LOWER(i.cvFileSha256),'+$hashExpression+')'}
 $command.CommandText=$command.CommandText.Replace('/*ADMITTED_HASH*/',$hashExpression)
 [void]$command.Parameters.Add('@take',[System.Data.SqlDbType]::Int);$command.Parameters['@take'].Value=$Take
 [void]$command.Parameters.Add('@after',[System.Data.SqlDbType]::VarChar,50);$command.Parameters['@after'].Value=$After
 $reader=$command.ExecuteReader();$rows=[Collections.Generic.List[object]]::new()
 while($reader.Read()){
  if($rows.Count -ge $Take){throw 'REFERENCE_PAGE_LIMIT'}
  $rows.Add([ordered]@{refKey=$reader.GetString(0);fileId=$reader.GetString(1);sha256=$(if($reader.IsDBNull(2)){$null}else{$reader.GetString(2)})})
 }
 ConvertTo-Json -InputObject @($rows.ToArray()) -Depth 3 -Compress
} catch {
 [Console]::Error.WriteLine('ISOLATED_CV_REFERENCE_READ_FAILED');exit 1
} finally {
 if($null -ne $reader){$reader.Dispose()};if($null -ne $command){$command.Dispose()};if($null -ne $connection){$connection.Dispose()}
}
