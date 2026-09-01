param([int]$WindowMinutes = 15)

$ErrorActionPreference = 'Stop'
$credential = New-Object System.Management.Automation.PSCredential(
  'User',
  (ConvertTo-SecureString 'REDACTED_GUEST_PASSWORD' -AsPlainText -Force)
)

Invoke-Command -VMName 'Aglit-Windows-VM' -Credential $credential -ArgumentList $WindowMinutes -ScriptBlock {
  param([int]$WindowMinutes)

  $cutoff = [DateTimeOffset]::UtcNow.AddMinutes(-$WindowMinutes).ToUnixTimeMilliseconds()
  $root = 'C:\Users\User\AppData\Roaming\Aglit AI\sessions'
  $entries = New-Object System.Collections.Generic.List[object]
  foreach ($file in @(Get-ChildItem -LiteralPath $root -Filter user-actions.json -File -Recurse -ErrorAction SilentlyContinue)) {
    if ($file.LastWriteTimeUtc -lt (Get-Date).ToUniversalTime().AddMinutes(-$WindowMinutes)) { continue }
    try {
      $actions = @(Get-Content -LiteralPath $file.FullName -Raw | ConvertFrom-Json)
      foreach ($action in $actions) {
        if ([int64]$action.timestampMs -lt $cutoff) { continue }
        $entries.Add([pscustomobject]@{
          type = [string]$action.type
          transport = [string]$action.transport
          dispatchMs = if ($null -ne $action.viewerToHostDispatchMs) { [double]$action.viewerToHostDispatchMs } else { $null }
          timestampMs = [int64]$action.timestampMs
        })
      }
    } catch {}
  }

  $timed = @($entries | Where-Object { $null -ne $_.dispatchMs } | Sort-Object dispatchMs)
  function Percentile([object[]]$Values, [double]$Percent) {
    if ($Values.Count -eq 0) { return $null }
    $index = [Math]::Min($Values.Count - 1, [Math]::Floor(($Values.Count - 1) * $Percent))
    return [Math]::Round([double]$Values[$index].dispatchMs, 1)
  }

  [ordered]@{
    nowUtc = (Get-Date).ToUniversalTime().ToString('o')
    windowMinutes = $WindowMinutes
    actionCount = $entries.Count
    timedActionCount = $timed.Count
    types = @($entries | Group-Object type | ForEach-Object { [ordered]@{ type = $_.Name; count = $_.Count } })
    transports = @($entries | Group-Object transport | ForEach-Object { [ordered]@{ transport = $_.Name; count = $_.Count } })
    viewerToHostDispatchMs = [ordered]@{
      p50 = Percentile $timed 0.50
      p95 = Percentile $timed 0.95
      max = Percentile $timed 1.00
    }
  } | ConvertTo-Json -Depth 6
}
