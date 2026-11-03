# Shared guest-only preparation for managed installs and native Host connections.
# The caller must independently admit the original registered guest and OS owner.
$aglitGuestComputer = Get-CimInstance Win32_ComputerSystem
if ($aglitGuestComputer.Model -cne 'VirtualBox' -and
    !($aglitGuestComputer.Model -ceq 'Virtual Machine' -and
      $aglitGuestComputer.Manufacturer -ceq 'Microsoft Corporation')) {
  throw 'Windows guest power settings require a virtual guest'
}
powercfg /change standby-timeout-ac 0 | Out-Null
powercfg /change standby-timeout-dc 0 | Out-Null
powercfg /change hibernate-timeout-ac 0 | Out-Null
powercfg /change hibernate-timeout-dc 0 | Out-Null
powercfg /change monitor-timeout-ac 0 | Out-Null
powercfg /change monitor-timeout-dc 0 | Out-Null
powercfg /hibernate off | Out-Null
