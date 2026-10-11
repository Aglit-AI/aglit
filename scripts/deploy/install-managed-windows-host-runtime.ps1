param(
  [Parameter(Mandatory = $true)]
  [string]$HostSource,
  [string]$ManagedDeviceId = '',
  [string]$ManagedDeviceName = '',
  [string]$ManagedWorkspaceIds = '',
  [string]$ManagedDevicePrivateKeyBase64 = '',
  [switch]$UnpackedRuntimeOnly,
  [switch]$FullAppBundle,
  [string]$FullAppReceiptSha256 = '',
  [string]$RuntimeReadinessScriptPath = '',
  [string]$ManagedRuntimeConfigurationBase64 = '',
  [switch]$DeferLaunch,
  [int]$HealthWaitSeconds = 90
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

function Write-JsonResult {
  param([hashtable]$Value)
  $Value | ConvertTo-Json -Compress -Depth 8
}

function Copy-DirectoryContents {
  param(
    [Parameter(Mandatory = $true)][string]$Source,
    [Parameter(Mandatory = $true)][string]$Destination
  )
  if (-not (Test-Path -LiteralPath $Source)) {
    throw "Source directory does not exist: $Source"
  }
  if (-not (Test-Path -LiteralPath $Destination)) {
    New-Item -ItemType Directory -Path $Destination -Force | Out-Null
  }
  Get-ChildItem -LiteralPath $Source -Force | ForEach-Object {
    if (($_.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
      return
    }
    if ($_.PSIsContainer) {
      $childDestination = Join-Path $Destination $_.Name
      New-Item -ItemType Directory -Path $childDestination -Force | Out-Null
      $copyLog = Join-Path $env:TEMP ('aglit-host-copy-' + [guid]::NewGuid().ToString('N') + '.log')
      $copyArgs = @($_.FullName, $childDestination, '/E', '/XJ', '/R:2', '/W:1', '/NFL', '/NDL', '/NJH', '/NJS', '/NP', "/LOG:$copyLog")
      $matchingNodeHash = $null
      if ($_.Name -ceq 'resources') {
        # The managed signer can hold this executable open. Preserve it only
        # when its bytes already match the verified full native payload.
        $relativeNode = 'app.asar.unpacked\dist-electron\runtime\node.exe'
        $sourceNode = Join-Path $_.FullName $relativeNode
        $targetNode = Join-Path $childDestination $relativeNode
        if ((Test-Path -LiteralPath $sourceNode -PathType Leaf) -and (Test-Path -LiteralPath $targetNode -PathType Leaf)) {
          $sourceNodeHash = (Get-FileHash -LiteralPath $sourceNode -Algorithm SHA256).Hash
          if ($sourceNodeHash -ceq (Get-FileHash -LiteralPath $targetNode -Algorithm SHA256).Hash) {
            $matchingNodeHash = $sourceNodeHash
            $copyArgs += @('/XF', $sourceNode)
          }
        }
      }
      & robocopy @copyArgs | Out-Null
      $copyExit = $LASTEXITCODE
      if ($copyExit -lt 0 -or $copyExit -gt 7) {
        $copyDetail = (Get-Content -LiteralPath $copyLog -Tail 12 -ErrorAction SilentlyContinue) -join "`n"
        throw "robocopy failed copying $($_.FullName) to $childDestination with exit code $copyExit. Copy log: $copyLog`n$copyDetail"
      }
      if ($matchingNodeHash -and (Get-FileHash -LiteralPath $targetNode -Algorithm SHA256).Hash -cne $matchingNodeHash) {
        throw 'Preserved native Node bytes changed during installation.'
      }
      Remove-Item -LiteralPath $copyLog -Force -ErrorAction SilentlyContinue
    } else {
      Copy-Item -LiteralPath $_.FullName -Destination $Destination -Force
    }
  }
}

function Resolve-PayloadRoot {
  param([string]$Source)
  if (-not (Test-Path -LiteralPath $Source)) {
    throw "Managed host payload does not exist: $Source"
  }
  if ((Get-Item -LiteralPath $Source).PSIsContainer) {
    return $Source
  }

  $extractRoot = Join-Path $env:TEMP ("aglit-host-runtime-" + [guid]::NewGuid().ToString('N'))
  New-Item -ItemType Directory -Path $extractRoot -Force | Out-Null
  & tar -xf $Source -C $extractRoot
  if ($LASTEXITCODE -ne 0) {
    throw "Unable to extract managed host payload: $Source"
  }
  $children = @(Get-ChildItem -LiteralPath $extractRoot -Force)
  if ($children.Count -eq 1 -and $children[0].PSIsContainer) {
    return $children[0].FullName
  }
  return $extractRoot
}

function Stop-AglitRuntime {
  param([string]$TargetRoot, [string]$UserDataRoot)
  $processes = @(Get-CimInstance Win32_Process -ErrorAction Stop)
  $targetPrefix = [IO.Path]::GetFullPath($TargetRoot).TrimEnd('\') + '\'
  $owned = @($processes | Where-Object {
    $_.ExecutablePath -and $_.ExecutablePath.StartsWith($targetPrefix, [StringComparison]::OrdinalIgnoreCase)
  })
  $ownedIds = @{}
  foreach ($process in $owned) { $ownedIds[[string]$process.ProcessId] = $true }
  for ($depth = 0; $depth -lt 32; $depth++) {
    $before = $ownedIds.Count
    foreach ($process in $processes) {
      if ($ownedIds.ContainsKey([string]$process.ParentProcessId)) { $ownedIds[[string]$process.ProcessId] = $true }
    }
    if ($ownedIds.Count -eq $before) { break }
    if ($depth -eq 31) { throw 'Provider process ancestry exceeds the idle check; runtime preserved.' }
  }
  $liveIds = @{}
  foreach ($process in $processes) { $liveIds[[string]$process.ProcessId] = $true }
  # A cold host replacement cannot preserve provider pipes. Keep live turns and
  # approval waits intact rather than replacing the files underneath their owner.
  $registry = Join-Path $UserDataRoot 'runtime\active-provider-invocations'
  if (Test-Path -LiteralPath $registry) {
    $records = @(Get-ChildItem -LiteralPath $registry -Filter '*.json' -File -ErrorAction Stop | Select-Object -First 513)
    if ($records.Count -gt 512) { throw 'Provider ownership exceeds the bounded idle check; runtime preserved.' }
    foreach ($file in $records) {
      $record = Get-Content -LiteralPath $file.FullName -Raw -ErrorAction Stop | ConvertFrom-Json -ErrorAction Stop
      if ($record.pid -and $liveIds.ContainsKey([string]$record.pid)) {
        throw 'A managed provider is still live; defer the cold host upgrade until it drains.'
      }
    }
  }
  if (@($processes | Where-Object {
    $ownedIds.ContainsKey([string]$_.ProcessId) -and
    ($_.Name -match '^(codex|codex-code-mode-host|claude|gemini|opencode)(\.exe)?$' -or
      ($_.Name -ieq 'node.exe' -and $_.CommandLine -match '(gemini-cli|claude-code|opencode)'))
  }).Count -gt 0) {
    throw 'An installed provider is still live; runtime preserved.'
  }
  foreach ($process in $owned) {
    if ($process.Name -ieq 'Aglit AI.exe' -or $process.Name -ieq 'cloudflared.exe') {
      $current = Get-CimInstance Win32_Process -Filter ('ProcessId = ' + $process.ProcessId) -ErrorAction Stop
      if ($current -and $current.ExecutablePath -ieq $process.ExecutablePath -and $current.CreationDate -eq $process.CreationDate) {
        Stop-Process -Id $process.ProcessId -Force -ErrorAction Stop
      }
    }
  }
}

function Wait-Health {
  param([int]$TimeoutSeconds)
  $deadline = (Get-Date).AddSeconds([Math]::Max(5, $TimeoutSeconds))
  $lastError = ''
  while ((Get-Date) -lt $deadline) {
    try {
      $response = Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:49118/remote-access/api/health' -TimeoutSec 5
      if ($response.StatusCode -eq 200) {
        return [pscustomobject]@{
          ok = $true
          status = $response.StatusCode
          body = $response.Content
        }
      }
    } catch {
      $lastError = $_.Exception.Message
    }
    Start-Sleep -Seconds 2
  }
  return [pscustomobject]@{
    ok = $false
    status = 0
    error = $lastError
  }
}

function Resolve-IncomingDistElectron {
  param([Parameter(Mandatory = $true)][string]$Root)
  foreach ($candidate in @(
    (Join-Path $Root 'dist-electron'),
    (Join-Path $Root 'app.asar.unpacked\dist-electron'),
    (Join-Path $Root 'resources\app.asar.unpacked\dist-electron')
  )) {
    if (Test-Path -LiteralPath $candidate) {
      return $candidate
    }
  }
  $directDesktopMain = Join-Path $Root 'desktop-app\electron\main.js'
  if (Test-Path -LiteralPath $directDesktopMain) {
    return $Root
  }
  return $null
}

function Clear-WindowsSdkIpcHelperPath {
  param([Parameter(Mandatory = $true)][string]$UserDataRoot)
  $ipcPath = Join-Path $UserDataRoot 'ipc\sdk-ipc.json'
  if (-not (Test-Path -LiteralPath $ipcPath -PathType Leaf)) {
    return
  }
  try {
    $config = Get-Content -LiteralPath $ipcPath -Raw | ConvertFrom-Json
    if ($null -ne $config.PSObject.Properties['helperPath']) {
      $config.PSObject.Properties.Remove('helperPath')
      $config | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $ipcPath -Encoding UTF8
    }
  } catch {
    Remove-Item -LiteralPath $ipcPath -Force -ErrorAction SilentlyContinue
  }
}

function Remove-ExtractedReparsePoints {
  param([Parameter(Mandatory = $true)][string]$Root)
  Get-ChildItem -LiteralPath $Root -Force -Recurse -Attributes ReparsePoint -ErrorAction SilentlyContinue |
    Sort-Object { $_.FullName.Length } -Descending |
    ForEach-Object {
      Remove-Item -LiteralPath $_.FullName -Force -Recurse -ErrorAction SilentlyContinue
    }
}

function Assert-ManagedCompleteWindowsAppPayload {
  param([string]$Root, [string]$ExpectedReceiptSha256)
  # Windows PowerShell otherwise treats existing dependency paths over MAX_PATH as missing.
  $Root = [IO.Path]::GetFullPath($Root)
  if (-not $Root.StartsWith('\\?\')) {
    $Root = if ($Root.StartsWith('\\')) { '\\?\UNC\' + $Root.Substring(2) } else { '\\?\' + $Root }
  }
  $receiptPath = [IO.Path]::Combine($Root, 'managed-full-windows-app.json')
  if (-not (Test-Path -LiteralPath $receiptPath -PathType Leaf) -or
      (Get-Item -LiteralPath $receiptPath).Length -gt 16777216) { throw 'Complete Windows app receipt is missing or oversized.' }
  if ($ExpectedReceiptSha256 -cnotmatch '^[a-f0-9]{64}$' -or
      (Get-FileHash -LiteralPath $receiptPath -Algorithm SHA256).Hash -ine $ExpectedReceiptSha256) { throw 'Complete Windows app receipt does not match the requested artifact.' }
  $receipt = Get-Content -LiteralPath $receiptPath -Raw -Encoding UTF8 | ConvertFrom-Json
  if ($receipt.version -ne 1 -or $receipt.platform -cne 'win32' -or $receipt.arch -cne 'x64' -or
      $receipt.executable -cne 'Aglit AI.exe' -or $receipt.gitCommit -cnotmatch '^[a-f0-9]{40}$' -or
      $receipt.fingerprint -cnotmatch '^[a-f0-9]{64}$' -or [string]::IsNullOrWhiteSpace($receipt.buildId) -or
      @($receipt.files).Count -eq 0 -or @($receipt.files).Count -gt 50000) { throw 'Invalid complete Windows app receipt.' }
  $seen = New-Object 'System.Collections.Generic.HashSet[string]' ([StringComparer]::OrdinalIgnoreCase)
  foreach ($file in $receipt.files) {
    $relative = [string]$file.path
    if ($relative -match '(^/|[\\:]|(^|/)\.{1,2}(/|$)|//)' -or [string]::IsNullOrWhiteSpace($relative) -or
        $relative -eq 'managed-full-windows-app.json' -or -not $seen.Add($relative) -or
        $file.sha256 -cnotmatch '^[a-f0-9]{64}$' -or
        -not ($file.size -is [int] -or $file.size -is [long]) -or $file.size -lt 0) {
      throw 'Unsafe or duplicate complete Windows app file record.'
    }
  }
  $queue = New-Object 'System.Collections.Generic.Queue[string]'
  $queue.Enqueue($Root); $actualCount = 0; $entryCount = 0
  while ($queue.Count) {
    foreach ($item in @(Get-ChildItem -LiteralPath $queue.Dequeue() -Force -ErrorAction Stop)) {
      $entryCount++
      if ($entryCount -gt 100000 -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw 'Complete Windows app contains links or exceeds the bounded inventory.'
      }
      if ($item.PSIsContainer) { $queue.Enqueue($item.FullName); continue }
      if ($item.FullName -ieq $receiptPath) { continue }
      $relative = $item.FullName.Substring($Root.TrimEnd('\','/').Length + 1).Replace('\','/')
      if (-not $seen.Contains($relative)) { throw 'Complete Windows app contains an unrecorded file.' }
      $actualCount++
    }
  }
  if ($actualCount -ne $seen.Count) { throw 'Complete Windows app file inventory is incomplete.' }
  foreach ($file in $receipt.files) {
    $item = Get-Item -LiteralPath ([IO.Path]::Combine($Root, $file.path.Replace('/', '\'))) -ErrorAction Stop
    if ($item.PSIsContainer -or $item.Length -ne $file.size -or
        (Get-FileHash -LiteralPath $item.FullName -Algorithm SHA256).Hash -ine $file.sha256) {
      throw 'Complete Windows app bytes do not match their receipt.'
    }
  }
  foreach ($required in @('Aglit AI.exe','ffmpeg.dll','icudtl.dat','resources.pak',
    'd3dcompiler_47.dll','libEGL.dll','libGLESv2.dll','v8_context_snapshot.bin',
    'chrome_100_percent.pak','chrome_200_percent.pak','locales/en-US.pak',
    'resources/app.asar','resources/app.asar.unpacked/dist-electron/desktop-app/build-info.json',
    'resources/app.asar.unpacked/dist-electron/desktop-app/electron/main.js',
    'resources/app.asar.unpacked/dist-electron/runtime/node.exe',
    'resources/app.asar.unpacked/dist-electron/desktop-app/native/WindowsInputHelper.exe')) {
    if (-not $seen.Contains($required) -or (Get-Item -LiteralPath ([IO.Path]::Combine($Root, $required.Replace('/', '\')))).Length -le 0) {
      throw 'Complete Windows app is missing a required native/runtime file.'
    }
  }
  $build = Get-Content -LiteralPath ([IO.Path]::Combine($Root, 'resources\app.asar.unpacked\dist-electron\desktop-app\build-info.json')) -Raw | ConvertFrom-Json
  if ($build.dirty -isnot [bool] -or $build.dirty -ne $false -or $build.gitCommit -cne $receipt.gitCommit -or
      $build.buildId -cne $receipt.buildId -or $build.fingerprint -cne $receipt.fingerprint) {
    throw 'Complete Windows app build identity does not match its receipt.'
  }
  if ($receipt.PSObject.Properties['sharedInstallerSha256']) {
    if ($receipt.sharedInstallerSha256 -cnotmatch '^[a-f0-9]{64}$') { throw 'Invalid shared installer provenance.' }
    $signature = Get-AuthenticodeSignature -LiteralPath ([IO.Path]::Combine($Root, 'Aglit AI.exe'))
    if ($receipt.PSObject.Properties['allowUnsignedWindows'] -and $receipt.allowUnsignedWindows -isnot [bool]) { throw 'Invalid Windows signing policy.' }
    $unsignedAllowed = $receipt.PSObject.Properties['allowUnsignedWindows'] -and $receipt.allowUnsignedWindows -eq $true -and $signature.Status -eq 'NotSigned'
    if (-not $unsignedAllowed -and ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notmatch '(?:^|,\s*)CN=Aglit AI(?:,|$)')) {
      throw 'Shared Windows installer app must have a valid Aglit AI Authenticode signature.'
    }
  }
  return $receipt
}

if ($FullAppBundle -and ($UnpackedRuntimeOnly -or $FullAppReceiptSha256 -cnotmatch '^[a-f0-9]{64}$')) {
  throw 'FullAppBundle requires its exact receipt hash and no runtime-only mode.'
}
if ([string]::IsNullOrWhiteSpace($RuntimeReadinessScriptPath) -or [string]::IsNullOrWhiteSpace($ManagedRuntimeConfigurationBase64)) {
  throw 'Use deploy-remote-windows-app.sh to supply the readiness helper and reviewed device/team configuration. No install was performed.'
}
$runtimeConfiguration = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($ManagedRuntimeConfigurationBase64)) | ConvertFrom-Json
if ([string]::IsNullOrWhiteSpace($ManagedDeviceId) -or $runtimeConfiguration.deviceId -cne $ManagedDeviceId -or
    $runtimeConfiguration.deviceName -cne $ManagedDeviceName -or
    $ManagedWorkspaceIds -cne $runtimeConfiguration.workspaceId) {
  throw 'Installer target does not match the reviewed runtime/team configuration.'
}
$payloadRoot = Resolve-PayloadRoot -Source $HostSource
if ($FullAppBundle) {
  $fullReceipt = Assert-ManagedCompleteWindowsAppPayload -Root $payloadRoot -ExpectedReceiptSha256 $FullAppReceiptSha256
}
Remove-ExtractedReparsePoints -Root $payloadRoot
$targetRoot = Join-Path $env:USERPROFILE 'Apps\Aglit AI Prod'
$resourcesRoot = Join-Path $targetRoot 'resources'
$userDataRoot = Join-Path $env:APPDATA 'Aglit AI'
$startupDir = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\Startup'
$startupScriptPath = Join-Path $startupDir 'Start Aglit AI Prod.ps1'
$appExe = Join-Path $targetRoot 'Aglit AI.exe'

# Reject stale workspace/team artifacts before stopping an existing runtime.
$incomingResources = if (Test-Path -LiteralPath (Join-Path $payloadRoot 'resources')) { Join-Path $payloadRoot 'resources' } else { $payloadRoot }
$validationNode = Join-Path $incomingResources 'app.asar.unpacked\dist-electron\runtime\node.exe'
if (-not (Test-Path -LiteralPath $validationNode)) { $validationNode = Join-Path $resourcesRoot 'app.asar.unpacked\dist-electron\runtime\node.exe' }
if (-not (Test-Path -LiteralPath $validationNode) -or -not (Test-Path -LiteralPath $RuntimeReadinessScriptPath)) {
  throw 'Bundled Node and the managed readiness helper are required before installation.'
}
$payloadValidationArgs = @($RuntimeReadinessScriptPath, 'payload', $incomingResources, $ManagedRuntimeConfigurationBase64)
if (-not $FullAppBundle -and (Test-Path -LiteralPath $appExe)) { $payloadValidationArgs += $resourcesRoot }
& $validationNode @payloadValidationArgs
if ($LASTEXITCODE -ne 0) { throw 'Workspace/team payload validation failed; existing runtime preserved.' }

Stop-AglitRuntime -TargetRoot $targetRoot -UserDataRoot $userDataRoot
New-Item -ItemType Directory -Path $targetRoot, $resourcesRoot, $userDataRoot, $startupDir -Force | Out-Null

if ($FullAppBundle) {
  Copy-DirectoryContents -Source $payloadRoot -Destination $targetRoot
} elseif ($UnpackedRuntimeOnly) {
  $runtimeRoot = Join-Path $resourcesRoot 'app.asar.unpacked'
  New-Item -ItemType Directory -Path $runtimeRoot -Force | Out-Null
  $incomingUnpacked = Join-Path $payloadRoot 'app.asar.unpacked'
  if (Test-Path -LiteralPath $incomingUnpacked) {
    Copy-DirectoryContents -Source $incomingUnpacked -Destination $runtimeRoot
  }
  $incomingDistElectron = Resolve-IncomingDistElectron -Root $payloadRoot
  if ([string]::IsNullOrWhiteSpace($incomingDistElectron) -or -not (Test-Path -LiteralPath $incomingDistElectron)) {
    throw "Managed host runtime-only payload is missing dist-electron at $payloadRoot"
  }
  if (Test-Path -LiteralPath $incomingDistElectron) {
    $destinationDistElectron = Join-Path $runtimeRoot 'dist-electron'
    # Fast payloads can omit Node/native dependencies while carrying workspace
    # package deltas in runtime/. Preserve that installed native baseline first,
    # then overlay the reviewed incoming runtime packages.
    $installedRuntime = Join-Path $destinationDistElectron 'runtime'
    $preservedRuntime = $null
    if ((Test-Path -LiteralPath $installedRuntime) -and
        -not (Test-Path -LiteralPath (Join-Path $incomingDistElectron 'runtime\node.exe'))) {
      $preservedRuntime = Join-Path $env:TEMP ('aglit-native-runtime-' + [guid]::NewGuid().ToString('N'))
      Move-Item -LiteralPath $installedRuntime -Destination $preservedRuntime
    }
    if (Test-Path -LiteralPath $destinationDistElectron) {
      Remove-Item -LiteralPath $destinationDistElectron -Recurse -Force
    }
    New-Item -ItemType Directory -Path $destinationDistElectron -Force | Out-Null
    if ($preservedRuntime) {
      Move-Item -LiteralPath $preservedRuntime -Destination (Join-Path $destinationDistElectron 'runtime')
    }
    Copy-DirectoryContents -Source $incomingDistElectron -Destination $destinationDistElectron
  }
  foreach ($resourceName in @('dist', 'workspaces', 'action-tools', 'chrome-extension', 'managed-windows-payload.json')) {
    $incoming = Join-Path $payloadRoot $resourceName
    if (Test-Path -LiteralPath $incoming) {
      $destination = Join-Path $resourcesRoot $resourceName
      if ((Get-Item -LiteralPath $incoming).PSIsContainer) {
        # The action-tools payload is a complete snapshot. Overlaying it leaves
        # retired tools discoverable after their source has been removed.
        if ($resourceName -eq 'action-tools' -and (Test-Path -LiteralPath $destination)) {
          Remove-Item -LiteralPath $destination -Recurse -Force
        }
        Copy-DirectoryContents -Source $incoming -Destination $destination
      } else {
        Copy-Item -LiteralPath $incoming -Destination $destination -Force
      }
    }
  }
} else {
  $incomingResources = if (Test-Path -LiteralPath (Join-Path $payloadRoot 'resources')) {
    Join-Path $payloadRoot 'resources'
  } else {
    $payloadRoot
  }
  Copy-DirectoryContents -Source $incomingResources -Destination $resourcesRoot
}

if (-not (Test-Path -LiteralPath $appExe)) {
  throw "Managed host runtime is missing Aglit AI.exe at $appExe; cold installs require -FullAppBundle."
}

$runtimeNode = Join-Path $resourcesRoot 'app.asar.unpacked\dist-electron\runtime\node.exe'
& $runtimeNode $RuntimeReadinessScriptPath configure $resourcesRoot $ManagedRuntimeConfigurationBase64
if ($LASTEXITCODE -ne 0) { throw 'Canonical bundled workspace/team configuration failed.' }
$verificationRoot = Join-Path $userDataRoot 'managed-bootstrap'
New-Item -ItemType Directory -Path $verificationRoot -Force | Out-Null
$installedReadinessScript = Join-Path $verificationRoot 'managed-windows-host-readiness.cjs'
Copy-Item -LiteralPath $RuntimeReadinessScriptPath -Destination $installedReadinessScript -Force
$verificationScript = Join-Path $verificationRoot 'verify-runtime.ps1'
[IO.File]::WriteAllText($verificationScript, @"
`$desktopPrincipal = (Get-ScheduledTask -TaskName 'Aglit AI Prod Startup' -ErrorAction Stop).Principal
if ([string]`$desktopPrincipal.RunLevel -ne 'Limited' -or [string]`$desktopPrincipal.LogonType -ne 'Interactive') {
  throw 'Desktop startup must use a Limited interactive user token; elevation can deny Windows Graphics Capture.'
}
& '$($runtimeNode.Replace("'", "''"))' '$($installedReadinessScript.Replace("'", "''"))' runtime '$($resourcesRoot.Replace("'", "''"))' '$ManagedRuntimeConfigurationBase64'
exit `$LASTEXITCODE
"@, (New-Object Text.UTF8Encoding($false)))

if (-not [string]::IsNullOrWhiteSpace($ManagedDevicePrivateKeyBase64)) {
  [IO.File]::WriteAllBytes(
    (Join-Path $userDataRoot 'app-rsa-key.pem'),
    [Convert]::FromBase64String($ManagedDevicePrivateKeyBase64)
  )
}

Clear-WindowsSdkIpcHelperPath -UserDataRoot $userDataRoot

$settingsPath = Join-Path $userDataRoot 'system-settings.json'
$settings = @{}
if (Test-Path -LiteralPath $settingsPath) {
  try {
    $settingsObject = Get-Content -LiteralPath $settingsPath -Raw | ConvertFrom-Json
    foreach ($property in $settingsObject.PSObject.Properties) {
      $settings[$property.Name] = $property.Value
    }
  } catch {}
}
if (-not $settings.settings) { $settings.settings = [pscustomobject]@{} }
if (-not [string]::IsNullOrWhiteSpace($ManagedDeviceId)) {
  $settings.settings | Add-Member -NotePropertyName remoteAccessDeviceId -NotePropertyValue $ManagedDeviceId -Force
}
if (-not [string]::IsNullOrWhiteSpace($ManagedDeviceName)) {
  $settings.settings | Add-Member -NotePropertyName remoteAccessDeviceName -NotePropertyValue $ManagedDeviceName -Force
}
$settings.settings | Add-Member -NotePropertyName enableAnywhereAccess -NotePropertyValue $true -Force
[IO.File]::WriteAllText($settingsPath, ($settings | ConvertTo-Json -Depth 32), (New-Object Text.UTF8Encoding($false)))

$startupPowerShell = @"
`$userPath = [Environment]::GetEnvironmentVariable('PATH', 'User')
if (`$userPath) { `$env:PATH = `$userPath + ';' + `$env:PATH }
foreach (`$name in @('AGLIT_CODEX_SIGNED_PROXY_BIN', 'AGLIT_REAL_CODEX', 'AGLIT_PROXY_DUMMY_TOKEN')) {
  `$value = [Environment]::GetEnvironmentVariable(`$name, 'User')
  if (`$value) { [Environment]::SetEnvironmentVariable(`$name, `$value, 'Process') }
}
`$env:NODE_ENV = 'production'
`$env:AGLIT_RUNTIME_MODE = 'production'
`$env:AGLIT_IS_PACKAGED = '1'
`$env:AGLIT_MANAGED_DEVICE = '1'
`$env:AGLIT_USER_DATA_PATH = '$($userDataRoot.Replace("'", "''"))'
`$env:AGLIT_DISABLE_BACKGROUND_THROTTLING = '1'
`$env:AGLIT_REMOTE_ACCESS_TUNNEL_DIAGNOSTICS = '1'
`$env:AGLIT_SKIP_STARTUP_RUNTIME_ENSURE = '1'
`$env:AGLIT_REMOTE_ACCESS_DEVICE_ID = '$($ManagedDeviceId.Replace("'", "''"))'
`$env:AGLIT_MANAGED_DEVICE_ID = '$($ManagedDeviceId.Replace("'", "''"))'
`$env:AGLIT_REMOTE_ACCESS_DEVICE_NAME = '$($ManagedDeviceName.Replace("'", "''"))'
`$env:AGLIT_MANAGED_WORKSPACE_IDS = '$($ManagedWorkspaceIds.Replace("'", "''"))'
`$startupLogRoot = '$($verificationRoot.Replace("'", "''"))'
# The small supervisor does not initialize main.js's rotating logger. Preserve
# startup errors that would otherwise disappear with the scheduled task's console.
Get-ChildItem -LiteralPath `$startupLogRoot -Filter 'startup-*.stderr.log' -File |
  Sort-Object LastWriteTimeUtc -Descending | Select-Object -Skip 4 |
  ForEach-Object { try { Remove-Item -LiteralPath `$_.FullName -ErrorAction Stop } catch {} }
`$startupErrorLog = Join-Path `$startupLogRoot ('startup-' + [guid]::NewGuid().ToString('N') + '.stderr.log')
Start-Process -FilePath '$($appExe.Replace("'", "''"))' -ArgumentList '--aglit-runtime-supervisor' -WindowStyle Hidden -RedirectStandardError `$startupErrorLog
"@
$startupPowerShell | Set-Content -LiteralPath $startupScriptPath -Encoding UTF8

$action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -ExecutionPolicy Bypass -File `"$startupScriptPath`""
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
# Windows Graphics Capture can reject an elevated Electron process with
# E_ACCESSDENIED. Run the desktop in the signed-in user's normal token.
$principal = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType Interactive -RunLevel Limited
$settingsSet = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew
Register-ScheduledTask -TaskName 'Aglit AI Prod Startup' -Action $action -Trigger $trigger -Principal $principal -Settings $settingsSet -Force | Out-Null
$desktopPrincipal = (Get-ScheduledTask -TaskName 'Aglit AI Prod Startup' -ErrorAction Stop).Principal
if ([string]$desktopPrincipal.RunLevel -ne 'Limited' -or [string]$desktopPrincipal.LogonType -ne 'Interactive') {
  throw 'Desktop startup must use a Limited interactive user token; elevation can deny Windows Graphics Capture.'
}

if ($DeferLaunch) {
  Write-JsonResult @{
    status = 'staged'
    runtimeTarget = 'host'
    targetRoot = $targetRoot
    appExe = $appExe
    managedDeviceId = $ManagedDeviceId
    bootstrapComplete = $false
    readinessCommand = $verificationScript
  }
  return
}

Start-ScheduledTask -TaskName 'Aglit AI Prod Startup'
$health = Wait-Health -TimeoutSeconds $HealthWaitSeconds

$readiness = $null
if ($health.ok) {
  $readinessOutput = & $runtimeNode $RuntimeReadinessScriptPath runtime $resourcesRoot $ManagedRuntimeConfigurationBase64
  $readinessExit = $LASTEXITCODE
  try { $readiness = ($readinessOutput -join "`n") | ConvertFrom-Json } catch { $readinessExit = 1 }
} else { $readinessExit = 1 }

Write-JsonResult @{
  status = if ($health.ok -and $readinessExit -eq 0) { 'awaiting-console-acceptance' } else { 'blocked' }
  runtimeStatus = if ($health.ok -and $readinessExit -eq 0) { 'runtime-ready' } else { 'blocked' }
  runtimeTarget = 'host'
  targetRoot = $targetRoot
  appExe = $appExe
  managedDeviceId = $ManagedDeviceId
  healthReady = [bool]$health.ok
  health = $health
  readiness = $readiness
  requiredConsoleChecks = if ($readiness) { $readiness.requiredConsoleChecks } else { @() }
  consoleAcceptance = 'not-verified'
  bootstrapComplete = $false
  readinessCommand = $verificationScript
}

if (-not $health.ok -or $readinessExit -ne 0) {
  exit 1
}
