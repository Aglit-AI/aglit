param(
  [Parameter(Mandatory = $true)]
  [string]$SessionId
)

$ErrorActionPreference = 'Stop'

$password = ConvertTo-SecureString 'REDACTED_GUEST_PASSWORD' -AsPlainText -Force
$credentialCandidates = @('aglit', 'User')
$scriptBlock = {
  param($SessionId)

  $roots = @(Get-ChildItem -LiteralPath 'C:\Users' -Directory -ErrorAction SilentlyContinue |
    Where-Object { $_.Name -notin @('All Users', 'Default', 'Default User', 'Public') } |
    ForEach-Object { $_.FullName })

  $matches = @()
  foreach ($root in $roots) {
    $sessionRoot = Join-Path $root "AppData\Roaming\Aglit AI\agents\aglit-agle-agent\sessions\$SessionId"
    if (Test-Path -LiteralPath $sessionRoot) {
      $matches += $sessionRoot
    }
  }

  $result = [ordered]@{
    nowUtc = (Get-Date).ToUniversalTime().ToString('o')
    sessionId = $SessionId
    sessionRoots = $matches
    files = @()
    grep = @()
  }

  foreach ($sessionRoot in $matches) {
    $interesting = @(
      (Join-Path $sessionRoot 'codex-cli.log'),
      (Join-Path $sessionRoot 'timeline\chunk-000000.jsonl'),
      (Join-Path $sessionRoot 'timeline\chunk-000001.jsonl'),
      (Join-Path $sessionRoot 'session-config.json')
    )
    foreach ($path in $interesting) {
      if (Test-Path -LiteralPath $path) {
        $item = Get-Item -LiteralPath $path
        $result.files += [ordered]@{
          path = $path
          length = $item.Length
          lastWriteTimeUtc = $item.LastWriteTimeUtc.ToString('o')
          tail = @(Get-Content -LiteralPath $path -Tail 120)
        }
      }
    }

    $searchRoots = @(
      (Join-Path $sessionRoot 'codex-cli.log'),
      (Join-Path $sessionRoot 'tool-use'),
      (Join-Path $sessionRoot 'artifacts'),
      (Join-Path $sessionRoot 'terminal-assets')
    ) | Where-Object { Test-Path -LiteralPath $_ }

    foreach ($rootPath in $searchRoots) {
      $items = if ((Get-Item -LiteralPath $rootPath).PSIsContainer) {
        Get-ChildItem -LiteralPath $rootPath -Recurse -File -ErrorAction SilentlyContinue
      } else {
        @(Get-Item -LiteralPath $rootPath)
      }

      foreach ($file in $items) {
        if ($file.Length -gt 1000000) { continue }
        $hits = Select-String -LiteralPath $file.FullName -Pattern 'custom_web_vercel|p1_terminal|vercel\.app|deployment_public_verification_failed|HTTP 401|401|error|Error' -CaseSensitive:$false -ErrorAction SilentlyContinue
        foreach ($hit in $hits | Select-Object -Last 30) {
          $result.grep += [ordered]@{
            path = $file.FullName
            line = $hit.LineNumber
            text = $hit.Line
          }
        }
      }
    }
  }

  $result | ConvertTo-Json -Depth 8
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
