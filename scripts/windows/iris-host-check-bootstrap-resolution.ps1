$ErrorActionPreference = 'Stop'

$vmName = 'Aglit-Windows-VM'
$cred = New-Object System.Management.Automation.PSCredential(
  'aglit',
  (ConvertTo-SecureString 'REDACTED_GUEST_PASSWORD' -AsPlainText -Force)
)

Invoke-Command -VMName $vmName -Credential $cred -ScriptBlock {
  $root = 'C:\Users\User'
  $resources = Join-Path $root 'Apps\Aglit AI Prod\resources'
  $appAsar = Join-Path $resources 'app.asar'
  $unpackedMain = Join-Path $resources 'app.asar.unpacked\dist-electron\desktop-app\electron\main.js'
  $bootstrapPaths = @(
    Join-Path $resources 'app.asar\..\app.asar.unpacked\dist-electron\desktop-app\electron\main.js'
    Join-Path $resources 'app.asar\dist-electron\desktop-app\electron\main.js'
  )
  $logCandidates = @(
    Join-Path $root 'aglit-install-launch-stdout.log'
    Join-Path $root 'aglit-install-launch-stderr.log'
    Join-Path $root 'aglit-startup-stdout.log'
    Join-Path $root 'aglit-startup-stderr.log'
    Join-Path $root 'AppData\Roaming\Aglit AI\logs\main.log'
    Join-Path $root 'AppData\Roaming\Aglit AI\logs\api.log'
  )

  function File-State {
    param([string]$Path)
    if (-not (Test-Path -LiteralPath $Path)) {
      return [ordered]@{ path = $Path; exists = $false }
    }
    $item = Get-Item -LiteralPath $Path
    [ordered]@{
      path = $Path
      exists = $true
      length = $item.Length
      lastWriteTimeUtc = $item.LastWriteTimeUtc.ToString('o')
      tail = if ($item.Length -gt 0) { [string](Get-Content -LiteralPath $Path -Tail 40 -ErrorAction SilentlyContinue) } else { '' }
    }
  }

  [ordered]@{
    nowUtc = [DateTime]::UtcNow.ToString('o')
    appAsar = File-State -Path $appAsar
    unpackedMain = File-State -Path $unpackedMain
    bootstrapPaths = @(
      foreach ($candidate in $bootstrapPaths) {
        $fullPath = $null
        try {
          $fullPath = [System.IO.Path]::GetFullPath($candidate)
        } catch {
          $fullPath = "ERROR: $($_.Exception.Message)"
        }
        [ordered]@{
          path = $candidate
          fullPath = $fullPath
          exists = Test-Path -LiteralPath $candidate
        }
      }
    )
    logs = @(
      foreach ($log in $logCandidates) {
        File-State -Path $log
      }
    )
  } | ConvertTo-Json -Depth 8
}
