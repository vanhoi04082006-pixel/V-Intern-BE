function Assert-VInternOwnedService {
 [CmdletBinding()]
 param(
  [Parameter(Mandatory)][ValidateSet('api','web')][string]$Name,
  [Parameter(Mandatory)]$ObservedService,
  [Parameter(Mandatory)][string]$ExpectedExecutable,
  [Parameter(Mandatory)][string]$ExpectedXml,
  [Parameter(Mandatory)][ValidatePattern('^[a-f0-9]{64}$')][string]$ExpectedWrapperHash,
  [Parameter(Mandatory)][ValidatePattern('^[a-f0-9]{64}$')][string]$ExpectedXmlHash
 )
 $ErrorActionPreference='Stop'
 $id='VIntern-'+$Name
 $image=[string]$ObservedService.PathName
 if($ObservedService.Name -cne $id -or
  (-not [string]::Equals($image,$ExpectedExecutable,[StringComparison]::OrdinalIgnoreCase) -and
   -not [string]::Equals($image,'"'+$ExpectedExecutable+'"',[StringComparison]::OrdinalIgnoreCase))){throw 'FOREIGN_SERVICE_IDENTITY'}
 if(-not(Test-Path -LiteralPath $ExpectedExecutable -PathType Leaf) -or
  (Get-FileHash -LiteralPath $ExpectedExecutable -Algorithm SHA256).Hash -ne $ExpectedWrapperHash){throw 'SERVICE_WRAPPER_CHANGED'}
 if(-not(Test-Path -LiteralPath $ExpectedXml -PathType Leaf) -or
  (Get-Item -LiteralPath $ExpectedXml).Length -gt 65536 -or
  (Get-FileHash -LiteralPath $ExpectedXml -Algorithm SHA256).Hash -ne $ExpectedXmlHash){throw 'SERVICE_CONFIGURATION_CHANGED'}
 $settings=[Xml.XmlReaderSettings]::new()
 $settings.DtdProcessing=[Xml.DtdProcessing]::Prohibit
 $settings.XmlResolver=$null
 $settings.MaxCharactersInDocument=65536
 $reader=$null
 try{
  $reader=[Xml.XmlReader]::Create($ExpectedXml,$settings)
  $document=[Xml.XmlDocument]::new();$document.XmlResolver=$null;$document.Load($reader)
  if($document.service.id -cne $id){throw 'SERVICE_XML_IDENTITY_INVALID'}
 }catch{throw 'SERVICE_XML_IDENTITY_INVALID'}finally{if($reader){$reader.Dispose()}}
 @{status='VERIFIED';service=$id;scope='Exact observed service name/image, pinned binary and generated XML identity only'}|ConvertTo-Json -Compress
}
Export-ModuleMember -Function Assert-VInternOwnedService
