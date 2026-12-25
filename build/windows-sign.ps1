# Signs Kodare's Windows files with Authenticode:
#
#   powershell -File build/windows-sign.ps1 <file>          sign one file and check its signature
#   powershell -File build/windows-sign.ps1 -Rehearse       make and trust a throw-away certificate (a runner only)
#
# Tauri's bundle.windows.signCommand runs it for each program, the NSIS plug-ins, the uninstaller and the installer;
# build/release-windows.sh --sign runs it for the zip's programs. KODARE_SIGN chooses how:
#
#   certificate  the certificate in CurrentUser\My that KODARE_SIGN_THUMBPRINT names (SHA-1, as signtool does); its key
#                stays in SSL.com's eSigner (build/windows-esigner.ps1 loads it).
#   rehearse     the throw-away self-signed certificate -Rehearse made: the whole signing path without a real
#                certificate (signtool, timestamps, Tauri's calls, the installer's own check), as macOS's rehearse.
#
# Every file gets a SHA-256 signature with an RFC 3161 timestamp (KODARE_SIGN_TIMESTAMP, else the route's default),
# then `signtool verify /pa` must accept it. Exits non-zero on any failure: Tauri stops the build.
param(
  [Parameter(Position = 0)][string]$File = "",
  [switch]$Rehearse
)
$ErrorActionPreference = "Stop"
$subject = "CN=Kodare release rehearsal (not trusted)"

function Find-SignTool {
  $onPath = Get-Command signtool.exe -ErrorAction SilentlyContinue
  if ($onPath) { return $onPath.Source }
  $kits = Join-Path ${env:ProgramFiles(x86)} "Windows Kits\10\bin"
  $tool = Get-ChildItem -Path $kits -Filter signtool.exe -Recurse -ErrorAction SilentlyContinue |
    Where-Object { $_.FullName -match '\\x64\\signtool\.exe$' } | Sort-Object FullName | Select-Object -Last 1
  if (-not $tool) { throw "no signtool.exe (Windows SDK) under $kits" }
  return $tool.FullName
}

if ($Rehearse) {
  if (-not $env:GITHUB_ACTIONS) { throw "-Rehearse trusts a self-signed root certificate: on a CI runner only" }
  $cert = New-SelfSignedCertificate -Type CodeSigningCert -Subject $subject -CertStoreLocation Cert:\CurrentUser\My `
    -KeyAlgorithm RSA -KeyLength 3072 -HashAlgorithm SHA256 -NotAfter (Get-Date).AddDays(2)
  # Machine-wide: the runner's account is an administrator, and signtool verify /pa asks there.
  $cer = Join-Path $env:RUNNER_TEMP "kodare-rehearsal.cer"
  Export-Certificate -Cert $cert -FilePath $cer | Out-Null
  Import-Certificate -FilePath $cer -CertStoreLocation Cert:\LocalMachine\Root | Out-Null
  Import-Certificate -FilePath $cer -CertStoreLocation Cert:\LocalMachine\TrustedPublisher | Out-Null
  Write-Output $cert.Thumbprint
  exit 0
}

if (-not $File) { throw "usage: build/windows-sign.ps1 <file> | -Rehearse" }
$path = (Resolve-Path -LiteralPath $File).Path
$signtool = Find-SignTool
$route = $env:KODARE_SIGN
$common = @("sign", "/fd", "SHA256", "/td", "SHA256", "/d", "Kodare", "/du", "https://kodare.app")
switch ($route) {
  "certificate" {
    if ($env:KODARE_SIGN_THUMBPRINT -notmatch '^[0-9A-Fa-f]{40}$') { throw "KODARE_SIGN_THUMBPRINT is no SHA-1 thumbprint" }
    $timestamp = if ($env:KODARE_SIGN_TIMESTAMP) { $env:KODARE_SIGN_TIMESTAMP } else { "http://timestamp.digicert.com" }
    $signArgs = $common + @("/tr", $timestamp, "/s", "My", "/sha1", $env:KODARE_SIGN_THUMBPRINT)
  }
  "rehearse" {
    $cert = Get-ChildItem Cert:\CurrentUser\My | Where-Object { $_.Subject -eq $subject } | Select-Object -First 1
    if (-not $cert) { throw "no rehearsal certificate: run build/windows-sign.ps1 -Rehearse first" }
    $timestamp = if ($env:KODARE_SIGN_TIMESTAMP) { $env:KODARE_SIGN_TIMESTAMP } else { "http://timestamp.digicert.com" }
    $signArgs = $common + @("/tr", $timestamp, "/s", "My", "/sha1", $cert.Thumbprint)
  }
  default { throw "KODARE_SIGN is '$route': certificate or rehearse" }
}

# A timestamp server may refuse a request now and then.
for ($try = 1; $try -le 3; $try++) {
  & $signtool @signArgs $path
  if ($LASTEXITCODE -eq 0) { break }
  if ($try -eq 3) { throw "signtool sign failed for $path" }
  Start-Sleep -Seconds (5 * $try)
}
& $signtool verify /pa /q $path
if ($LASTEXITCODE -ne 0) { throw "signtool verify refused the signature of $path" }
Write-Output "signed: $path"
