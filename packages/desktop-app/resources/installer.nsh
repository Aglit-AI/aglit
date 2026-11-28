; Replace legacy display-name shortcuts while keeping the executable and install path.
!macro removeLegacyAglitShortcuts
  !ifdef INSTALL_MODE_PER_ALL_USERS
    SetShellVarContext all
  !else
    SetShellVarContext current
  !endif
  Delete "$DESKTOP\Aglit.lnk"
  Delete "$DESKTOP\Aglit AI.lnk"
  Delete "$SMPROGRAMS\Aglit.lnk"
  Delete "$SMPROGRAMS\Aglit AI.lnk"
!macroend

!macro customInstall
  !insertmacro removeLegacyAglitShortcuts
!macroend

!macro customUnInstall
  !insertmacro removeLegacyAglitShortcuts
!macroend
