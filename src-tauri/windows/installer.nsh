; What the installer and the uninstaller do beside Tauri's own (tauri.windows.conf.json, installerHooks).

; Ends Kodare's small programs (kodare-statusline, a waiting kodare-decision), which hold their files open. Kodare itself
; first, with Tauri's question: else it would start them again. Only programs that run from Kodare's own two folders. The
; folders reach PowerShell as variables: a user's name may hold a quote. The 64-bit PowerShell (Sysnative): the installer
; is a 32-bit program, and a 32-bit PowerShell is told no 64-bit program's folder.
!macro EndKodarePrograms
  !insertmacro CheckIfAppIsRunning "$INSTDIR\${MAINBINARYNAME}.exe" "${PRODUCTNAME}"
  System::Call 'kernel32::SetEnvironmentVariable(w "KODARE_INSTALLED", w "$INSTDIR")'
  System::Call 'kernel32::SetEnvironmentVariable(w "KODARE_RUNTIME", w "$LOCALAPPDATA\app.kodare.Kodare\runtime")'
  nsExec::Exec `"$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -Command "$$own = $$env:KODARE_INSTALLED, $$env:KODARE_RUNTIME, ($$env:LOCALAPPDATA + '\Kodare\runtime') | ForEach-Object { $$_.TrimEnd('\') + '\' }; Get-Process -Name kodare-* -ErrorAction SilentlyContinue | Where-Object { $$at = $$_.Path; $$at -and ($$own | Where-Object { $$at.StartsWith($$_, [StringComparison]::OrdinalIgnoreCase) }) } | ForEach-Object { Stop-Process -InputObject $$_ -Force; [void]$$_.WaitForExit(5000) }"`
  Pop $0
!macroend

!macro NSIS_HOOK_PREINSTALL
  !insertmacro EndKodarePrograms
  ; Up to 26.4.1101 the runtime folder lay in the folder the installer fills. It has the copies of saved files.
  CreateDirectory "$LOCALAPPDATA\app.kodare.Kodare"
  Rename "$LOCALAPPDATA\Kodare\runtime" "$LOCALAPPDATA\app.kodare.Kodare\runtime"
  RMDir /r "$LOCALAPPDATA\Kodare\runtime"
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  !insertmacro EndKodarePrograms
  RMDir /r "$LOCALAPPDATA\Kodare\runtime"
!macroend
