param(
  [Parameter(Mandatory = $true)]
  [string]$VmName,
  [Parameter(Mandatory = $true)]
  [string]$HostSource,
  [string]$GuestUser = 'aglit',
  [string]$GuestPassword = 'REDACTED_GUEST_PASSWORD',
  [string]$ManagedDeviceId = '',
  [string]$ManagedDeviceName = '',
  [string]$ManagedDevicePrivateKeyBase64 = '',
  [switch]$UnpackedRuntimeOnly,
  [int]$LaunchWaitSeconds = 8
)

$ErrorActionPreference = 'Stop'

function New-GuestCredential {
  param(
    [string]$User,
    [string]$Password
  )

  return New-Object System.Management.Automation.PSCredential(
    $User,
    (ConvertTo-SecureString $Password -AsPlainText -Force)
  )
}

function Get-GuestCredentialCandidates {
  param(
    [string]$PreferredUser,
    [string]$Password
  )

  $candidates = New-Object System.Collections.Generic.List[object]
  $seen = @{}
  foreach ($user in @($PreferredUser, 'User', 'aglit')) {
    if ([string]::IsNullOrWhiteSpace($user)) {
      continue
    }
    $normalized = $user.ToLowerInvariant()
    if ($seen.ContainsKey($normalized)) {
      continue
    }
    $seen[$normalized] = $true
    $candidates.Add([pscustomobject]@{
      User = $user
      Credential = New-GuestCredential -User $user -Password $Password
    }) | Out-Null
  }

  return $candidates
}

function Invoke-GuestCommandWithRetry {
  param(
    [string]$VmName,
    [System.Management.Automation.PSCredential]$Credential,
    [scriptblock]$ScriptBlock,
    [object[]]$ArgumentList = @(),
    [int]$MaxAttempts = 5
  )

  $lastError = $null
  for ($attempt = 1; $attempt -le $MaxAttempts; $attempt++) {
    try {
      return Invoke-Command -VMName $VmName -Credential $Credential -ScriptBlock $ScriptBlock -ArgumentList $ArgumentList -ErrorAction Stop
    } catch {
      $lastError = $_
      if ($attempt -ge $MaxAttempts) {
        break
      }
      Start-Sleep -Seconds ([Math]::Min(8, $attempt * 2))
    }
  }

  throw $lastError
}

function New-GuestPSSessionWithRetry {
  param(
    [string]$VmName,
    [System.Management.Automation.PSCredential]$Credential,
    [int]$MaxAttempts = 5
  )

  $lastError = $null
  for ($attempt = 1; $attempt -le $MaxAttempts; $attempt++) {
    try {
      return New-PSSession -VMName $VmName -Credential $Credential -ErrorAction Stop
    } catch {
      $lastError = $_
      if ($attempt -ge $MaxAttempts) {
        break
      }
      Start-Sleep -Seconds ([Math]::Min(8, $attempt * 2))
    }
  }

  throw $lastError
}

function Resolve-WorkingGuestCredential {
  param(
    [string]$VmName,
    [object[]]$Candidates
  )

  $errors = New-Object System.Collections.Generic.List[string]
  foreach ($candidate in $Candidates) {
    try {
      Invoke-GuestCommandWithRetry -VmName $VmName -Credential $candidate.Credential -ScriptBlock { $env:USERNAME } -MaxAttempts 2 | Out-Null
      return $candidate
    } catch {
      $errors.Add(("{0}: {1}" -f $candidate.User, $_.Exception.Message)) | Out-Null
    }
  }

  throw "Unable to establish PowerShell Direct session with any guest credential candidate. $($errors -join ' | ')"
}

function Copy-AppArtifactToGuest {
  param(
    [string]$VmName,
    [System.Management.Automation.PSCredential]$Credential,
    [string]$HostSource,
    [string]$GuestTempPath
  )

  $session = $null
  try {
    $session = New-GuestPSSessionWithRetry -VmName $VmName -Credential $Credential
    $guestTempDir = Split-Path -Parent $GuestTempPath
    Invoke-Command -Session $session -ArgumentList $guestTempDir -ScriptBlock {
      param($TempDir)
      if (-not (Test-Path -LiteralPath $TempDir)) {
        New-Item -ItemType Directory -Path $TempDir -Force | Out-Null
      }
    } | Out-Null
    $copyArgs = @{
      Path = $HostSource
      Destination = $GuestTempPath
      ToSession = $session
      Force = $true
    }
    if (Test-Path -LiteralPath $HostSource -PathType Container) {
      $copyArgs.Recurse = $true
    }
    Copy-Item @copyArgs
    return 'powershell-direct-copy-item'
  } finally {
    if ($session) {
      Remove-PSSession $session
    }
  }
}

if (-not (Test-Path -LiteralPath $HostSource)) {
  throw "Host source not found: $HostSource"
}

$hostSourceIsDirectory = Test-Path -LiteralPath $HostSource -PathType Container

$guestService = Get-VMIntegrationService -VMName $VmName -Name 'Guest Service Interface' -ErrorAction Stop
if (-not $guestService.Enabled) {
  Enable-VMIntegrationService -VMName $VmName -Name 'Guest Service Interface'
}

$credCandidates = Get-GuestCredentialCandidates -PreferredUser $GuestUser -Password $GuestPassword
$guestAccess = Resolve-WorkingGuestCredential -VmName $VmName -Candidates $credCandidates
$cred = $guestAccess.Credential
$resolvedGuestUser = [string]$guestAccess.User

$guestStateJson = Invoke-GuestCommandWithRetry -VmName $VmName -Credential $cred -ScriptBlock {
  $usersRoot = 'C:\Users'
  $credentialProfileRoot = Join-Path $usersRoot $using:resolvedGuestUser
  if (-not (Test-Path -LiteralPath $credentialProfileRoot)) {
    $credentialProfileRoot = Get-ChildItem -Path $usersRoot -Directory -ErrorAction Stop |
      Where-Object { $_.Name -ieq $using:resolvedGuestUser -or $_.Name -like "$($using:resolvedGuestUser).*" } |
      Sort-Object Name |
      Select-Object -First 1 -ExpandProperty FullName
  }
  if ([string]::IsNullOrWhiteSpace($credentialProfileRoot)) {
    throw "Unable to resolve profile root for guest user '$($using:resolvedGuestUser)'."
  }

  $appCandidates = Get-ChildItem -Path $usersRoot -Directory -ErrorAction Stop |
    ForEach-Object { Join-Path $_.FullName 'Apps' } |
    Where-Object { Test-Path $_ } |
    ForEach-Object {
      Get-ChildItem -Path $_ -Filter 'Aglit AI.exe' -File -Recurse -ErrorAction SilentlyContinue
    } |
    Sort-Object LastWriteTimeUtc -Descending

  $preferredRuntimeUserNames = @('User', $using:resolvedGuestUser, 'aglit')
  $runtimeAppExe = $null
  foreach ($preferredUserName in $preferredRuntimeUserNames) {
    $runtimeAppExe = $appCandidates | Where-Object {
      $_.FullName -like "C:\Users\$preferredUserName\Apps\Aglit AI Prod\Aglit AI.exe" -or
      $_.FullName -like "C:\Users\$preferredUserName.*\Apps\Aglit AI Prod\Aglit AI.exe"
    } | Select-Object -First 1
    if ($runtimeAppExe) {
      break
    }
  }
  if (-not $runtimeAppExe) {
    $runtimeAppExe = $appCandidates | Select-Object -First 1
  }
  if (-not $runtimeAppExe) {
    throw 'Unable to find any existing Aglit AI.exe inside the guest.'
  }

  $runtimeProfileRoot = Split-Path -Parent (Split-Path -Parent (Split-Path -Parent $runtimeAppExe.FullName))
  $runtimeUserName = Split-Path -Leaf $runtimeProfileRoot
  $canonicalAppRoot = Join-Path $runtimeProfileRoot 'Apps\Aglit AI Prod'
  $canonicalAppExe = Join-Path $canonicalAppRoot 'Aglit AI.exe'
  $canonicalAppAsar = Join-Path $canonicalAppRoot 'resources\app.asar'
  $canonicalUnpackedDistElectron = Join-Path $canonicalAppRoot 'resources\app.asar.unpacked\dist-electron'
  $credentialStartupDir = Join-Path $credentialProfileRoot 'AppData\Roaming\Microsoft\Windows\Start Menu\Programs\Startup'
  $runtimeStartupDir = Join-Path $runtimeProfileRoot 'AppData\Roaming\Microsoft\Windows\Start Menu\Programs\Startup'

  $tempLeaf = if ($using:hostSourceIsDirectory) {
    if ($using:UnpackedRuntimeOnly) {
      "managed-runtime-{0}" -f [guid]::NewGuid().ToString('N')
    } else {
      "managed-fast-{0}" -f [guid]::NewGuid().ToString('N')
    }
  } else {
    if ($using:UnpackedRuntimeOnly) {
      "managed-runtime-{0}.tar" -f [guid]::NewGuid().ToString('N')
    } else {
      "app-{0}.asar.new" -f [guid]::NewGuid().ToString('N')
    }
  }
  $tempPath = Join-Path $env:TEMP $tempLeaf
  $tempDir = Split-Path -Parent $tempPath
  if (-not (Test-Path $tempDir)) {
    New-Item -ItemType Directory -Path $tempDir -Force | Out-Null
  }

  Get-Process -Name 'Aglit AI' -ErrorAction SilentlyContinue | Stop-Process -Force
  Get-Process -Name 'cloudflared' -ErrorAction SilentlyContinue | Stop-Process -Force

  [ordered]@{
    guestUser = $using:resolvedGuestUser
    credentialProfileRoot = $credentialProfileRoot
    runtimeUserName = $runtimeUserName
    runtimeProfileRoot = $runtimeProfileRoot
    seedAppRoot = Split-Path -Parent $runtimeAppExe.FullName
    credentialStartupDir = $credentialStartupDir
    appExe = $canonicalAppExe
    appAsar = $canonicalAppAsar
    appUnpackedDistElectron = $canonicalUnpackedDistElectron
    startupDir = $runtimeStartupDir
    tempPath = $tempPath
  } | ConvertTo-Json -Compress
}

$guestState = $guestStateJson | ConvertFrom-Json

$guestTemp = [string]$guestState.tempPath
$guestDest = [string]$guestState.appAsar
$guestUnpackedDistElectron = [string]$guestState.appUnpackedDistElectron
$guestAppExe = [string]$guestState.appExe
$guestSeedAppRoot = [string]$guestState.seedAppRoot
$guestRuntimeUserName = [string]$guestState.runtimeUserName
$guestRuntimeProfileRoot = [string]$guestState.runtimeProfileRoot
$guestCredentialStartupDir = [string]$guestState.credentialStartupDir
$guestStartupDir = [string]$guestState.startupDir

if ([string]::IsNullOrWhiteSpace($guestTemp) -or [string]::IsNullOrWhiteSpace($guestDest) -or [string]::IsNullOrWhiteSpace($guestAppExe) -or [string]::IsNullOrWhiteSpace($guestUnpackedDistElectron) -or [string]::IsNullOrWhiteSpace($guestRuntimeUserName) -or [string]::IsNullOrWhiteSpace($guestRuntimeProfileRoot) -or [string]::IsNullOrWhiteSpace($guestStartupDir) -or [string]::IsNullOrWhiteSpace($guestCredentialStartupDir)) {
  throw "Guest path discovery failed. appExe='$guestAppExe' appAsar='$guestDest' unpacked='$guestUnpackedDistElectron' runtimeUser='$guestRuntimeUserName' runtimeProfile='$guestRuntimeProfileRoot' startupDir='$guestStartupDir' credentialStartupDir='$guestCredentialStartupDir' tempPath='$guestTemp'"
}

$copyMethod = Copy-AppArtifactToGuest -VmName $VmName -Credential $cred -HostSource $HostSource -GuestTempPath $guestTemp

$result = Invoke-GuestCommandWithRetry -VmName $VmName -Credential $cred -ScriptBlock {
  param($payloadJson)

  $payload = $payloadJson | ConvertFrom-Json
  $exePath = [string]$payload.exePath
  $tempPath = [string]$payload.tempPath
  $destPath = [string]$payload.destPath
  $destUnpackedDistElectron = [string]$payload.destUnpackedDistElectron
  $seedAppRoot = [string]$payload.seedAppRoot
  $runtimeUserName = [string]$payload.runtimeUserName
  $runtimeProfileRoot = [string]$payload.runtimeProfileRoot
  $credentialStartupDir = [string]$payload.credentialStartupDir
  $startupDir = [string]$payload.startupDir
  $guestPassword = [string]$payload.guestPassword
  $launchWaitSeconds = [int]$payload.launchWaitSeconds
  $hostSourceIsDirectory = [bool]$payload.hostSourceIsDirectory
  $unpackedRuntimeOnly = [bool]$payload.unpackedRuntimeOnly
  $managedDeviceId = [string]$payload.managedDeviceId
  $managedDeviceName = [string]$payload.managedDeviceName
  $managedDevicePrivateKeyBase64 = [string]$payload.managedDevicePrivateKeyBase64

  $deadline = (Get-Date).AddSeconds(20)
  while ((Get-Process -Name 'Aglit AI' -ErrorAction SilentlyContinue) -and (Get-Date) -lt $deadline) {
    Start-Sleep -Milliseconds 500
  }

  $privacyPolicyKey = 'HKLM:\SOFTWARE\Policies\Microsoft\Windows\AppPrivacy'
  New-Item -Path $privacyPolicyKey -Force | Out-Null
  New-ItemProperty -Path $privacyPolicyKey -Name 'LetAppsAccessCamera' -PropertyType DWord -Value 2 -Force | Out-Null
  New-ItemProperty -Path $privacyPolicyKey -Name 'LetAppsAccessMicrophone' -PropertyType DWord -Value 2 -Force | Out-Null

  foreach ($capability in @('webcam', 'microphone')) {
    $consentRoot = "HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\CapabilityAccessManager\ConsentStore\$capability"
    $nonPackagedRoot = Join-Path $consentRoot 'NonPackaged'
    New-Item -Path $consentRoot -Force | Out-Null
    New-ItemProperty -Path $consentRoot -Name 'Value' -PropertyType String -Value 'Deny' -Force | Out-Null
    New-Item -Path $nonPackagedRoot -Force | Out-Null
    New-ItemProperty -Path $nonPackagedRoot -Name 'Value' -PropertyType String -Value 'Deny' -Force | Out-Null
  }

  $appRoot = Split-Path -Parent $exePath
  $appResourcesDir = Split-Path -Parent $destPath
  $appRuntimeRoot = Split-Path -Parent $destUnpackedDistElectron
  $runtimeUserDataRoot = Join-Path $runtimeProfileRoot 'AppData\Roaming\Aglit AI'
  if (-not (Test-Path -LiteralPath $runtimeUserDataRoot)) {
    New-Item -ItemType Directory -Path $runtimeUserDataRoot -Force | Out-Null
  }
  $systemSettingsPath = Join-Path $runtimeUserDataRoot 'systemSettings.json'
  if (-not [string]::IsNullOrWhiteSpace($managedDevicePrivateKeyBase64)) {
    $privateKeyPath = Join-Path $runtimeUserDataRoot 'app-rsa-key.pem'
    $privateKeyBytes = [System.Convert]::FromBase64String($managedDevicePrivateKeyBase64)
    [System.IO.File]::WriteAllBytes($privateKeyPath, $privateKeyBytes)
  }
  if (-not [string]::IsNullOrWhiteSpace($managedDeviceId) -or -not [string]::IsNullOrWhiteSpace($managedDeviceName)) {
    $existingSystemSettings = $null
    if (Test-Path -LiteralPath $systemSettingsPath) {
      try {
        $existingRaw = Get-Content -LiteralPath $systemSettingsPath -Raw -ErrorAction Stop
        if (-not [string]::IsNullOrWhiteSpace($existingRaw)) {
          $existingSystemSettings = $existingRaw | ConvertFrom-Json -Depth 50
        }
      } catch {}
    }
    if ($null -eq $existingSystemSettings) {
      $existingSystemSettings = [pscustomobject]@{}
    }
    if (-not $existingSystemSettings.PSObject.Properties['settings']) {
      $existingSystemSettings | Add-Member -NotePropertyName settings -NotePropertyValue ([pscustomobject]@{})
    }
    $settingsObject = $existingSystemSettings.settings
    if ($null -eq $settingsObject) {
      $settingsObject = [pscustomobject]@{}
      $existingSystemSettings | Add-Member -NotePropertyName settings -NotePropertyValue $settingsObject -Force
    }
    $settingsObject | Add-Member -NotePropertyName enableAnywhereAccess -NotePropertyValue $true -Force
    $settingsObject | Add-Member -NotePropertyName isDemoComputer -NotePropertyValue $true -Force
    $settingsObject | Add-Member -NotePropertyName demoModeEnabled -NotePropertyValue $true -Force
    if (-not [string]::IsNullOrWhiteSpace($managedDeviceId)) {
      $settingsObject | Add-Member -NotePropertyName remoteAccessDeviceId -NotePropertyValue $managedDeviceId -Force
    }
    if (-not [string]::IsNullOrWhiteSpace($managedDeviceName)) {
      $settingsObject | Add-Member -NotePropertyName remoteAccessDeviceName -NotePropertyValue $managedDeviceName -Force
    }
    $settingsObject | Add-Member -NotePropertyName updatedAt -NotePropertyValue ([DateTime]::UtcNow.ToString('o')) -Force
    $existingSystemSettings | ConvertTo-Json -Depth 50 | Set-Content -LiteralPath $systemSettingsPath -Encoding UTF8
  }
  function Remove-DirectoryRobust {
    param(
      [string]$Path
    )

    if (-not (Test-Path -LiteralPath $Path)) {
      return
    }

    & cmd.exe /d /c "rmdir /s /q `"$Path`"" | Out-Null
    if (Test-Path -LiteralPath $Path) {
      Remove-Item -LiteralPath $Path -Recurse -Force -ErrorAction SilentlyContinue
    }
  }

  function Grant-RuntimeAppAccess {
    param(
      [string]$RootPath,
      [string]$UserName,
      [string[]]$CriticalPaths = @()
    )

    if ([string]::IsNullOrWhiteSpace($RootPath) -or -not (Test-Path -LiteralPath $RootPath)) {
      return
    }
    if ([string]::IsNullOrWhiteSpace($UserName)) {
      return
    }

    $resolvedAccount = $null
    try {
      $resolvedAccount = ([System.Security.Principal.NTAccount]$UserName).Translate(
        [System.Security.Principal.SecurityIdentifier]
      ).Translate([System.Security.Principal.NTAccount]).Value
    } catch {
      $resolvedAccount = $UserName
    }

    $targets = New-Object System.Collections.Generic.List[string]
    $targets.Add($RootPath) | Out-Null
    foreach ($candidate in $CriticalPaths) {
      if ([string]::IsNullOrWhiteSpace($candidate) -or -not (Test-Path -LiteralPath $candidate)) {
        continue
      }
      if (-not $targets.Contains($candidate)) {
        $targets.Add($candidate) | Out-Null
      }
    }

    foreach ($targetPath in $targets) {
      & takeown.exe /F $targetPath /A | Out-Null
      if ($LASTEXITCODE -ne 0) {
        throw "Failed to take ownership of $targetPath"
      }

      & icacls.exe $targetPath /inheritance:e /C | Out-Null
      if ($LASTEXITCODE -ne 0) {
        throw "Failed to enable inheritance for $targetPath"
      }

      & icacls.exe $targetPath /grant:r "${resolvedAccount}:(F)" /grant "SYSTEM:(F)" /grant "Administrators:(F)" /C | Out-Null
      if ($LASTEXITCODE -ne 0) {
        throw "Failed to grant direct access for $targetPath"
      }

      if ((Get-Item -LiteralPath $targetPath -Force).PSIsContainer) {
        & icacls.exe $targetPath /grant:r "${resolvedAccount}:(OI)(CI)(F)" /grant "SYSTEM:(OI)(CI)F" /grant "Administrators:(OI)(CI)F" /C | Out-Null
        if ($LASTEXITCODE -ne 0) {
          throw "Failed to grant inheritable access for $targetPath"
        }
      }
    }
  }

  function Ensure-WindowsRuntimeNodeModules {
    param(
      [string]$NodeModulesRoot
    )

    if ([string]::IsNullOrWhiteSpace($NodeModulesRoot)) {
      return
    }

    $requiredChecks = @(
      '@aglit-ai\sdk\package.json',
      '@aglit-ai\types\package.json',
      '@modelcontextprotocol\sdk\package.json',
      'cloudflared\package.json',
      'sharp\package.json',
      'ws\package.json',
      'better-sqlite3\package.json',
      'semver\package.json',
      'detect-libc\package.json',
      '@img\colour\package.json',
      '@img\sharp-win32-x64\sharp.node',
      '@img\sharp-libvips-win32-x64\package.json'
    )
    $isComplete = $true
    foreach ($relativePath in $requiredChecks) {
      if (-not (Test-Path -LiteralPath (Join-Path $NodeModulesRoot $relativePath))) {
        $isComplete = $false
        break
      }
    }
    if ($isComplete) {
      return
    }

    $npmCmd = (Get-Command npm.cmd -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Source -First 1)
    if ([string]::IsNullOrWhiteSpace($npmCmd)) {
      throw 'npm.cmd is required on the Windows guest to repair runtime node_modules.'
    }

    $stageRoot = Join-Path $env:TEMP ('aglit-runtime-stage-' + [guid]::NewGuid().ToString('N'))
    $backupRoot = "$NodeModulesRoot.pre-repair"
    $stageNodeModulesRoot = Join-Path $stageRoot 'node_modules'
    $publicPackages = @(
      '@modelcontextprotocol/sdk',
      'ajv',
      'ajv-formats',
      'better-sqlite3',
      'cloudflared',
      'debug',
      'detect-libc',
      'electron',
      'node-pty',
      'playwright',
      'playwright-core',
      'playwright-extra',
      'semver',
      'sharp@0.34.5',
      'ws@8.18.3',
      '@img/colour',
      '@img/sharp-win32-x64@0.34.5',
      '@img/sharp-libvips-win32-x64@1.2.4'
    )

    Remove-DirectoryRobust -Path $stageRoot
    Remove-DirectoryRobust -Path $backupRoot
    New-Item -ItemType Directory -Path $stageRoot -Force | Out-Null
    '{"name":"aglit-runtime-stage","private":true}' |
      Set-Content -LiteralPath (Join-Path $stageRoot 'package.json') -Encoding UTF8

    Push-Location $stageRoot
    try {
      & $npmCmd install --no-package-lock @publicPackages | Out-Null
      if ($LASTEXITCODE -ne 0) {
        throw "npm install failed with exit code $LASTEXITCODE"
      }
    } finally {
      Pop-Location
    }

    foreach ($scope in @('@aglit-ai', '@hurdlegroup')) {
      $sourceScope = Join-Path $NodeModulesRoot $scope
      if (-not (Test-Path -LiteralPath $sourceScope)) {
        continue
      }
      $targetScope = Join-Path $stageNodeModulesRoot $scope
      New-Item -ItemType Directory -Path $targetScope -Force | Out-Null
      Get-ChildItem -LiteralPath $sourceScope -Force -ErrorAction SilentlyContinue | ForEach-Object {
        Copy-Item -LiteralPath $_.FullName -Destination (Join-Path $targetScope $_.Name) -Recurse -Force
      }
    }

    if (Test-Path -LiteralPath $NodeModulesRoot) {
      Move-Item -LiteralPath $NodeModulesRoot -Destination $backupRoot -Force
    }
    Move-Item -LiteralPath $stageNodeModulesRoot -Destination $NodeModulesRoot -Force
    Remove-DirectoryRobust -Path $stageRoot
  }

  if (-not (Test-Path -LiteralPath $appRoot)) {
    if ([string]::IsNullOrWhiteSpace($seedAppRoot) -or -not (Test-Path -LiteralPath $seedAppRoot)) {
      throw "Runtime app root is missing and no seed app root is available. target=$appRoot seed=$seedAppRoot"
    }
    $appRootParent = Split-Path -Parent $appRoot
    if (-not (Test-Path -LiteralPath $appRootParent)) {
      New-Item -ItemType Directory -Path $appRootParent -Force | Out-Null
    }
    Copy-Item -LiteralPath $seedAppRoot -Destination $appRoot -Recurse -Force
  }
  if (-not (Test-Path -LiteralPath $appResourcesDir)) {
    New-Item -ItemType Directory -Path $appResourcesDir -Force | Out-Null
  }
  if (-not (Test-Path -LiteralPath (Split-Path -Parent $destUnpackedDistElectron))) {
    New-Item -ItemType Directory -Path (Split-Path -Parent $destUnpackedDistElectron) -Force | Out-Null
  }

  foreach ($stalePath in @(
    (Join-Path $credentialStartupDir 'Bridge To User.cmd'),
    (Join-Path $startupDir 'Bridge To User.cmd')
  )) {
    if (-not [string]::IsNullOrWhiteSpace($stalePath) -and (Test-Path -LiteralPath $stalePath)) {
      Remove-Item -LiteralPath $stalePath -Force -ErrorAction SilentlyContinue
    }
  }
  if ($credentialStartupDir -ne $startupDir) {
    $staleCredentialStart = Join-Path $credentialStartupDir 'Start Aglit AI Prod.cmd'
    if (Test-Path -LiteralPath $staleCredentialStart) {
      Remove-Item -LiteralPath $staleCredentialStart -Force -ErrorAction SilentlyContinue
    }
  }

  if ($hostSourceIsDirectory) {
    if ($unpackedRuntimeOnly) {
      $incomingRuntimeRoot = $null
      foreach ($candidate in @(
        (Join-Path $tempPath 'app.asar.unpacked'),
        (Join-Path $tempPath 'resources\app.asar.unpacked')
      )) {
        if (Test-Path -LiteralPath $candidate) {
          $incomingRuntimeRoot = $candidate
          break
        }
      }
      $incomingDistElectron = Join-Path $tempPath 'dist-electron'
      if (-not (Test-Path -LiteralPath $incomingDistElectron)) {
        $directDesktopMain = Join-Path $tempPath 'desktop-app\electron\main.js'
        if (Test-Path -LiteralPath $directDesktopMain) {
          $incomingDistElectron = $tempPath
        }
      }
      if (-not (Test-Path -LiteralPath $incomingDistElectron)) {
        $incomingDistElectron = Join-Path $tempPath 'app.asar.unpacked\dist-electron'
      }
      if (-not (Test-Path -LiteralPath $incomingDistElectron)) {
        $incomingDistElectron = Join-Path $tempPath 'resources\app.asar.unpacked\dist-electron'
      }
      if (-not (Test-Path -LiteralPath $incomingDistElectron)) {
        throw "Managed runtime-only payload is missing dist-electron at $tempPath"
      }

      if (-not [string]::IsNullOrWhiteSpace($incomingRuntimeRoot) -and (Test-Path -LiteralPath $incomingRuntimeRoot)) {
        Remove-DirectoryRobust -Path $appRuntimeRoot
        if (-not (Test-Path -LiteralPath $appResourcesDir)) {
          New-Item -ItemType Directory -Path $appResourcesDir -Force | Out-Null
        }
        Move-Item -LiteralPath $incomingRuntimeRoot -Destination $appRuntimeRoot -Force
        if (
          -not [string]::IsNullOrWhiteSpace($incomingDistElectron) -and
          (Test-Path -LiteralPath $incomingDistElectron) -and
          ((Resolve-Path -LiteralPath $incomingDistElectron).Path -ne (Resolve-Path -LiteralPath (Join-Path $appRuntimeRoot 'dist-electron') -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Path -First 1))
        ) {
          Remove-DirectoryRobust -Path $destUnpackedDistElectron
          $destUnpackedParent = Split-Path -Parent $destUnpackedDistElectron
          if (-not (Test-Path -LiteralPath $destUnpackedParent)) {
            New-Item -ItemType Directory -Path $destUnpackedParent -Force | Out-Null
          }
          Move-Item -LiteralPath $incomingDistElectron -Destination $destUnpackedDistElectron -Force
        }
      } else {
        Remove-DirectoryRobust -Path $destUnpackedDistElectron
        $destUnpackedParent = Split-Path -Parent $destUnpackedDistElectron
        if (-not (Test-Path -LiteralPath $destUnpackedParent)) {
          New-Item -ItemType Directory -Path $destUnpackedParent -Force | Out-Null
        }
        Move-Item -LiteralPath $incomingDistElectron -Destination $destUnpackedDistElectron -Force
      }
      Remove-Item -LiteralPath $tempPath -Recurse -Force -ErrorAction SilentlyContinue
    } else {
      $incomingAsar = $null
      foreach ($candidate in @(
        (Join-Path $tempPath 'app.asar'),
        (Join-Path $tempPath 'resources\app.asar')
      )) {
        if (Test-Path -LiteralPath $candidate) {
          $incomingAsar = $candidate
          break
        }
      }
      if (-not $incomingAsar) {
        $incomingAsarMatch = Get-ChildItem -Path $tempPath -Recurse -Force -ErrorAction SilentlyContinue |
          Where-Object { -not $_.PSIsContainer -and $_.Name -eq 'app.asar' } |
          Select-Object -First 1
        if ($incomingAsarMatch) {
          $incomingAsar = $incomingAsarMatch.FullName
        }
      }

      $incomingDistElectron = $null
      foreach ($candidate in @(
        (Join-Path $tempPath 'dist-electron'),
        (Join-Path $tempPath 'app.asar.unpacked\dist-electron'),
        (Join-Path $tempPath 'resources\app.asar.unpacked\dist-electron')
      )) {
        if (Test-Path -LiteralPath $candidate) {
          $incomingDistElectron = $candidate
          break
        }
      }
      if (-not $incomingDistElectron) {
        $mainCandidate = Get-ChildItem -Path $tempPath -Recurse -Force -ErrorAction SilentlyContinue |
          Where-Object { -not $_.PSIsContainer -and $_.Name -eq 'main.js' -and $_.FullName -like '*dist-electron*desktop-app*electron*' } |
          Select-Object -First 1
        if ($mainCandidate) {
          $incomingDistElectron = Split-Path -Parent (Split-Path -Parent (Split-Path -Parent $mainCandidate.FullName))
        }
      }

      if (-not [string]::IsNullOrWhiteSpace($incomingAsar) -and (Test-Path -LiteralPath $incomingAsar)) {
        Move-Item -LiteralPath $incomingAsar -Destination $destPath -Force
        if (-not [string]::IsNullOrWhiteSpace($incomingDistElectron) -and (Test-Path -LiteralPath $incomingDistElectron)) {
          Remove-DirectoryRobust -Path $destUnpackedDistElectron
          $destUnpackedParent = Split-Path -Parent $destUnpackedDistElectron
          if (-not (Test-Path -LiteralPath $destUnpackedParent)) {
            New-Item -ItemType Directory -Path $destUnpackedParent -Force | Out-Null
          }
          Move-Item -LiteralPath $incomingDistElectron -Destination $destUnpackedDistElectron -Force
        }
      } else {
        $plainResourcesRoot = $tempPath
        if (Test-Path -LiteralPath (Join-Path $tempPath 'resources')) {
          $plainResourcesRoot = Join-Path $tempPath 'resources'
        }
        if (-not (Test-Path -LiteralPath (Join-Path $plainResourcesRoot 'app'))) {
          throw "Managed fast payload is missing both app.asar and plain-file resources/app at $tempPath"
        }
        Remove-DirectoryRobust -Path $appResourcesDir
        $appResourcesParent = Split-Path -Parent $appResourcesDir
        if (-not (Test-Path -LiteralPath $appResourcesParent)) {
          New-Item -ItemType Directory -Path $appResourcesParent -Force | Out-Null
        }
        Move-Item -LiteralPath $plainResourcesRoot -Destination $appResourcesDir -Force
      }
      Remove-Item -LiteralPath $tempPath -Recurse -Force -ErrorAction SilentlyContinue
    }
  } else {
    if ($unpackedRuntimeOnly) {
      $extractRoot = "$tempPath.extracted"
      if (Test-Path -LiteralPath $extractRoot) {
        Remove-Item -LiteralPath $extractRoot -Recurse -Force
      }
      New-Item -ItemType Directory -Path $extractRoot -Force | Out-Null
      & tar.exe -xf $tempPath -C $extractRoot
      if ($LASTEXITCODE -ne 0) {
        throw "Failed to extract managed runtime archive: $tempPath"
      }

      $incomingRuntimeRoot = $null
      foreach ($candidate in @(
        (Join-Path $extractRoot 'app.asar.unpacked'),
        (Join-Path $extractRoot 'resources\app.asar.unpacked')
      )) {
        if (Test-Path -LiteralPath $candidate) {
          $incomingRuntimeRoot = $candidate
          break
        }
      }
      $incomingDistElectron = Join-Path $extractRoot 'dist-electron'
      if (-not (Test-Path -LiteralPath $incomingDistElectron)) {
        $directDesktopMain = Join-Path $extractRoot 'desktop-app\electron\main.js'
        if (Test-Path -LiteralPath $directDesktopMain) {
          $incomingDistElectron = $extractRoot
        }
      }
      if (-not (Test-Path -LiteralPath $incomingDistElectron)) {
        $incomingDistElectron = Join-Path $extractRoot 'app.asar.unpacked\dist-electron'
      }
      if (-not (Test-Path -LiteralPath $incomingDistElectron)) {
        $incomingDistElectron = Join-Path $extractRoot 'resources\app.asar.unpacked\dist-electron'
      }
      if (-not (Test-Path -LiteralPath $incomingDistElectron)) {
        throw "Managed runtime archive is missing dist-electron at $extractRoot"
      }

      if (-not [string]::IsNullOrWhiteSpace($incomingRuntimeRoot) -and (Test-Path -LiteralPath $incomingRuntimeRoot)) {
        Remove-DirectoryRobust -Path $appRuntimeRoot
        if (-not (Test-Path -LiteralPath $appResourcesDir)) {
          New-Item -ItemType Directory -Path $appResourcesDir -Force | Out-Null
        }
        Move-Item -LiteralPath $incomingRuntimeRoot -Destination $appRuntimeRoot -Force
        if (
          -not [string]::IsNullOrWhiteSpace($incomingDistElectron) -and
          (Test-Path -LiteralPath $incomingDistElectron) -and
          ((Resolve-Path -LiteralPath $incomingDistElectron).Path -ne (Resolve-Path -LiteralPath (Join-Path $appRuntimeRoot 'dist-electron') -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Path -First 1))
        ) {
          Remove-DirectoryRobust -Path $destUnpackedDistElectron
          $destUnpackedParent = Split-Path -Parent $destUnpackedDistElectron
          if (-not (Test-Path -LiteralPath $destUnpackedParent)) {
            New-Item -ItemType Directory -Path $destUnpackedParent -Force | Out-Null
          }
          Move-Item -LiteralPath $incomingDistElectron -Destination $destUnpackedDistElectron -Force
        }
      } else {
        Remove-DirectoryRobust -Path $destUnpackedDistElectron
        $destUnpackedParent = Split-Path -Parent $destUnpackedDistElectron
        if (-not (Test-Path -LiteralPath $destUnpackedParent)) {
          New-Item -ItemType Directory -Path $destUnpackedParent -Force | Out-Null
        }
        Move-Item -LiteralPath $incomingDistElectron -Destination $destUnpackedDistElectron -Force
      }
      Remove-Item -LiteralPath $extractRoot -Recurse -Force -ErrorAction SilentlyContinue
      Remove-Item -LiteralPath $tempPath -Force -ErrorAction SilentlyContinue
    } else {
      Move-Item -LiteralPath $tempPath -Destination $destPath -Force
    }
  }

  Grant-RuntimeAppAccess -RootPath $appRoot -UserName $runtimeUserName -CriticalPaths @(
    $exePath,
    $destPath,
    $appResourcesDir,
    $appRuntimeRoot,
    (Join-Path $appRuntimeRoot 'dist-electron'),
    (Join-Path $appRuntimeRoot 'node_modules')
  )
  Ensure-WindowsRuntimeNodeModules -NodeModulesRoot (Join-Path $appRuntimeRoot 'node_modules')

  if (-not (Test-Path -LiteralPath $startupDir)) {
    New-Item -ItemType Directory -Path $startupDir -Force | Out-Null
  }
  $startupScriptPath = Join-Path $startupDir 'Start Aglit AI Prod.cmd'
  $startupRunnerPath = Join-Path $startupDir 'Start Aglit AI Prod.ps1'
  $startupLogPath = Join-Path $runtimeProfileRoot 'startup-marker.txt'
  $startupPowerShell = @'
$log = "__LOG__"
$exe = "__EXE__"
$wd = "__WD__"
$stdout = "__STDOUT__"
$stderr = "__STDERR__"
$managedDeviceId = "__MANAGED_DEVICE_ID__"
$managedDeviceName = "__MANAGED_DEVICE_NAME__"
Add-Content -Path $log -Value ("exe-exists=" + (Test-Path -LiteralPath $exe))
Add-Content -Path $log -Value ("wd-exists=" + (Test-Path -LiteralPath $wd))
try {
  foreach ($path in @($stdout, $stderr)) {
    if (Test-Path -LiteralPath $path) {
      Remove-Item -LiteralPath $path -Force -ErrorAction SilentlyContinue
    }
  }
  $mutex = New-Object System.Threading.Mutex($false, 'Global\AglitAIProdManagedStartup')
  if (-not $mutex.WaitOne(0)) {
    Add-Content -Path $log -Value "watchdog=already-running"
    exit 0
  }
  try {
    while ($true) {
      $existing = Get-Process -Name 'Aglit AI' -ErrorAction SilentlyContinue |
        Where-Object { $_.Path -eq $exe } |
        Select-Object -First 1
      if ($null -ne $existing) {
        Add-Content -Path $log -Value ("watching-existing-pid=" + $existing.Id)
        Wait-Process -Id $existing.Id -ErrorAction SilentlyContinue
        Start-Sleep -Seconds 5
        continue
      }
      $managedDeviceIdCmd = if (-not [string]::IsNullOrWhiteSpace($managedDeviceId)) {
        "set `"AGLIT_REMOTE_ACCESS_DEVICE_ID=$managedDeviceId`" && "
      } else {
        ''
      }
      $managedDeviceNameCmd = if (-not [string]::IsNullOrWhiteSpace($managedDeviceName)) {
        "set `"AGLIT_REMOTE_ACCESS_DEVICE_NAME=$managedDeviceName`" && "
      } else {
        ''
      }
      $cmdLine = "set NODE_ENV=production && set `"AGLIT_RUNTIME_MODE=production`" && set `"AGLIT_IS_PACKAGED=1`" && set `"AGLIT_MANAGED_DEVICE=1`" && set `"AGLIT_MANAGED_START_HIDDEN=1`" && set `"AGLIT_DISABLE_BACKGROUND_THROTTLING=1`" && set ELECTRON_ENABLE_LOGGING=1 && set ELECTRON_ENABLE_STACK_DUMPING=1 && ${managedDeviceIdCmd}${managedDeviceNameCmd}`"$exe`" --enable-logging --v=1 --aglit-managed-start-hidden 1>`"$stdout`" 2>`"$stderr`""
      $p = Start-Process -FilePath 'cmd.exe' -ArgumentList '/d', '/c', $cmdLine -WorkingDirectory $wd -PassThru
      Add-Content -Path $log -Value ("pid=" + $p.Id)
      Start-Sleep -Seconds 15
      $p.Refresh()
      Add-Content -Path $log -Value ("hasExited=" + $p.HasExited)
      if ($p.HasExited) {
        Add-Content -Path $log -Value ("exitCode=" + $p.ExitCode)
        Start-Sleep -Seconds 5
        continue
      }
      try {
        Get-NetTCPConnection -LocalPort 49117,49118,49120 -State Listen -ErrorAction SilentlyContinue | ForEach-Object {
          Add-Content -Path $log -Value ("listen=" + $_.LocalPort + ":" + $_.OwningProcess)
        }
      } catch {}
      Wait-Process -Id $p.Id -ErrorAction SilentlyContinue
      Start-Sleep -Seconds 5
    }
  } finally {
    $mutex.ReleaseMutex() | Out-Null
    $mutex.Dispose()
  }
} catch {
  Add-Content -Path $log -Value ("start-error=" + $_.Exception.Message)
}
'@
  $startupPowerShell = $startupPowerShell.Replace('__LOG__', $startupLogPath.Replace("'", "''"))
  $startupPowerShell = $startupPowerShell.Replace('__EXE__', $exePath.Replace("'", "''"))
  $startupPowerShell = $startupPowerShell.Replace('__WD__', $appRoot.Replace("'", "''"))
  $startupStdoutPath = Join-Path $runtimeProfileRoot 'aglit-startup-stdout.log'
  $startupStderrPath = Join-Path $runtimeProfileRoot 'aglit-startup-stderr.log'
  $startupPowerShell = $startupPowerShell.Replace('__STDOUT__', $startupStdoutPath.Replace("'", "''"))
  $startupPowerShell = $startupPowerShell.Replace('__STDERR__', $startupStderrPath.Replace("'", "''"))
  $managedDeviceIdForStartup = if ($null -ne $managedDeviceId) { $managedDeviceId } else { '' }
  $managedDeviceNameForStartup = if ($null -ne $managedDeviceName) { $managedDeviceName } else { '' }
  $startupPowerShell = $startupPowerShell.Replace('__MANAGED_DEVICE_ID__', $managedDeviceIdForStartup.Replace("'", "''"))
  $startupPowerShell = $startupPowerShell.Replace('__MANAGED_DEVICE_NAME__', $managedDeviceNameForStartup.Replace("'", "''"))
  Set-Content -LiteralPath $startupRunnerPath -Value $startupPowerShell -Encoding UTF8
  $startupScript = @"
@echo off
>> "$startupLogPath" echo ===== boot %DATE% %TIME% =====
powershell -NoProfile -ExecutionPolicy Bypass -File "$startupRunnerPath"
"@
  Set-Content -LiteralPath $startupScriptPath -Value $startupScript -Encoding ASCII
  $scheduledTaskName = 'Aglit AI Prod Startup'
  $scheduledTaskAction = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -ExecutionPolicy Bypass -File `"$startupRunnerPath`""
  $scheduledTaskTrigger = New-ScheduledTaskTrigger -AtLogOn -User $runtimeUserName
  $scheduledTaskSettings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1)
  Register-ScheduledTask -TaskName $scheduledTaskName -Action $scheduledTaskAction -Trigger $scheduledTaskTrigger -Settings $scheduledTaskSettings -User $runtimeUserName -Force | Out-Null
  $bridgePath = Join-Path $startupDir 'Bridge To User.cmd'
  if (Test-Path -LiteralPath $bridgePath) {
    Remove-Item -LiteralPath $bridgePath -Force
  }

  & net.exe user $runtimeUserName $guestPassword | Out-Null
  $winlogonKey = 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon'
  New-ItemProperty -Path $winlogonKey -Name 'AutoAdminLogon' -PropertyType String -Value '1' -Force | Out-Null
  New-ItemProperty -Path $winlogonKey -Name 'DefaultUserName' -PropertyType String -Value $runtimeUserName -Force | Out-Null
  New-ItemProperty -Path $winlogonKey -Name 'DefaultPassword' -PropertyType String -Value $guestPassword -Force | Out-Null
  New-ItemProperty -Path $winlogonKey -Name 'DefaultDomainName' -PropertyType String -Value '' -Force | Out-Null
  New-ItemProperty -Path $winlogonKey -Name 'LastUsedUsername' -PropertyType String -Value $runtimeUserName -Force | Out-Null

  $launchStdoutPath = Join-Path $runtimeProfileRoot 'aglit-install-launch-stdout.log'
  $launchStderrPath = Join-Path $runtimeProfileRoot 'aglit-install-launch-stderr.log'
  $managedDeviceIdCmd = if (-not [string]::IsNullOrWhiteSpace($managedDeviceId)) {
    "set `"AGLIT_REMOTE_ACCESS_DEVICE_ID=$managedDeviceId`" && "
  } else {
    ''
  }
  $managedDeviceNameCmd = if (-not [string]::IsNullOrWhiteSpace($managedDeviceName)) {
    "set `"AGLIT_REMOTE_ACCESS_DEVICE_NAME=$managedDeviceName`" && "
  } else {
    ''
  }
  foreach ($path in @($launchStdoutPath, $launchStderrPath)) {
    if (Test-Path -LiteralPath $path) {
      Remove-Item -LiteralPath $path -Force -ErrorAction SilentlyContinue
    }
  }
  $launchCmdLine = "set NODE_ENV=production && set `"AGLIT_RUNTIME_MODE=production`" && set `"AGLIT_IS_PACKAGED=1`" && set `"AGLIT_MANAGED_DEVICE=1`" && set `"AGLIT_MANAGED_START_HIDDEN=1`" && set `"AGLIT_DISABLE_BACKGROUND_THROTTLING=1`" && set ELECTRON_ENABLE_LOGGING=1 && set ELECTRON_ENABLE_STACK_DUMPING=1 && ${managedDeviceIdCmd}${managedDeviceNameCmd}`"$exePath`" --enable-logging --v=1 --aglit-managed-start-hidden 1>`"$launchStdoutPath`" 2>`"$launchStderrPath`""
  $launchProcess = Start-Process -FilePath 'cmd.exe' -ArgumentList '/d', '/c', $launchCmdLine -WorkingDirectory $appRoot -PassThru
  Start-Sleep -Seconds $launchWaitSeconds
  $launchProcess.Refresh()

  $health = $null
  $healthDeadline = (Get-Date).AddSeconds([Math]::Max(10, $launchWaitSeconds + 12))
  do {
    try {
      $health = Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:49117/health' -TimeoutSec 3 |
        Select-Object -ExpandProperty Content
      break
    } catch {
      Start-Sleep -Seconds 2
    }
  } while ((Get-Date) -lt $healthDeadline)

  $managedRemoteAccessUpdate = $null
  $remoteUserAccessStatus = $null
  if (-not [string]::IsNullOrWhiteSpace($managedDeviceId) -or -not [string]::IsNullOrWhiteSpace($managedDeviceName)) {
    if ($health) {
      $managedSettingsBody = @{
        enableAnywhereAccess = $true
        isDemoComputer = $true
        demoModeEnabled = $true
      }
      if (-not [string]::IsNullOrWhiteSpace($managedDeviceId)) {
        $managedSettingsBody.remoteAccessDeviceId = $managedDeviceId
      }
      if (-not [string]::IsNullOrWhiteSpace($managedDeviceName)) {
        $managedSettingsBody.remoteAccessDeviceName = $managedDeviceName
      }
      try {
        $managedRemoteAccessUpdate = Invoke-WebRequest -UseBasicParsing -Method PUT -Uri 'http://127.0.0.1:49117/system/user-settings' -ContentType 'application/json' -Body ($managedSettingsBody | ConvertTo-Json -Depth 6 -Compress) -TimeoutSec 5 |
          Select-Object -ExpandProperty Content
        Start-Sleep -Seconds 8
        $remoteUserAccessStatus = Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:49117/system/remote-user-access' -TimeoutSec 5 |
          Select-Object -ExpandProperty Content
      } catch {
        $managedRemoteAccessUpdate = "ERROR: $($_.Exception.Message)"
      }
    } else {
      $managedRemoteAccessUpdate = 'SKIPPED: app health endpoint did not become ready'
    }
  }

  [ordered]@{
    appExe = $exePath
    appAsar = $destPath
    appAsarSize = (Get-Item -LiteralPath $destPath).Length
    runtimeUserName = $runtimeUserName
    runtimeProfileRoot = $runtimeProfileRoot
    startupScriptPath = $startupScriptPath
    startupRunnerPath = $startupRunnerPath
    startupLogPath = $startupLogPath
    startupScheduledTask = $scheduledTaskName
    startupStdoutPath = $startupStdoutPath
    startupStderrPath = $startupStderrPath
    copyMethod = $payload.copyMethod
    health = $health
    managedRemoteAccessUpdate = $managedRemoteAccessUpdate
    remoteUserAccessStatus = $remoteUserAccessStatus
    launch = [ordered]@{
      pid = $launchProcess.Id
      hasExited = $launchProcess.HasExited
      exitCode = $(if ($launchProcess.HasExited) { $launchProcess.ExitCode } else { $null })
    }
    processes = @(
      Get-Process -ErrorAction SilentlyContinue |
        Where-Object { $_.ProcessName -like 'Aglit*' -or $_.ProcessName -like 'cloudflared*' } |
        Select-Object ProcessName, Id, Path
    )
    appPrivacy = [ordered]@{
      policyKey = $privacyPolicyKey
      letAppsAccessCamera = (Get-ItemProperty -Path $privacyPolicyKey -Name 'LetAppsAccessCamera').LetAppsAccessCamera
      letAppsAccessMicrophone = (Get-ItemProperty -Path $privacyPolicyKey -Name 'LetAppsAccessMicrophone').LetAppsAccessMicrophone
      webcamConsent = (Get-ItemProperty -Path 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\CapabilityAccessManager\ConsentStore\webcam' -Name 'Value').Value
      webcamDesktopConsent = (Get-ItemProperty -Path 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\CapabilityAccessManager\ConsentStore\webcam\NonPackaged' -Name 'Value').Value
      microphoneConsent = (Get-ItemProperty -Path 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\CapabilityAccessManager\ConsentStore\microphone' -Name 'Value').Value
      microphoneDesktopConsent = (Get-ItemProperty -Path 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\CapabilityAccessManager\ConsentStore\microphone\NonPackaged' -Name 'Value').Value
    }
  }
} -ArgumentList (@(
  (
    [ordered]@{
      exePath = $guestAppExe
      tempPath = $guestTemp
      destPath = $guestDest
      destUnpackedDistElectron = $guestUnpackedDistElectron
      seedAppRoot = $guestSeedAppRoot
      runtimeUserName = $guestRuntimeUserName
      runtimeProfileRoot = $guestRuntimeProfileRoot
      credentialStartupDir = $guestCredentialStartupDir
      startupDir = $guestStartupDir
      guestPassword = $GuestPassword
      managedDeviceId = $ManagedDeviceId
      managedDeviceName = $ManagedDeviceName
      managedDevicePrivateKeyBase64 = $ManagedDevicePrivateKeyBase64
      launchWaitSeconds = $LaunchWaitSeconds
      copyMethod = $copyMethod
      hostSourceIsDirectory = $hostSourceIsDirectory
      unpackedRuntimeOnly = [bool]$UnpackedRuntimeOnly
    } | ConvertTo-Json -Compress
  )
))

$result | ConvertTo-Json -Depth 6
