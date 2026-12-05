# Makes an SSL.com code-signing certificate held in SSL.com's eSigner cloud HSM usable for signtool on a Windows CI
# runner, through SSL.com's eSigner CKA (TASK-000132, DEC-000058: the owner signs as an individual, so an
# Individual Validated certificate on eSigner; Microsoft Artifact Signing takes no individuals in the EU):
#
#   pwsh build/windows-esigner.ps1 load      install eSigner CKA, log in, load the certificate into Cert:\CurrentUser\My
#                                            and write KODARE_SIGN_THUMBPRINT to GITHUB_ENV (build/windows-sign.ps1's
#                                            `certificate` route then signs with it)
#   pwsh build/windows-esigner.ps1 unload    unload it again (the workflow's last step, always)
#
# load reads ES_USERNAME, ES_PASSWORD and ES_TOTP_SECRET (the eSigner account and its TOTP secret: secrets of the
# environment `release`, never printed). eSigner CKA is SSL.com's release from GitHub, pinned by version and SHA-256.
# Steps from SSL.com's "How to integrate eSigner CKA with CI/CD tools" (updated 2026-01-16).
param([Parameter(Mandatory = $true)][ValidateSet("load", "unload")][string]$Action)
$ErrorActionPreference = "Stop"
$version = "1.1.2"
$sha256 = "071CA52986795E7A00DFBD87CC5818D03AF74DAAC32DFE32AFD4171B676C4D13"
$base = if ($env:RUNNER_TEMP) { $env:RUNNER_TEMP } else { $env:TEMP }
$dir = Join-Path $base "esigner-cka"
$tool = Join-Path $dir "eSignerCKATool.exe"

if ($Action -eq "unload") {
  if (Test-Path $tool) { & $tool unload | Out-Null }
  Remove-Item -Force -ErrorAction SilentlyContinue (Join-Path $dir "master.key")
  exit 0
}

foreach ($name in "ES_USERNAME", "ES_PASSWORD", "ES_TOTP_SECRET") {
  if (-not [Environment]::GetEnvironmentVariable($name)) { throw "$name is not set (a secret of the environment release)" }
}
$zip = Join-Path $base "esigner-cka-$version.zip"
Invoke-WebRequest -UseBasicParsing -OutFile $zip `
  "https://github.com/SSLcom/eSignerCKA/releases/download/v$version/SSL.COM-eSigner-CKA_$version.zip"
$got = (Get-FileHash -Algorithm SHA256 $zip).Hash
if ($got -ne $sha256) { throw "eSigner CKA $version has SHA-256 $got, not $sha256" }
$unpacked = Join-Path $base "esigner-cka-setup"
Expand-Archive -Force -Path $zip -DestinationPath $unpacked
$installer = Get-ChildItem -Path $unpacked -Recurse -Filter *.exe | Select-Object -First 1
if (-not $installer) { throw "no installer in eSigner CKA $version" }
Start-Process -Wait -FilePath $installer.FullName -ArgumentList "/CURRENTUSER", "/VERYSILENT", "/SUPPRESSMSGBOXES", "/DIR=`"$dir`""
if (-not (Test-Path $tool)) { throw "eSigner CKA did not install $tool" }

& $tool config -mode product -user $env:ES_USERNAME -pass $env:ES_PASSWORD -totp $env:ES_TOTP_SECRET `
  -key (Join-Path $dir "master.key") -r | Out-Null
if ($LASTEXITCODE -ne 0) { throw "eSignerCKATool config failed (exit $LASTEXITCODE)" }
& $tool unload | Out-Null
& $tool load | Out-Null
if ($LASTEXITCODE -ne 0) { throw "eSignerCKATool load failed (exit $LASTEXITCODE)" }

$cert = Get-ChildItem Cert:\CurrentUser\My -CodeSigningCert | Where-Object { $_.NotAfter -gt (Get-Date) } |
  Sort-Object NotAfter -Descending | Select-Object -First 1
if (-not $cert) { throw "eSigner CKA loaded no valid code-signing certificate" }
Write-Output "Code-signing certificate: $($cert.Subject), valid until $($cert.NotAfter.ToString('yyyy-MM-dd'))"
if ($env:GITHUB_ENV) { Add-Content $env:GITHUB_ENV "KODARE_SIGN_THUMBPRINT=$($cert.Thumbprint)" }
