# Shared guest-only preparation for managed installs and native Host connections.
# The caller must independently admit the original registered guest and OS owner.
$aglitGuestComputer = Get-CimInstance Win32_ComputerSystem
if ($aglitGuestComputer.Model -cne 'VirtualBox' -and
    !($aglitGuestComputer.Model -ceq 'Virtual Machine' -and
      $aglitGuestComputer.Manufacturer -ceq 'Microsoft Corporation')) {
  throw 'Windows guest power settings require a virtual guest'
}
# Native command failures are not PowerShell exceptions on Windows PowerShell 5.1.
foreach ($timeout in @('standby', 'hibernate', 'monitor')) {
  foreach ($source in @('ac', 'dc')) {
    powercfg.exe /change "$timeout-timeout-$source" 0 | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "Guest power setting failed: $timeout/$source" }
  }
}
powercfg.exe /hibernate off | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'Guest hibernation disable failed' }
powercfg.exe /setactive SCHEME_CURRENT | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'Guest power plan activation failed' }
foreach ($setting in @(
  @('SUB_SLEEP', 'STANDBYIDLE'),
  @('SUB_SLEEP', 'HIBERNATEIDLE'),
  @('SUB_VIDEO', 'VIDEOIDLE')
)) {
  $powerReadback = @(powercfg.exe /qh SCHEME_CURRENT $setting[0] $setting[1])
  $powerQueryExit = $LASTEXITCODE
  # The final two hexadecimal values are AC/DC; earlier values describe ranges.
  $powerIndices = @($powerReadback | Select-String '0x[0-9a-fA-F]{8}\s*$' | Select-Object -Last 2)
  if ($powerQueryExit -ne 0 -or $powerIndices.Count -ne 2 -or
      @($powerIndices | Where-Object { $_.Line -notmatch '0x00000000\s*$' }).Count -ne 0) {
    throw "Guest keep-awake setting did not verify on AC and battery: $($setting[1])"
  }
}
