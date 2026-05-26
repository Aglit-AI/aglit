param(
  [string]$SessionId = '37f9a97c-c676-446f-908f-a21c245e445a'
)

$ErrorActionPreference = 'Stop'

$password = ConvertTo-SecureString 'REDACTED_GUEST_PASSWORD' -AsPlainText -Force
$credentialCandidates = @('User', 'aglit')

$scriptBlock = {
  param([string]$SessionId)

  $roots = @(
    'C:\Users\User\AppData\Roaming\Aglit AI',
    'C:\Users\aglit\AppData\Roaming\Aglit AI'
  )

  $matches = foreach ($root in $roots) {
    if (-not (Test-Path -LiteralPath $root)) {
      continue
    }
    Get-ChildItem -LiteralPath (Join-Path $root 'agents') -Directory -ErrorAction SilentlyContinue |
      ForEach-Object {
        $sessionDir = Join-Path $_.FullName "sessions\$SessionId"
        if (Test-Path -LiteralPath $sessionDir) {
          $timelineDir = Join-Path $sessionDir 'timeline'
          $timelineFiles = @(
            Get-ChildItem -LiteralPath $timelineDir -File -ErrorAction SilentlyContinue |
              Sort-Object LastWriteTimeUtc
          )
          $tail = foreach ($file in $timelineFiles | Select-Object -Last 3) {
            [ordered]@{
              path = $file.FullName
              length = $file.Length
              lastWriteTimeUtc = $file.LastWriteTimeUtc.ToString('o')
              tail = @([string[]](Get-Content -LiteralPath $file.FullName -Tail 80 -ErrorAction SilentlyContinue))
            }
          }
          [ordered]@{
            root = $root
            agent = $_.Name
            sessionDir = $sessionDir
            sessionItems = @(
              Get-ChildItem -LiteralPath $sessionDir -Force -ErrorAction SilentlyContinue |
                Select-Object Name, Length, LastWriteTimeUtc
            )
            timelineFiles = @($timelineFiles | Select-Object Name, Length, LastWriteTimeUtc)
            timelineTail = @($tail)
          }
        }
      }
  }

  $logDir = 'C:\Users\User\AppData\Roaming\Aglit AI\logs'
  $logs = @{}
  foreach ($name in @('main.log', 'renderer.log')) {
    $path = Join-Path $logDir $name
    if (Test-Path -LiteralPath $path) {
      $logs[$name] = [ordered]@{
        path = $path
        length = (Get-Item -LiteralPath $path).Length
        tail = @([string[]](Get-Content -LiteralPath $path -Tail 120 -ErrorAction SilentlyContinue))
      }
    }
  }

  [ordered]@{
    sessionId = $SessionId
    matches = @($matches)
    logs = $logs
    processes = @(
      Get-Process -Name 'Aglit AI','cloudflared' -ErrorAction SilentlyContinue |
        Select-Object ProcessName, Id, Path
    )
  } | ConvertTo-Json -Depth 8
}

$lastError = $null
foreach ($userName in $credentialCandidates) {
  try {
    $cred = New-Object System.Management.Automation.PSCredential($userName, $password)
    Invoke-Command -VMName 'Aglit-Windows-VM' -Credential $cred -ScriptBlock $scriptBlock -ArgumentList $SessionId
    return
  } catch {
    $lastError = $_
  }
}

throw $lastError
