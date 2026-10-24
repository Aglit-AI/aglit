; Keep installer behavior close to electron-builder defaults.
; We only repair shortcut targets because silent update flows can leave
; start-menu links pointing at NSIS temp old-install paths.

!macro customInstall
  !ifdef INSTALL_MODE_PER_ALL_USERS
    SetShellVarContext all
  !else
    SetShellVarContext current
  !endif

  Delete "$DESKTOP\${PRODUCT_NAME}.lnk"
  Delete "$SMPROGRAMS\${PRODUCT_NAME}.lnk"
  Delete "$SMPROGRAMS\Aglit AI.lnk"
  Delete "$DESKTOP\Aglit AI.lnk"
  Delete "$SMPROGRAMS\Aglit.lnk"
  Delete "$DESKTOP\Aglit.lnk"

  CreateShortCut "$DESKTOP\${PRODUCT_NAME}.lnk" "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
  CreateShortCut "$SMPROGRAMS\${PRODUCT_NAME}.lnk" "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
!macroend

!macro customUnInstall
  !ifdef INSTALL_MODE_PER_ALL_USERS
    SetShellVarContext all
  !else
    SetShellVarContext current
  !endif

  Delete "$DESKTOP\${PRODUCT_NAME}.lnk"
  Delete "$SMPROGRAMS\${PRODUCT_NAME}.lnk"
  Delete "$SMPROGRAMS\Aglit AI.lnk"
  Delete "$DESKTOP\Aglit AI.lnk"
  Delete "$SMPROGRAMS\Aglit.lnk"
  Delete "$DESKTOP\Aglit.lnk"
!macroend
