$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$cred = New-Object System.Management.Automation.PSCredential(
  'User',
  (ConvertTo-SecureString 'REDACTED_GUEST_PASSWORD' -AsPlainText -Force)
)

Invoke-Command -VMName 'Aglit-Windows-VM' -Credential $cred -ScriptBlock {
  $ErrorActionPreference = 'Stop'
  $ProgressPreference = 'SilentlyContinue'

  $paths = @(
    'C:\Users\User\aglit-startup-stdout.log',
    'C:\Users\User\aglit-startup-stderr.log',
    'C:\Users\User\aglit-install-launch-stdout.log',
    'C:\Users\User\aglit-install-launch-stderr.log',
    'C:\Users\User\AppData\Roaming\Aglit AI\logs\main.log',
    'C:\Users\User\AppData\Roaming\Aglit AI\logs\renderer.log',
    'C:\Users\User\AppData\Roaming\Aglit AI\logs\api.log'
  )

  $pattern = 'RemoteDesktopWebRtc|remote-desktop-host|desktop-capture|Display media|Native desktop|capture_frame|Host answer|pending WebRTC|ICE|webrtc|capture failed|source lookup|host provider|Mounting host'
  $results = @()
  foreach ($path in $paths) {
    if (-not (Test-Path -LiteralPath $path)) {
      $results += [ordered]@{ path = $path; exists = $false }
      continue
    }
    $file = Get-Item -LiteralPath $path
    $matches = @(
      Select-String -LiteralPath $path -Pattern $pattern -CaseSensitive:$false -ErrorAction SilentlyContinue |
        Select-Object -Last 120 |
        ForEach-Object { $_.Line }
    )
    $results += [ordered]@{
      path = $path
      exists = $true
      lastWriteTimeUtc = $file.LastWriteTimeUtc.ToString('o')
      length = $file.Length
      matchCount = $matches.Count
      matches = $matches
    }
  }

  [ordered]@{
    ok = $true
    timestamp = (Get-Date).ToUniversalTime().ToString('o')
    results = $results
  } | ConvertTo-Json -Depth 8
}
