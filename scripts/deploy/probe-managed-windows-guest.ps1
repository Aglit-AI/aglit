param(
  [switch]$CandidateReadiness,
  [switch]$ResolveCredentialOnly,
  [string]$PipelineControlBase64,
  [string]$PipelineRuntimeArchivePath,
  [string]$PipelineRuntimeJobId,
  [string]$PipelineRuntimeSha256,
  [string]$VmName = 'Aglit-Windows-VM',
  [string]$GuestUser = 'aglit',
  [string]$GuestPassword = '',
  [string]$ManagedInstallConfigPath = '',
  [string]$ExpectedDeviceId = ''
)

$ErrorActionPreference = 'Stop'

# Read only the original host's named VM before touching protected credentials or
# retrying guest users. Hyper-V enum values are stable across display languages.
# PowerShell Direct does not require an IP address: absent network information
# alone is not evidence that its integration channel is unavailable.
try {
  $nativeVms = @(Get-VM -Name $VmName -ErrorAction Stop | Where-Object { $_.Name -ceq $VmName })
  if ($nativeVms.Count -ne 1) { throw 'Ambiguous native VM' }
  $nativeVm = $nativeVms[0]
  $nativeState = [string]$nativeVm.State
  if ([string]::IsNullOrWhiteSpace($nativeState)) { throw 'Native VM state unavailable' }
} catch {
  throw 'windows-vm-preflight-unavailable'
}
if ($nativeState -cne 'Running') { throw 'windows-vm-not-running' }
try {
  $nativeServices = @(Get-VMIntegrationService -VM $nativeVm -ErrorAction Stop)
} catch {
  throw 'windows-vm-preflight-unavailable'
}
$enabledNativeServices = @($nativeServices | Where-Object { $_.Enabled -eq $true })
$unknownNativeServices = @($enabledNativeServices | Where-Object {
  $statuses = @($_.PrimaryOperationalStatus)
  $statuses.Count -eq 0 -or @($statuses | Where-Object { [string]::IsNullOrWhiteSpace([string]$_) }).Count -gt 0
})
if ($unknownNativeServices.Count -gt 0) { throw 'windows-vm-preflight-unavailable' }
$lostNativeServices = @($enabledNativeServices | Where-Object {
  $statuses = @($_.PrimaryOperationalStatus)
  $statuses.Count -gt 0 -and @($statuses | Where-Object { [string]$_ -cne 'LostCommunication' }).Count -eq 0
})
if ($enabledNativeServices.Count -gt 0 -and $lostNativeServices.Count -eq $enabledNativeServices.Count) {
  throw 'windows-vm-integration-unavailable'
}

# Reuse the original host's protected installation configuration. Secret fields
# stay on that host and never enter the SSH command or returned metrics.
if ($ManagedInstallConfigPath) {
  if ($ExpectedDeviceId -notmatch '^[a-f0-9]{16}$' -or $GuestPassword) { throw 'Invalid protected guest credential scope' }
  $configFile = Get-Item -LiteralPath $ManagedInstallConfigPath -ErrorAction Stop
  if ($configFile.PSIsContainer -or ($configFile.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Protected guest configuration must be a regular file' }
  $managedConfig = Get-Content -LiteralPath $configFile.FullName -Raw | ConvertFrom-Json
  if ([string]$managedConfig.vmName -cne $VmName -or [string]$managedConfig.managedDeviceId -cne $ExpectedDeviceId -or [string]$managedConfig.guestUser -cne $GuestUser) { throw 'Protected guest configuration binding mismatch' }
  $GuestPassword = [string]$managedConfig.guestPassword
}
if ([string]::IsNullOrWhiteSpace($GuestPassword)) { throw 'Protected guest credential unavailable' }

function New-GuestCredential {
  param(
    [string]$User,
    [string]$Password
  )

  New-Object System.Management.Automation.PSCredential(
    $User,
    (ConvertTo-SecureString $Password -AsPlainText -Force)
  )
}

function Resolve-GuestCredential {
  param(
    [string]$VmName,
    [string]$PreferredUser,
    [string]$Password
  )

  $seen = @{}
  foreach ($user in @($PreferredUser, 'User', 'aglit', 'aglitvm')) {
    if ([string]::IsNullOrWhiteSpace($user)) {
      continue
    }
    $key = $user.ToLowerInvariant()
    if ($seen.ContainsKey($key)) {
      continue
    }
    $seen[$key] = $true
    $cred = New-GuestCredential -User $user -Password $Password
    try {
      Invoke-Command -VMName $VmName -Credential $cred -ScriptBlock { $env:USERNAME } -ErrorAction Stop | Out-Null
      return @{
        User = $user
        Credential = $cred
      }
    } catch {
      continue
    }
  }

  throw "Unable to establish PowerShell Direct access to $VmName with any known guest user."
}

$resolved = Resolve-GuestCredential -VmName $VmName -PreferredUser $GuestUser -Password $GuestPassword
$cred = $resolved.Credential

if ($ResolveCredentialOnly) {
  Write-Output ([string]$resolved.User)
  exit 0
}

if ($PipelineControlBase64) {
  # The guest launches a private control file. Keep a bounded transport large
  # enough for the canonical six-file cleanup bundle; this is not native argv.
  if ($PipelineControlBase64.Length -gt 512000 -or $PipelineControlBase64 -notmatch '^[A-Za-z0-9+/=]+$') {
    throw 'Invalid pipeline guest control payload'
  }
  if ($PipelineRuntimeArchivePath) {
    if ($PipelineRuntimeJobId -notmatch '^[A-Za-z0-9._-]{1,128}$' -or $PipelineRuntimeSha256 -notmatch '^[a-f0-9]{64}$') { throw 'Bound runtime transfer required' }
    $expected = Join-Path ([IO.Path]::GetTempPath()) ('aglit-pipeline-runtime-' + $PipelineRuntimeJobId + '\release.runtime.gz')
    $item = Get-Item -LiteralPath $PipelineRuntimeArchivePath -Force
    if ($item.FullName -ine $expected -or $item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $item.Length -gt 134217728 -or (Get-FileHash -LiteralPath $item.FullName -Algorithm SHA256).Hash.ToLowerInvariant() -cne $PipelineRuntimeSha256) { throw 'Runtime host archive mismatch' }
    $session = New-PSSession -VMName $VmName -Credential $cred
    try {
      $destination = Invoke-Command -Session $session -ArgumentList $PipelineRuntimeJobId -ScriptBlock {
        param($JobId)
        $profile = Join-Path $env:APPDATA 'Aglit AI'
        $owner = [Security.Principal.WindowsIdentity]::GetCurrent().User
        foreach ($dir in @($profile, (Join-Path $profile 'deploy'), (Join-Path $profile 'deploy\pipeline-incoming'))) {
          if (-not (Test-Path -LiteralPath $dir)) {
            $acl = New-Object Security.AccessControl.DirectorySecurity
            $acl.SetOwner($owner); $acl.SetAccessRuleProtection($true,$false)
            foreach ($who in @($owner,(New-Object Security.Principal.SecurityIdentifier('S-1-5-18')))) { $acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($who,'FullControl','ContainerInherit,ObjectInherit','None','Allow'))) }
            [IO.Directory]::CreateDirectory($dir,$acl) | Out-Null
          }
          $i=Get-Item -LiteralPath $dir -Force
          if (-not $i.PSIsContainer -or ($i.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Private runtime directory required' }
          $a=Get-Acl -LiteralPath $dir
          if($a.GetOwner([Security.Principal.SecurityIdentifier]).Value -ne $owner.Value){throw 'Original runtime profile required'}
          foreach($rule in $a.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])) { if($rule.AccessControlType -eq 'Allow' -and $rule.IdentityReference.Value -notin @($owner.Value,'S-1-5-18','S-1-5-32-544')){throw 'Private runtime ACL required'} }
        }
        $target=Join-Path $profile ('deploy\pipeline-incoming\' + $JobId + '.runtime.gz')
        if(Test-Path -LiteralPath $target){throw 'Runtime incoming artifact already exists'}
        $target
      }
      Copy-Item -LiteralPath $item.FullName -Destination $destination -ToSession $session -ErrorAction Stop
    } finally { Remove-PSSession -Session $session }
  } elseif ($PipelineRuntimeJobId -or $PipelineRuntimeSha256) { throw 'Incomplete runtime transfer' }
  Invoke-Command -VMName $VmName -Credential $cred -ArgumentList $PipelineControlBase64 -ScriptBlock {
    param($EncodedControl)
    $node = Get-Command node.exe -ErrorAction SilentlyContinue
    $nodePath = if ($node) { $node.Source } else {
      $sdk = Get-Content -LiteralPath (Join-Path $env:APPDATA 'Aglit AI\ipc\sdk-ipc.json') -Raw | ConvertFrom-Json
      $sdkOrigin = [Uri]$sdk.httpBaseUrl
      if ($sdkOrigin.Scheme -ne 'http' -or $sdkOrigin.Host -notin @('127.0.0.1','localhost','[::1]','::1') -or $sdkOrigin.UserInfo) { throw 'SDK control must remain loopback' }
      $status = Invoke-RestMethod -Uri ($sdkOrigin.GetLeftPart([UriPartial]::Authority) + '/__aglit/deploy/status') -Headers @{'x-aglit-sdk-authorization'=$sdk.token} -TimeoutSec 10
      $ownerValue = if ($status.supervisor.process.pid) { $status.supervisor.process.pid } else { $status.supervisorPid }
      $ownerProcessId = 0
      if (-not [int]::TryParse([string]$ownerValue, [ref]$ownerProcessId) -or $ownerProcessId -le 0) { throw 'Guest supervisor process binding unavailable' }
      $owner = Get-Process -Id $ownerProcessId -ErrorAction Stop
      if ($owner.ProcessName -eq 'node') { $owner.Path } else {
        Join-Path (Split-Path $owner.Path -Parent) 'resources\app.asar.unpacked\dist-electron\runtime\node.exe'
      }
    }
    if (-not (Test-Path -LiteralPath $nodePath)) { throw 'Packaged guest Node runtime unavailable' }
    # Keep trusted control code out of native argv: even compressed numeric
    # encoding can exceed Windows' command-line limit. Only the owned filename
    # crosses that boundary; the existing ingress bound still limits the script.
    $controlBytes = [Convert]::FromBase64String($EncodedControl)
    $strictUtf8 = New-Object Text.UTF8Encoding($false, $true)
    $null = $strictUtf8.GetString($controlBytes)
    $controlRoot = Join-Path ([IO.Path]::GetTempPath()) ('aglit-pipeline-control-' + [Guid]::NewGuid().ToString('N'))
    $controlPath = Join-Path $controlRoot 'control.cjs'
    $ownsControlRoot = $false
    try {
      if (Test-Path -LiteralPath $controlRoot) { throw 'Pipeline control temporary path already exists' }
      $controlAcl = New-Object Security.AccessControl.DirectorySecurity
      $controlAcl.SetAccessRuleProtection($true, $false)
      $controlOwner = [Security.Principal.WindowsIdentity]::GetCurrent().User
      $controlAcl.SetOwner($controlOwner)
      $controlRule = New-Object Security.AccessControl.FileSystemAccessRule(
        $controlOwner, 'FullControl', 'ContainerInherit, ObjectInherit', 'None', 'Allow'
      )
      $controlAcl.AddAccessRule($controlRule)
      $null = [IO.Directory]::CreateDirectory($controlRoot, $controlAcl)
      $ownsControlRoot = $true
      $controlFile = [IO.File]::Open($controlPath, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
      try { $controlFile.Write($controlBytes, 0, $controlBytes.Length) } finally { $controlFile.Dispose() }
      & $nodePath $controlPath
      if ($LASTEXITCODE -ne 0) { throw 'Guest pipeline control failed' }
    } finally {
      if ($ownsControlRoot) {
        if (Test-Path -LiteralPath $controlPath) { Remove-Item -LiteralPath $controlPath -Force -ErrorAction Stop }
        # Never recursively remove unexpected files created by a control action.
        [IO.Directory]::Delete($controlRoot, $false)
      }
    }
  }
  return
}

if ($CandidateReadiness) {
  $readiness = Invoke-Command -VMName $VmName -Credential $cred -ScriptBlock {
    $runtimeHome = 'C:\Users\User'
    $userData = Join-Path $runtimeHome 'AppData\Roaming\Aglit AI'
    $repoCandidates = @(
      (Join-Path $runtimeHome 'Projects\aglit-ai'),
      (Join-Path $runtimeHome 'aglit-ai'),
      (Join-Path $env:USERPROFILE 'Projects\aglit-ai'),
      'C:\Projects\aglit-ai', 'C:\aglit-ai'
    ) | Select-Object -Unique
    $commands = [ordered]@{}
    foreach ($name in @('git', 'node', 'pnpm', 'gh', 'ssh')) {
      $command = Get-Command $name -ErrorAction SilentlyContinue
      $commands[$name] = if ($command) { [string]$command.Source } else { $null }
    }
    $repositories = foreach ($repo in $repoCandidates) {
      if (Test-Path -LiteralPath $repo -PathType Container) {
        $gitRoot = Test-Path -LiteralPath (Join-Path $repo '.git')
        $dirtyCount = $null
        if ($gitRoot -and $commands.git) {
          $dirtyCount = @(& $commands.git -C $repo status --porcelain 2>$null).Count
        }
        [ordered]@{
          path = $repo; git = $gitRoot; dirtyCount = $dirtyCount
          dependencies = Test-Path -LiteralPath (Join-Path $repo 'node_modules')
          devEntry = Test-Path -LiteralPath (Join-Path $repo 'packages\desktop-app\scripts\run-dev-entry.js')
          employeeAuth = Test-Path -LiteralPath (Join-Path $repo 'packages\desktop-app\api\src\middleware\employee-task-delegation-auth.ts')
        }
      }
    }
    $githubAuthenticated = $false
    if ($commands.gh) { & $commands.gh auth status *> $null; $githubAuthenticated = $LASTEXITCODE -eq 0 }
    $packagedRoot = Join-Path $runtimeHome 'Apps\Aglit AI Prod\resources\app.asar.unpacked'
    $packagedArtifacts = [ordered]@{}
    foreach ($relative in @('node_modules', 'node_modules\tsx', 'node_modules\typescript', 'node_modules\tsyringe',
      'dist-electron\runtime\node.exe', 'dist-electron\desktop-app\api\src\index.js', 'dist-api', 'api\dist')) {
      $packagedArtifacts[$relative] = Test-Path -LiteralPath (Join-Path $packagedRoot $relative)
    }
    $profileArtifacts = [ordered]@{}
    foreach ($relative in @('AppData\Roaming\Aglit AI\runtime\node.exe', 'AppData\Roaming\Aglit AI\codex-home\auth.json',
      'AppData\Local\Microsoft\WindowsApps\winget.exe', '.aglit-ai\bin\git.exe',
      '.aglit-ai\codex-proxy-secrets.env', '.aglit-ai\bin\aglit-codex-signed-proxy.js')) {
      $profileArtifacts[$relative] = Test-Path -LiteralPath (Join-Path $runtimeHome $relative)
    }
    $globalTools = [ordered]@{}
    foreach ($candidate in @('C:\Program Files\Git\cmd\git.exe', 'C:\Program Files\nodejs\node.exe', 'C:\Program Files\GitHub CLI\gh.exe')) {
      $globalTools[$candidate] = Test-Path -LiteralPath $candidate
    }
    $app = @(Get-Process -Name 'Aglit AI' -ErrorAction SilentlyContinue | Select-Object Id, SessionId, Path)
    $os = Get-CimInstance Win32_OperatingSystem
    [ordered]@{
      guestUser = $env:USERNAME; runtimeHomeExists = Test-Path -LiteralPath $runtimeHome
      commands = $commands; repositories = @($repositories)
      packagedArtifacts = $packagedArtifacts; profileArtifacts = $profileArtifacts; globalTools = $globalTools
      githubAuthenticated = $githubAuthenticated
      gitSshConfigurationPresent = Test-Path -LiteralPath (Join-Path $runtimeHome '.ssh')
      codexAccountPresent = Test-Path -LiteralPath (Join-Path $runtimeHome '.codex\auth.json')
      managedKeyPresent = Test-Path -LiteralPath (Join-Path $userData 'app-rsa-key.pem')
      candidateSignerSourceSha256 = if (Test-Path -LiteralPath (Join-Path $runtimeHome 'Projects\aglit-ai\scripts\tools\aglit-codex-signed-proxy.js')) {
        (Get-FileHash -LiteralPath (Join-Path $runtimeHome 'Projects\aglit-ai\scripts\tools\aglit-codex-signed-proxy.js') -Algorithm SHA256).Hash.ToLowerInvariant()
      } else { $null }
      appProcesses = $app
      tunnelProcessCount = @(Get-Process -Name cloudflared -ErrorAction SilentlyContinue).Count
      listeningPorts = @(Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue |
        Where-Object { $_.LocalPort -in 49117, 49118, 49217, 49218, 49281, 55217, 55218, 55219, 55221 } |
        Select-Object LocalAddress, LocalPort, OwningProcess)
      candidateApiLogTail = if (Test-Path -LiteralPath (Join-Path $runtimeHome 'Tools\AglitDevelopment\candidate-api.log')) {
        @(Get-Content -LiteralPath (Join-Path $runtimeHome 'Tools\AglitDevelopment\candidate-api.log') -Tail 40 | ForEach-Object { [string]$_ })
      } else { @() }
      candidateFirewallRules = @(Get-NetFirewallRule -Enabled True -Direction Inbound | Where-Object {
        $_.Name -like 'AglitCandidate*' -or $_.DisplayName -like '*Node*'
      } | ForEach-Object {
        $rule = $_
        $address = $rule | Get-NetFirewallAddressFilter
        $application = $rule | Get-NetFirewallApplicationFilter
        [ordered]@{ name = $rule.Name; action = [string]$rule.Action; profile = [string]$rule.Profile; program = $application.Program; localAddress = $address.LocalAddress; remoteAddress = $address.RemoteAddress }
      })
      freeMemoryMb = [math]::Round($os.FreePhysicalMemory / 1024)
      freeDiskGb = [math]::Round((Get-PSDrive C).Free / 1GB, 1)
    }
  }
  $readiness | ConvertTo-Json -Depth 8
  return
}

$result = Invoke-Command -VMName $VmName -Credential $cred -ScriptBlock {
  $runtimeProfileRoot = 'C:\Users\User'
  $appDataRoot = Join-Path $runtimeProfileRoot 'AppData\Roaming\Aglit AI'
  $stdoutPath = Join-Path $runtimeProfileRoot 'aglit-startup-stdout.log'
  $stderrPath = Join-Path $runtimeProfileRoot 'aglit-startup-stderr.log'
  $mainLogPath = Join-Path $appDataRoot 'logs\main.log'
  $bootstrapLogPath = Join-Path $appDataRoot 'bootstrap.log'
  $tunnelsPath = Join-Path $appDataRoot 'remote-access\user-tunnels.json'
  $mappingsPath = Join-Path $appDataRoot 'remote-access\mappings.json'

  $ports = Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue |
    Where-Object { $_.LocalPort -in 49117, 49118, 49217, 49218 } |
    Select-Object LocalPort, OwningProcess

  $health = try {
    Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:49117/health' -TimeoutSec 5 |
      Select-Object -ExpandProperty Content
  } catch {
    "ERR: $($_.Exception.Message)"
  }

  $remoteUserAccess = try {
    Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:49117/system/remote-user-access' -TimeoutSec 5 |
      Select-Object -ExpandProperty Content
  } catch {
    "ERR: $($_.Exception.Message)"
  }

  $os = Get-CimInstance Win32_OperatingSystem
  $startupTask = Get-ScheduledTask -TaskName 'Aglit AI Prod Startup' -ErrorAction SilentlyContinue
  $startupTaskInfo = Get-ScheduledTaskInfo -TaskName 'Aglit AI Prod Startup' -ErrorAction SilentlyContinue

  [ordered]@{
    guestUser = $env:USERNAME
    appProcesses = @(Get-Process -Name 'Aglit AI' -ErrorAction SilentlyContinue |
      Select-Object ProcessName, Id, StartTime, SessionId, Path)
    cloudflaredProcesses = @(Get-Process -Name 'cloudflared' -ErrorAction SilentlyContinue |
      Select-Object ProcessName, Id, StartTime, SessionId, Path)
    managedRunnerProcesses = @(
      Get-CimInstance Win32_Process -ErrorAction SilentlyContinue |
        Where-Object { $_.CommandLine -like '*Start Aglit AI Prod*' } |
        Select-Object Name, ProcessId, SessionId, ExecutablePath, CommandLine
    )
    startupTask = if ($startupTask) {
      [ordered]@{
        state = [string]$startupTask.State
        principalUserId = [string]$startupTask.Principal.UserId
        principalLogonType = [string]$startupTask.Principal.LogonType
        lastRunTime = $startupTaskInfo.LastRunTime
        lastTaskResult = $startupTaskInfo.LastTaskResult
      }
    } else {
      $null
    }
    temporaryRecoveryTaskExists = [bool](Get-ScheduledTask -TaskName 'Aglit AI Prod Interactive Recovery' -ErrorAction SilentlyContinue)
    ports = @($ports)
    health = $health
    remoteUserAccess = $remoteUserAccess
    freePhysicalMemoryKb = [long]$os.FreePhysicalMemory
    totalVisibleMemoryKb = [long]$os.TotalVisibleMemorySize
    processorCount = [Environment]::ProcessorCount
    affinityMaskMachine = [Environment]::GetEnvironmentVariable('AGLIT_MANAGED_APP_AFFINITY_MASK', 'Machine')
    affinityCpuMachine = [Environment]::GetEnvironmentVariable('AGLIT_MANAGED_APP_CPU', 'Machine')
    startupStdoutTail = if (Test-Path -LiteralPath $stdoutPath) {
      @(Get-Content -LiteralPath $stdoutPath -Tail 80 | ForEach-Object { [string]$_ })
    } else {
      @()
    }
    startupStderrTail = if (Test-Path -LiteralPath $stderrPath) {
      @(Get-Content -LiteralPath $stderrPath -Tail 120 | ForEach-Object { [string]$_ })
    } else {
      @()
    }
    mainLogTail = if (Test-Path -LiteralPath $mainLogPath) {
      @(Get-Content -LiteralPath $mainLogPath -Tail 120 | ForEach-Object { [string]$_ })
    } else {
      @()
    }
    bootstrapLogTail = if (Test-Path -LiteralPath $bootstrapLogPath) {
      @(Get-Content -LiteralPath $bootstrapLogPath -Tail 80 | ForEach-Object { [string]$_ })
    } else {
      @()
    }
    userTunnels = if (Test-Path -LiteralPath $tunnelsPath) {
      [string](Get-Content -LiteralPath $tunnelsPath -Raw)
    } else {
      ''
    }
    mappings = if (Test-Path -LiteralPath $mappingsPath) {
      [string](Get-Content -LiteralPath $mappingsPath -Raw)
    } else {
      ''
    }
  }
}

$result | ConvertTo-Json -Depth 8
