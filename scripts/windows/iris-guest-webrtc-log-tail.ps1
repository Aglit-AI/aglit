$ErrorActionPreference = 'Stop'

$cred = New-Object System.Management.Automation.PSCredential(
  'User',
  (ConvertTo-SecureString 'REDACTED_GUEST_PASSWORD' -AsPlainText -Force)
)

Invoke-Command -VMName 'Aglit-Windows-VM' -Credential $cred -ScriptBlock {
  $roots = @(
    'C:\Users\User\AppData\Roaming\Aglit AI\logs',
    'C:\Users\User\AppData\Roaming\Aglit AI\remote-access\logs',
    'C:\Users\User\AppData\Roaming\Aglit AI'
  )
  $patterns = @(
    '*remote*.log',
    '*main*.log',
    '*renderer*.log',
    '*.log'
  )
  $files = New-Object System.Collections.Generic.List[object]
  foreach ($root in $roots) {
    if (-not (Test-Path -LiteralPath $root)) { continue }
    foreach ($pattern in $patterns) {
      Get-ChildItem -LiteralPath $root -Filter $pattern -File -ErrorAction SilentlyContinue |
        Sort-Object LastWriteTimeUtc -Descending |
        Select-Object -First 8 |
        ForEach-Object { $files.Add($_) }
    }
  }

  $uniqueFiles = $files |
    Sort-Object FullName -Unique |
    Sort-Object LastWriteTimeUtc -Descending |
    Select-Object -First 12

  $matches = @()
  foreach ($file in $uniqueFiles) {
    $lines = Get-Content -LiteralPath $file.FullName -Tail 500 -ErrorAction SilentlyContinue
    $filtered = @(
      $lines | Where-Object {
        $_ -match 'RemoteDesktopWebRtc|WebRTC|ICE|capture|track ended|input data channel|remote-desktop-webrtc-input|stalled|frame|error|Failed'
      } | Select-Object -Last 80
    )
    $matches += [ordered]@{
      path = $file.FullName
      lastWriteTimeUtc = $file.LastWriteTimeUtc.ToString('o')
      length = $file.Length
      matchCount = $filtered.Count
      tail = $filtered
    }
  }

  [ordered]@{
    ok = $true
    timestamp = (Get-Date).ToUniversalTime().ToString('o')
    files = @($uniqueFiles | ForEach-Object {
      [ordered]@{
        path = $_.FullName
        lastWriteTimeUtc = $_.LastWriteTimeUtc.ToString('o')
        length = $_.Length
      }
    })
    matches = $matches
  } | ConvertTo-Json -Depth 8
}
