; Environment builds repair only their own shortcuts. Production keeps its legacy cleanup.
!macro customInstall
  !ifdef INSTALL_MODE_PER_ALL_USERS
    SetShellVarContext all
  !else
    SetShellVarContext current
  !endif
  Delete "$DESKTOP\${PRODUCT_NAME}.lnk"
  Delete "$SMPROGRAMS\${PRODUCT_NAME}.lnk"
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
!macroend
