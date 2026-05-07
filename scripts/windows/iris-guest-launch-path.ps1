$password = ConvertTo-SecureString 'REDACTED_GUEST_PASSWORD' -AsPlainText -Force
$credentialCandidates = @('User', 'aglit')
$scriptBlock = {
  param([string]$Exe)

  if (-not (Test-Path -LiteralPath $Exe)) {
    throw "Missing exe: $Exe"
  }

  $appRoot = Split-Path -Parent $Exe
  $runtimeProfileRoot = 'C:\Users\User'
  $stdoutPath = Join-Path $runtimeProfileRoot 'aglit-launch-path-stdout.log'
  $stderrPath = Join-Path $runtimeProfileRoot 'aglit-launch-path-stderr.log'
  foreach ($path in @($stdoutPath, $stderrPath)) {
    if (Test-Path -LiteralPath $path) {
      Remove-Item -LiteralPath $path -Force -ErrorAction SilentlyContinue
    }
  }

  $cmdLine = "`"$Exe`" 1>`"$stdoutPath`" 2>`"$stderrPath`""
  $launch = Start-Process -FilePath 'cmd.exe' -ArgumentList '/d', '/c', $cmdLine -WorkingDirectory $appRoot -PassThru
  Start-Sleep -Seconds 10
  $launch.Refresh()

  $processes = @(Get-Process -Name 'Aglit AI','cloudflared' -ErrorAction SilentlyContinue | Select-Object ProcessName, Id, Path)
  $pids = @($processes | ForEach-Object { $_.Id })
  $listen = @(Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue |
    Where-Object { $_.OwningProcess -in $pids -or $_.LocalPort -in 49117,49118,49119,49120,49121 } |
    Select-Object LocalPort, OwningProcess)

  [ordered]@{
    Exe = $Exe
    Launch = [ordered]@{
      Id = $launch.Id
      HasExited = $launch.HasExited
      ExitCode = $(if ($launch.HasExited) { $launch.ExitCode } else { $null })
    }
    StdoutTail = if (Test-Path -LiteralPath $stdoutPath) { @([string[]](Get-Content -LiteralPath $stdoutPath -Tail 20)) } else { @() }
    StderrTail = if (Test-Path -LiteralPath $stderrPath) { @([string[]](Get-Content -LiteralPath $stderrPath -Tail 20)) } else { @() }
    Processes = $processes
    Listen = $listen
  } | ConvertTo-Json -Depth 6
}

$targetExe = 'C:\Users\aglit.WINDEV2407EVAL\Apps\Aglit AI Prod\Aglit AI.exe'
$lastError = $null
foreach ($userName in $credentialCandidates) {
  try {
    $cred = New-Object System.Management.Automation.PSCredential($userName, $password)
    Invoke-Command -VMName 'Aglit-Windows-VM' -Credential $cred -ArgumentList $targetExe -ScriptBlock $scriptBlock
    return
  } catch {
    $lastError = $_
  }
}
throw $lastError
