!macro customCheckAppRunning
  # Best-effort close running app without blocking installation.
  # Avoid FIND_PROCESS macro here because it relies on System.dll calls that
  # can crash on some Windows hosts before installer UI appears.
  DetailPrint `Closing running "${PRODUCT_NAME}" if present...`
  # WMIC is best-effort only; explicit taskkill calls below are the primary path.
  nsExec::ExecToLog `%SYSTEMROOT%\System32\wbem\wmic.exe process where "ExecutablePath like '%\\Aglit AI\\%'" call terminate`
  nsExec::ExecToLog `%SYSTEMROOT%\System32\wbem\wmic.exe process where "ExecutablePath like '%\\Aglit.AI\\%'" call terminate`
  !ifdef INSTALL_MODE_PER_ALL_USERS
    nsExec::ExecToLog `taskkill /f /t /im "${APP_EXECUTABLE_FILENAME}"`
    nsExec::ExecToLog `taskkill /f /t /im "Aglit AI.exe"`
    nsExec::ExecToLog `taskkill /f /t /im "Aglit.AI.exe"`
    nsExec::ExecToLog `taskkill /f /t /im "chrome-native-host.exe"`
  !else
    nsExec::ExecToLog `%SYSTEMROOT%\System32\cmd.exe /c taskkill /f /t /im "${APP_EXECUTABLE_FILENAME}" /fi "USERNAME eq %USERNAME%"`
    nsExec::ExecToLog `%SYSTEMROOT%\System32\cmd.exe /c taskkill /f /t /im "Aglit AI.exe" /fi "USERNAME eq %USERNAME%"`
    nsExec::ExecToLog `%SYSTEMROOT%\System32\cmd.exe /c taskkill /f /t /im "Aglit.AI.exe" /fi "USERNAME eq %USERNAME%"`
    nsExec::ExecToLog `%SYSTEMROOT%\System32\cmd.exe /c taskkill /f /t /im "chrome-native-host.exe" /fi "USERNAME eq %USERNAME%"`
  !endif
  Sleep 3000
!macroend

!macro SeedWindowsUpdaterCache cacheDirName
  Push $0
  Push $1
  StrCpy $0 "$LOCALAPPDATA\${cacheDirName}"
  CreateDirectory "$0"
  ClearErrors
  CopyFiles /SILENT "$EXEPATH" "$0\installer.exe"
  ${if} ${Errors}
    DetailPrint "Could not seed updater installer cache at $0\installer.exe"
  ${else}
    DetailPrint "Seeded updater installer cache at $0\installer.exe"
  ${endIf}

  ClearErrors
  FileOpen $1 "$0\installer-version.json" w
  ${if} ${Errors}
    DetailPrint "Could not write updater version cache at $0\installer-version.json"
  ${else}
    FileWrite $1 "{$\"version$\":$\"${VERSION}$\"}"
    FileClose $1
  ${endIf}
  Pop $1
  Pop $0
!macroend

!macro customInstall
  # Seed differential-update baseline on first install from the installer binary itself.
  !insertmacro SeedWindowsUpdaterCache "@aglit-aidesktop-app-updater"
  !insertmacro SeedWindowsUpdaterCache "@aglit-ai-updater"

  # Repair common shortcut targets after update/reinstall.
  !ifdef INSTALL_MODE_PER_ALL_USERS
    SetShellVarContext all
  !else
    SetShellVarContext current
  !endif

  # Remove stale shortcuts created by older installers before re-creating.
  Delete "$DESKTOP\${PRODUCT_NAME}.lnk"
  Delete "$SMPROGRAMS\${PRODUCT_NAME}.lnk"
  Delete "$SMPROGRAMS\Aglit AI.lnk"
  Delete "$SMPROGRAMS\Aglit.AI.lnk"
  RMDir /r "$SMPROGRAMS\${PRODUCT_NAME}"

  # Create both root and folder start-menu shortcuts for compatibility with
  # existing pinned/start menu entries across installer generations.
  CreateShortCut "$DESKTOP\${PRODUCT_NAME}.lnk" "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
  CreateShortCut "$SMPROGRAMS\${PRODUCT_NAME}.lnk" "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
  CreateDirectory "$SMPROGRAMS\${PRODUCT_NAME}"
  CreateShortCut "$SMPROGRAMS\${PRODUCT_NAME}\${PRODUCT_NAME}.lnk" "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
!macroend
