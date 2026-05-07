$ErrorActionPreference = 'Stop'

$password = ConvertTo-SecureString 'REDACTED_GUEST_PASSWORD' -AsPlainText -Force
$credentialCandidates = @('User', 'aglit')

$scriptBlock = {
  $root = 'C:\Users\User'
  $appData = Join-Path $root 'AppData\Roaming\Aglit AI'
  $logs = Join-Path $appData 'logs'

  function TailText {
    param([string]$Path, [int]$Lines = 40)
    if (-not (Test-Path -LiteralPath $Path)) {
      return $null
    }
    return @([string[]](Get-Content -LiteralPath $Path -Tail $Lines -ErrorAction SilentlyContinue))
  }

  $netstat = (& netstat.exe -ano -p tcp) -join "`n"
  [ordered]@{
    nowUtc = (Get-Date).ToUniversalTime().ToString('o')
    processes = @(
      Get-Process -Name 'Aglit AI','cloudflared' -ErrorAction SilentlyContinue |
        Select-Object ProcessName, Id, Path
    )
    listeners = @(
      ($netstat -split "`n") |
        Where-Object { $_ -match ':(49117|49118|49120)\s' }
    )
    bootstrapLog = TailText (Join-Path $appData 'bootstrap.log') 40
    startupProfile = TailText (Join-Path $logs 'startup-profile.jsonl') 80
    installStdout = TailText (Join-Path $root 'aglit-install-launch-stdout.log') 80
    installStderr = TailText (Join-Path $root 'aglit-install-launch-stderr.log') 80
    startupStdout = TailText (Join-Path $root 'aglit-startup-stdout.log') 80
    startupStderr = TailText (Join-Path $root 'aglit-startup-stderr.log') 80
    earlyMainError = TailText (Join-Path $env:TEMP 'aglit-early-main-error.log') 60
  } | ConvertTo-Json -Depth 6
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
