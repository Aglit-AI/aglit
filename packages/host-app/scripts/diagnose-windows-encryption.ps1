# Bounded native diagnosis only. No keys, credentials, account names or ciphertext
# are read from disk or printed. Run under the same user/session as Host.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Security
$started = Get-Date
$sample = New-Object byte[] 32
$random = [Security.Cryptography.RandomNumberGenerator]::Create()
$result = [ordered]@{
  kind = 'aglit-windows-user-encryption-diagnostic-v1'
  roundTrip = $false
  hresult = $null
  masterKeyUnavailable = $false
}
try {
  $random.GetBytes($sample)
  $sealed = [Security.Cryptography.ProtectedData]::Protect($sample, $null, [Security.Cryptography.DataProtectionScope]::CurrentUser)
  $opened = [Security.Cryptography.ProtectedData]::Unprotect($sealed, $null, [Security.Cryptography.DataProtectionScope]::CurrentUser)
  $result.roundTrip = [Convert]::ToBase64String($sample) -ceq [Convert]::ToBase64String($opened)
} catch {
  $result.hresult = $_.Exception.GetBaseException().HResult
} finally {
  [Array]::Clear($sample, 0, $sample.Length)
  if ($opened) { [Array]::Clear($opened, 0, $opened.Length) }
  if ($sealed) { [Array]::Clear($sealed, 0, $sealed.Length) }
  $random.Dispose()
}
# Correlation is diagnostic, never storage admission. Another app may emit an
# event during this short interval, so this does not assert a definitive cause.
if (!$result.roundTrip) {
  $events = @(Get-WinEvent -FilterHashtable @{
    LogName = 'Microsoft-Windows-Crypto-DPAPI/Operational'
    Id = 8198
    StartTime = $started
    EndTime = Get-Date
  } -MaxEvents 8 -ErrorAction SilentlyContinue)
  foreach ($event in $events) {
    $xml = [xml]$event.ToXml()
    $status = ($xml.Event.EventData.Data | Where-Object Name -eq 'Status').'#text'
    $reason = ($xml.Event.EventData.Data | Where-Object Name -eq 'ReasonForFailure').'#text'
    if ($status -eq '0x8009000b' -and $reason -eq '6') { $result.masterKeyUnavailable = $true }
  }
}
$result | ConvertTo-Json -Compress
if (!$result.roundTrip) { exit 1 }
