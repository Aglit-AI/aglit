$ErrorActionPreference = 'Stop'

$password = ConvertTo-SecureString 'REDACTED_GUEST_PASSWORD' -AsPlainText -Force
$credentialCandidates = @('User', 'aglit')

$scriptBlock = {
  $root = 'C:\Users\User'
  $appData = Join-Path $root 'AppData\Roaming\Aglit AI'
  $paths = [ordered]@{
    bootstrapLog = Join-Path $appData 'bootstrap.log'
    startupProfile = Join-Path $appData 'logs\startup-profile.jsonl'
    mainLog = Join-Path $appData 'logs\main.log'
    startupStdout = Join-Path $root 'aglit-startup-stdout.log'
    startupStderr = Join-Path $root 'aglit-startup-stderr.log'
    installStdout = Join-Path $root 'aglit-install-launch-stdout.log'
    installStderr = Join-Path $root 'aglit-install-launch-stderr.log'
    earlyMainError = Join-Path $env:TEMP 'aglit-early-main-error.log'
  }

  function Read-Tail {
    param([string]$Path, [int]$Lines = 200)
    if (-not (Test-Path -LiteralPath $Path)) {
      return [ordered]@{
        path = $Path
        exists = $false
      }
    }

    $item = Get-Item -LiteralPath $Path
    return [ordered]@{
      path = $Path
      exists = $true
      length = $item.Length
      lastWriteTimeUtc = $item.LastWriteTimeUtc.ToString('o')
      tail = @([string[]](Get-Content -LiteralPath $Path -Tail $Lines -ErrorAction SilentlyContinue))
    }
  }

  $processes = @(
    Get-Process -ErrorAction SilentlyContinue |
      Where-Object { $_.ProcessName -like 'Aglit*' -or $_.ProcessName -like 'cloudflared*' } |
      Select-Object ProcessName, Id, StartTime, Path
  )

  [ordered]@{
    nowUtc = (Get-Date).ToUniversalTime().ToString('o')
    processes = $processes
    traces = [ordered]@{
      bootstrapLog = Read-Tail -Path $paths.bootstrapLog -Lines 120
      startupProfile = Read-Tail -Path $paths.startupProfile -Lines 220
      mainLog = Read-Tail -Path $paths.mainLog -Lines 120
      startupStdout = Read-Tail -Path $paths.startupStdout -Lines 220
      startupStderr = Read-Tail -Path $paths.startupStderr -Lines 120
      installStdout = Read-Tail -Path $paths.installStdout -Lines 220
      installStderr = Read-Tail -Path $paths.installStderr -Lines 120
      earlyMainError = Read-Tail -Path $paths.earlyMainError -Lines 120
    }
  } | ConvertTo-Json -Depth 8
}

$lastError = $null
foreach ($userName in $credentialCandidates) {
  try {
    $cred = New-Object System.Management.Automation.PSCredential($userName, $password)
    Invoke-Command -VMName 'Aglit-Windows-VM' -Credential $cred -ScriptBlock $scriptBlock
    return
  } catch {
    $lastError = $_
  }
}

throw $lastError
