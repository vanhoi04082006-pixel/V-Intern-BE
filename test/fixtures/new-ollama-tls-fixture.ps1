# Ephemeral synthetic test keys only. No X509Store, key persistence, service or network mutation.
$ErrorActionPreference='Stop'
$issuerKey=[Security.Cryptography.RSA]::Create(2048)
$serverKey=[Security.Cryptography.RSA]::Create(2048)
$issuer=$null;$server=$null
try {
 $now=[DateTimeOffset]::UtcNow
 $request=[Security.Cryptography.X509Certificates.CertificateRequest]::new('CN=VIntern Synthetic Qualification CA',$issuerKey,[Security.Cryptography.HashAlgorithmName]::SHA256,[Security.Cryptography.RSASignaturePadding]::Pkcs1)
 $request.CertificateExtensions.Add([Security.Cryptography.X509Certificates.X509BasicConstraintsExtension]::new($true,$false,0,$true))
 $usage=[Security.Cryptography.X509Certificates.X509KeyUsageFlags]::KeyCertSign -bor [Security.Cryptography.X509Certificates.X509KeyUsageFlags]::CrlSign
 $request.CertificateExtensions.Add([Security.Cryptography.X509Certificates.X509KeyUsageExtension]::new($usage,$true))
 $issuer=$request.CreateSelfSigned($now.AddMinutes(-5),$now.AddDays(2))
 $request=[Security.Cryptography.X509Certificates.CertificateRequest]::new('CN=model-fixture',$serverKey,[Security.Cryptography.HashAlgorithmName]::SHA256,[Security.Cryptography.RSASignaturePadding]::Pkcs1)
 $names=[Security.Cryptography.X509Certificates.SubjectAlternativeNameBuilder]::new();$names.AddDnsName('model-fixture')
 $request.CertificateExtensions.Add($names.Build())
 $request.CertificateExtensions.Add([Security.Cryptography.X509Certificates.X509BasicConstraintsExtension]::new($false,$false,0,$true))
 $usage=[Security.Cryptography.X509Certificates.X509KeyUsageFlags]::DigitalSignature -bor [Security.Cryptography.X509Certificates.X509KeyUsageFlags]::KeyEncipherment
 $request.CertificateExtensions.Add([Security.Cryptography.X509Certificates.X509KeyUsageExtension]::new($usage,$true))
 $purposes=[Security.Cryptography.OidCollection]::new();[void]$purposes.Add([Security.Cryptography.Oid]::new('1.3.6.1.5.5.7.3.1'))
 $request.CertificateExtensions.Add([Security.Cryptography.X509Certificates.X509EnhancedKeyUsageExtension]::new($purposes,$true))
 $serial=[Security.Cryptography.RandomNumberGenerator]::GetBytes(16);$serial[0]=1
 $server=$request.Create($issuer,$now.AddMinutes(-5),$now.AddDays(1),$serial)
 @{ca=$issuer.ExportCertificatePem();cert=$server.ExportCertificatePem();key=$serverKey.ExportPkcs8PrivateKeyPem()} | ConvertTo-Json -Compress
} finally {
 if($server){$server.Dispose()};if($issuer){$issuer.Dispose()};$serverKey.Dispose();$issuerKey.Dispose()
}
