# Signs Kodare's Windows files with Authenticode (TASK-000132, the Windows launch):
#
#   powershell -File build/windows-sign.ps1 <file>          sign one file and check its signature
#   powershell -File build/windows-sign.ps1 -Rehearse       make and trust a throw-away certificate (a runner only)
#
# Tauri's bundle.windows.signCommand runs it for each program (kodare.exe, kodare-statusline.exe, the two helpers),
# the NSIS plug-ins, the uninstaller and the installer; build/release-windows.sh --sign runs it for the zip's
# programs. KODARE_SIGN chooses how (the owner's choice of certificate, DEC-000058):
#
#   artifact-signing  Microsoft Artifact Signing: signtool with Microsoft's dlib (NuGet Microsoft.ArtifactSigning.Client,
#                     a pinned version and hash, fetched once into KODARE_SIGN_TOOLS) and the account in
#                     KODARE_SIGN_METADATA (a metadata.json: Endpoint, CodeSigningAccountName, CertificateProfileName).
#                     The credential is the Azure CLI's after azure/login with OIDC — no stored secret.
#   certificate       a certificate in CurrentUser\My whose key stays on a token or in a cloud HSM (the vendor's tool
#                     installs it there), chosen by KODARE_SIGN_THUMBPRINT (SHA-1, as signtool names it).
#   rehearse          the throw-away self-signed certificate -Rehearse made: the whole signing path without a real
#                     certificate (signtool, timestamps, Tauri's calls, the installer's own check), as macOS's rehearse.
#
# Every file gets a SHA-256 signature with an RFC 3161 timestamp (KODARE_SIGN_TIMESTAMP, else the route's default),
# then `signtool verify /pa` must accept it. Exits non-zero on any failure: Tauri stops the build.
param(
  [Parameter(Position = 0)][string]$File = "",
  [switch]$Rehearse
)
$ErrorActionPreference = "Stop"
$subject = "CN=Kodare release rehearsal (not trusted)"

# The newest x64 signtool of the Windows SDK.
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
  # Trusted machine-wide (the runner's account is an administrator), so signtool verify /pa and Windows accept it.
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
  "artifact-signing" {
    if (-not $env:KODARE_SIGN_METADATA -or -not (Test-Path $env:KODARE_SIGN_METADATA)) {
      throw "KODARE_SIGN_METADATA names no metadata.json"
    }
    $tools = if ($env:KODARE_SIGN_TOOLS) { $env:KODARE_SIGN_TOOLS } else { Join-Path $env:TEMP "kodare-sign-tools" }
    $dlib = Join-Path $tools "bin\x64\Azure.CodeSigning.Dlib.dll"
    if (-not (Test-Path $dlib)) {
      $version = "1.0.151"
      $sha256 = "35375A4BC4E1102DA729FC3D8D9925F774C3BAAE6B8B7FF6398D948CA9AB0D8A"
      $nupkg = Join-Path $env:TEMP "microsoft.artifactsigning.client.$version.zip"
      Invoke-WebRequest -UseBasicParsing -OutFile $nupkg `
        "https://api.nuget.org/v3-flatcontainer/microsoft.artifactsigning.client/$version/microsoft.artifactsigning.client.$version.nupkg"
      $got = (Get-FileHash -Algorithm SHA256 $nupkg).Hash
      if ($got -ne $sha256) { throw "Microsoft.ArtifactSigning.Client $version has SHA-256 $got, not $sha256" }
      Expand-Archive -Force -Path $nupkg -DestinationPath $tools
    }
    $timestamp = if ($env:KODARE_SIGN_TIMESTAMP) { $env:KODARE_SIGN_TIMESTAMP } else { "http://timestamp.acs.microsoft.com" }
    $signArgs = $common + @("/tr", $timestamp, "/dlib", $dlib, "/dmdf", $env:KODARE_SIGN_METADATA)
  }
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
  default { throw "KODARE_SIGN is '$route': artifact-signing, certificate or rehearse" }
}

# A timestamp server may refuse a request now and then: three tries, as signing tools commonly do.
for ($try = 1; $try -le 3; $try++) {
  & $signtool @signArgs $path
  if ($LASTEXITCODE -eq 0) { break }
  if ($try -eq 3) { throw "signtool sign failed for $path" }
  Start-Sleep -Seconds (5 * $try)
}
& $signtool verify /pa /q $path
if ($LASTEXITCODE -ne 0) { throw "signtool verify refused the signature of $path" }
Write-Output "signed: $path"
