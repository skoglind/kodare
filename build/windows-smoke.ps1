# Installs an unsigned Kodare with its NSIS installer, starts it and reports what came up:
#
#   powershell -File build/windows-smoke.ps1 -Setup <setup.exe> -Out <dir> [-Project <folder>] [-Seconds 45] [-Signed]
#
# Only where CI is set: it installs over the Kodare that is there, uninstalls it, and replaces the account's list of
# trusted projects.
# It checks from outside, without WebDriver, with the project trusted first so its terminals start: the installer ran
# silently (per user, no administrator), Kodare still runs after -Seconds with a visible main window, its terminals'
# shells run as its descendants (and Claude Code, when `claude` is on the PATH), and it leaves in -Out a screenshot
# (screen.png), the process tree (processes.txt), the installed files (installed.txt), its window titles and its log.
# Then it installs once more, as an update, and uninstalls, both while a `kodare-decision wait` runs from the installed
# folder, and nothing of that folder may be left.
# With -Signed the installer, the uninstaller and the installed programs must carry a signature Windows accepts
# (Get-AuthenticodeSignature: Valid), listed in signatures.txt.
# Exits 1 when the installer failed, Kodare ended early, showed no window or started no shell, or an update or the
# uninstaller failed.
param(
  [Parameter(Mandatory = $true)][string]$Setup,
  [Parameter(Mandatory = $true)][string]$Out,
  [string]$Project = "",
  [int]$Seconds = 45,
  [switch]$Signed
)
$ErrorActionPreference = "Stop"
if (-not $env:CI) { Write-Output "only on a CI runner: it replaces your Kodare and your list of trusted projects"; exit 2 }
New-Item -ItemType Directory -Force -Path $Out | Out-Null
$status = 0
# The same dot folders as on Linux, under the user's profile (kodare_core::xdg::home).
$homeDir = if ($env:HOME) { $env:HOME } else { $env:USERPROFILE }

# NSIS's /S. Per-user mode installs into %LOCALAPPDATA%\Kodare.
$p = Start-Process -FilePath $Setup -ArgumentList "/S" -Wait -PassThru
if ($p.ExitCode -ne 0) { Write-Output "::error::the installer exited with $($p.ExitCode)"; exit 1 }
$dir = Join-Path $env:LOCALAPPDATA "Kodare"
$exe = Join-Path $dir "kodare.exe"
if (-not (Test-Path $exe)) {
  Write-Output "::error::no $exe after the installer"
  Get-ChildItem -Recurse $env:LOCALAPPDATA -Filter kodare*.exe -ErrorAction SilentlyContinue | Select-Object FullName
  exit 1
}
Get-ChildItem -Recurse $dir | Select-Object FullName, Length | Format-Table -AutoSize | Out-String -Width 300 |
  Set-Content (Join-Path $Out "installed.txt")
Get-Content (Join-Path $Out "installed.txt")
foreach ($helper in "kodare-statusline.exe", "kodare-service.exe", "kodare-decision.exe", "kodare-task.exe") {
  if (-not (Test-Path (Join-Path $dir $helper))) { Write-Output "::error::the installer left out $helper"; $status = 1 }
}
& $exe --version | Tee-Object -FilePath (Join-Path $Out "version.txt")
if ($Signed) {
  $files = @((Resolve-Path $Setup).Path) + @(Get-ChildItem $dir -Filter *.exe -Recurse | ForEach-Object { $_.FullName })
  $sigs = $files | ForEach-Object { Get-AuthenticodeSignature -LiteralPath $_ } |
    Select-Object @{ n = "File"; e = { Split-Path -Leaf $_.Path } }, Status, @{ n = "Signer"; e = { $_.SignerCertificate.Subject } },
      @{ n = "Timestamp"; e = { [bool]$_.TimeStamperCertificate } }
  $sigs | Format-Table -AutoSize | Out-String -Width 300 | Set-Content (Join-Path $Out "signatures.txt")
  Get-Content (Join-Path $Out "signatures.txt")
  foreach ($sig in $sigs) {
    if ($sig.Status -ne "Valid") { Write-Output "::error::$($sig.File) is not signed ($($sig.Status))"; $status = 1 }
    elseif (-not $sig.Timestamp) { Write-Output "::error::$($sig.File) has no timestamp"; $status = 1 }
  }
}

# Kodare's own trust record, as its "Trust" writes it (the project's UUID at its canonical
# root), so the terminals start. The UUID is in .kodare/project.json, written here when missing.
if ($Project) {
  $root = (Resolve-Path $Project).Path
  $kodareDir = Join-Path $root ".kodare"
  New-Item -ItemType Directory -Force -Path $kodareDir | Out-Null
  $projectFile = Join-Path $kodareDir "project.json"
  if (-not (Test-Path $projectFile)) {
    @{ version = 1; projectId = [guid]::NewGuid().ToString() } | ConvertTo-Json -Compress |
      Set-Content -Encoding ascii $projectFile
  }
  $id = (Get-Content $projectFile -Raw | ConvertFrom-Json).projectId
  $cfg = Join-Path $homeDir ".config\kodare"
  New-Item -ItemType Directory -Force -Path $cfg | Out-Null
  @{ version = 1; projects = @(@{ projectId = $id; root = $root }) } | ConvertTo-Json -Compress -Depth 4 |
    Set-Content -Encoding ascii (Join-Path $cfg "project-trust.json")
  Write-Output "Trusted $root ($id)"
}

Write-Output "Starting $exe $Project for $Seconds s"
$startArgs = @{ FilePath = $exe; PassThru = $true; RedirectStandardOutput = (Join-Path $Out "stdout.txt");
  RedirectStandardError = (Join-Path $Out "stderr.txt") }
if ($Project) { $startArgs.ArgumentList = @($root) }
$kodare = Start-Process @startArgs
Start-Sleep -Seconds $Seconds

$running = Get-Process -Id $kodare.Id -ErrorAction SilentlyContinue
if ($running) { Write-Output "Kodare (pid $($kodare.Id)) still runs after $Seconds s" }
else { Write-Output "::error::Kodare ended within $Seconds s (exit $($kodare.ExitCode))"; $status = 1 }

# A main window with a title: the WebView2 page loaded far enough to set it.
$windows = Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.ProcessName -like "kodare*" } |
  Select-Object Id, ProcessName, MainWindowTitle
$windows | Format-Table -AutoSize | Out-String | Set-Content (Join-Path $Out "windows.txt")
Get-Content (Join-Path $Out "windows.txt")
if ($running -and -not $windows) { Write-Output "::error::Kodare shows no window"; $status = 1 }

try {
  Add-Type -AssemblyName System.Windows.Forms, System.Drawing
  $bounds = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
  $bitmap = New-Object System.Drawing.Bitmap $bounds.Width, $bounds.Height
  $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
  $graphics.CopyFromScreen($bounds.Location, [System.Drawing.Point]::Empty, $bounds.Size)
  $bitmap.Save((Join-Path $Out "screen.png"), [System.Drawing.Imaging.ImageFormat]::Png)
} catch { Write-Output "::warning::no screenshot ($_)" }

# From one snapshot of the process table.
$all = Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId, Name, CommandLine
$keep = @{ [uint32]$kodare.Id = $true }
do {
  $added = $false
  foreach ($proc in $all) {
    if (-not $keep.ContainsKey($proc.ProcessId) -and $keep.ContainsKey($proc.ParentProcessId)) {
      $keep[$proc.ProcessId] = $true; $added = $true
    }
  }
} while ($added)
$tree = $all | Where-Object { $keep.ContainsKey($_.ProcessId) }
$tree | Format-Table -AutoSize -Wrap | Out-String -Width 400 | Set-Content (Join-Path $Out "processes.txt")
Get-Content (Join-Path $Out "processes.txt")
$shells = @($tree | Where-Object { $_.Name -match '^(pwsh|powershell|cmd|bash)\.exe$' }).Count
Write-Output "Shells under Kodare: $shells"
if ($shells -lt 1) { Write-Output "::error::Kodare started no terminal shell"; $status = 1 }
if (Get-Command claude -ErrorAction SilentlyContinue) {
  if ($tree | Where-Object { $_.Name -like "claude*" -or $_.CommandLine -match 'claude' }) {
    Write-Output "Claude Code runs under Kodare"
  } else { Write-Output "::warning::claude is on the PATH but does not run under Kodare" }
}

if ($running) {
  Stop-Process -Id $kodare.Id -ErrorAction SilentlyContinue
  Start-Sleep -Seconds 5
  foreach ($proc in $tree) { Stop-Process -Id $proc.ProcessId -Force -ErrorAction SilentlyContinue }
}
$log = Join-Path $homeDir ".local\state\kodare\kodare.log"
if (Test-Path $log) { Copy-Item $log (Join-Path $Out "kodare.log") }

# An update and an uninstall while one of the commands waits, as it does for an answer in a terminal.
$asked = Join-Path $Out "asked"
New-Item -ItemType Directory -Force -Path $asked | Out-Null
$cli = Join-Path $dir "kodare-decision.exe"
$draft = Join-Path $Out "draft.yaml"
@"
schema_version: 1
category: other
title: Which one?
priority: normal
blocking: []
context:
  description: The smoke test asks.
  why_human_input: Nobody answers.
  impact: None.
questions:
  - id: which
    header: Which
    prompt: Which one?
    type: single
    options:
      - id: a
        label: A
        description: The first.
      - id: b
        label: B
        description: The second.
recommendation:
  - question_id: which
    option_ids: [a]
    rationale: The first.
"@ | Set-Content -Encoding ascii $draft
$new = & $cli --dir $asked new $draft
Write-Output $new
$id = [regex]::Match("$new", "DEC-\d{6}").Value
$waitArgs = "--dir `"$asked`" wait $id"
function Start-Waiting {
  $w = Start-Process -FilePath $cli -ArgumentList $waitArgs -PassThru -WindowStyle Hidden
  Start-Sleep -Seconds 3
  if ($w.HasExited) { Write-Output "::error::kodare-decision wait did not wait (exit $($w.ExitCode))"; $script:status = 1 }
}
Start-Waiting
$p = Start-Process -FilePath $Setup -ArgumentList "/S" -Wait -PassThru
if ($p.ExitCode -ne 0) { Write-Output "::error::the update exited with $($p.ExitCode)"; $status = 1 }
if (Get-Process -Name kodare-decision -ErrorAction SilentlyContinue) {
  Write-Output "::error::the update left kodare-decision running"; $status = 1
}
& $exe --version
Start-Waiting
# It copies itself away and goes on from there, so -Wait would not wait for it; _?= keeps it here, and then it cannot
# remove itself.
$p = Start-Process -FilePath (Join-Path $dir "uninstall.exe") -ArgumentList "/S _?=$dir" -Wait -PassThru
if ($p.ExitCode -ne 0) { Write-Output "::error::the uninstaller exited with $($p.ExitCode)"; $status = 1 }
$left = @(Get-ChildItem -Recurse -Force $dir -ErrorAction SilentlyContinue | Where-Object { $_.Name -ne "uninstall.exe" })
if ($left) { Write-Output "::error::the uninstaller left $($left.FullName -join ', ')"; $status = 1 }
else { Write-Output "Updated and uninstalled while kodare-decision waited" }
exit $status
