# Installs an unsigned Kodare with its NSIS installer, starts it and reports what came up (TASK-000132, the Windows
# study):
#
#   powershell -File build/windows-smoke.ps1 -Setup <setup.exe> -Out <dir> [-Project <folder>] [-Seconds 45] [-Signed]
#
# The Windows workflow runs it on the runner's desktop session. No WebDriver run here (E2E on Windows is a later step),
# so it checks from outside, with the project trusted first so its terminals start: the installer ran silently (per
# user, no administrator), Kodare still runs after -Seconds with a visible main window, its terminals' shells run as its
# descendants (and Claude Code, when `claude` is on the PATH), and it leaves in -Out a screenshot (screen.png), the
# process tree (processes.txt), the installed files (installed.txt), its window titles and its log.
# With -Signed the installer, the uninstaller and the installed programs must carry a signature Windows accepts
# (Get-AuthenticodeSignature: Valid), listed in signatures.txt.
# Exits 1 when the installer failed, Kodare ended early, showed no window or started no shell.
param(
  [Parameter(Mandatory = $true)][string]$Setup,
  [Parameter(Mandatory = $true)][string]$Out,
  [string]$Project = "",
  [int]$Seconds = 45,
  [switch]$Signed
)
$ErrorActionPreference = "Stop"
New-Item -ItemType Directory -Force -Path $Out | Out-Null
$status = 0
# Kodare's folders are the same dot folders as on Linux, under the user's profile (kodare_core::xdg::home).
$homeDir = if ($env:HOME) { $env:HOME } else { $env:USERPROFILE }

# The installer, silently: NSIS's /S. Per-user mode installs into %LOCALAPPDATA%\Kodare.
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
foreach ($helper in "kodare-statusline.exe", "kodare-decision.exe", "kodare-task.exe") {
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

# Kodare's own trust record for the project, as its "Trust and start" writes it (project-trust.json: the project's UUID
# at its canonical root), so the terminals start; the UUID is the project's .kodare/project.json, written when missing.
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

# Its windows: a main window with a title (the WebView2 page loaded far enough to set it).
$windows = Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.ProcessName -like "kodare*" } |
  Select-Object Id, ProcessName, MainWindowTitle
$windows | Format-Table -AutoSize | Out-String | Set-Content (Join-Path $Out "windows.txt")
Get-Content (Join-Path $Out "windows.txt")
if ($running -and -not $windows) { Write-Output "::error::Kodare shows no window"; $status = 1 }

# The screen.
try {
  Add-Type -AssemblyName System.Windows.Forms, System.Drawing
  $bounds = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
  $bitmap = New-Object System.Drawing.Bitmap $bounds.Width, $bounds.Height
  $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
  $graphics.CopyFromScreen($bounds.Location, [System.Drawing.Point]::Empty, $bounds.Size)
  $bitmap.Save((Join-Path $Out "screen.png"), [System.Drawing.Imaging.ImageFormat]::Png)
} catch { Write-Output "::warning::no screenshot ($_)" }

# Kodare and everything it started (pid, ppid, command line), from one snapshot of the process table.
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
exit $status
