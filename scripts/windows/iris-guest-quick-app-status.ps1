$ErrorActionPreference = 'Stop'

$password = ConvertTo-SecureString 'REDACTED_GUEST_PASSWORD' -AsPlainText -Force
$credentialCandidates = @('User', 'aglit')

$scriptBlock = {
  $root = 'C:\Users\User'
  $appData = Join-Path $root 'AppData\Roaming\Aglit AI'
  $logs = Join-Path $appData 'logs'
  $startupRunnerPath = Join-Path $root 'AppData\Roaming\Microsoft\Windows\Start Menu\Programs\Startup\Start Aglit AI Prod.ps1'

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
    startupRunner = if (Test-Path -LiteralPath $startupRunnerPath) {
      $runnerItem = Get-Item -LiteralPath $startupRunnerPath
      $parseError = $null
      try {
        [scriptblock]::Create((Get-Content -LiteralPath $startupRunnerPath -Raw -ErrorAction Stop)) | Out-Null
      } catch {
        $parseError = $_.Exception.Message
      }
      [ordered]@{
        exists = $true
        length = [int64]$runnerItem.Length
        lastWriteTimeUtc = $runnerItem.LastWriteTimeUtc.ToString('o')
        sha256 = (Get-FileHash -LiteralPath $startupRunnerPath -Algorithm SHA256).Hash
        parseError = $parseError
      }
    } else {
      [ordered]@{ exists = $false }
    }
    tasks = @(
      foreach ($taskName in @('Aglit AI Prod Startup', 'Aglit AI Prod Interactive Recovery')) {
        $task = Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
        $info = Get-ScheduledTaskInfo -TaskName $taskName -ErrorAction SilentlyContinue
        [ordered]@{
          name = $taskName
          exists = [bool]$task
          state = if ($task) { [string]$task.State } else { $null }
          principal = if ($task) { [string]$task.Principal.UserId } else { $null }
          lastRunTime = if ($info) { [string]$info.LastRunTime } else { $null }
          lastTaskResult = if ($info) { [int]$info.LastTaskResult } else { $null }
        }
      }
    )
    processes = @(
      Get-Process -Name 'Aglit AI','cloudflared' -ErrorAction SilentlyContinue |
        Select-Object ProcessName, Id, Path
    )
    startupRunners = @(
      Get-CimInstance Win32_Process -ErrorAction SilentlyContinue |
        Where-Object { $_.CommandLine -like '*Start Aglit AI Prod*' } |
        Select-Object ProcessId, ParentProcessId, SessionId, Name, ExecutablePath, CommandLine,
          CreationDate, WorkingSetSize, KernelModeTime, UserModeTime
    )
    listeners = @(
      ($netstat -split "`n") |
        Where-Object { $_ -match ':(49117|49118|49119|49120)\s' }
    )
    bootstrapLog = TailText (Join-Path $appData 'bootstrap.log') 40
    startupMarker = TailText (Join-Path $root 'startup-marker.txt') 30
    startupProfile = TailText (Join-Path $logs 'startup-profile.jsonl') 30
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
