param(
  [Parameter(Mandatory = $true)]
  [string]$VmName,
  [Parameter(Mandatory = $true)]
  [string]$HostSource,
  [string]$ChromeExtensionSource = '',
  [string]$ExpectedChromeExtensionVersion = 'retired',
  [string]$RepairPackageSource = '',
  [string]$GuestUser = 'aglit',
  [string]$GuestPassword = '',
  [string]$ManagedInstallConfigPath = '',
  [string]$ExpectedRuntimeUser = 'User',
  [string]$ManagedDeviceId = '',
  [string]$ManagedDeviceName = '',
  [string]$ManagedWorkspaceIds = '',
  [ValidateSet('0', '1')]
  [string]$EmailTaskTriggersEnabled = '0',
  [string]$ManagedDevicePrivateKeyBase64 = '',
  [string]$ManagedDeviceAccountsBase64 = '',
  [string]$CodexProxyWrapperPs1Base64 = '',
  [string]$CodexSignedProxyJsBase64 = '',
  [string]$CodexSetupConfigPath = '',
  [switch]$UnpackedRuntimeOnly,
  [switch]$FullAppBundle,
  [string]$FullAppReceiptSha256 = '',
  [switch]$AllowDisruptiveCutover,
  [int]$LaunchWaitSeconds = 45,
  [ValidateRange(5, 900)]
  [int]$GuestHealthWaitSeconds = 60
)

$ErrorActionPreference = 'Stop'
# Secret fields travel in the restricted configuration file, never child argv.
if ($ManagedInstallConfigPath) {
  $managedConfig = Get-Content -LiteralPath $ManagedInstallConfigPath -Raw | ConvertFrom-Json
  $GuestPassword = [string]$managedConfig.guestPassword
  $ManagedDevicePrivateKeyBase64 = [string]$managedConfig.managedDevicePrivateKeyBase64
  $ManagedDeviceAccountsBase64 = [string]$managedConfig.managedDeviceAccountsBase64
}
if ([string]::IsNullOrWhiteSpace($GuestPassword)) { throw 'Missing protected guest credential.' }

if ($FullAppBundle -and ($UnpackedRuntimeOnly -or $FullAppReceiptSha256 -cnotmatch '^[a-f0-9]{64}$' -or $RepairPackageSource)) { throw 'FullAppBundle requires its exact receipt hash, no runtime-only mode and no repair payload.' }
$script:ManagedInstallStartedAt = Get-Date

if (
  (-not [string]::IsNullOrWhiteSpace($CodexSetupConfigPath)) -and
  (Test-Path -LiteralPath $CodexSetupConfigPath) -and
  ([string]::IsNullOrWhiteSpace($CodexProxyWrapperPs1Base64) -or [string]::IsNullOrWhiteSpace($CodexSignedProxyJsBase64))
) {
  try {
    $codexSetupConfig = Get-Content -LiteralPath $CodexSetupConfigPath -Raw | ConvertFrom-Json
    if ([string]::IsNullOrWhiteSpace($CodexProxyWrapperPs1Base64)) {
      $CodexProxyWrapperPs1Base64 = [string]$codexSetupConfig.codexProxyWrapperPs1Base64
    }
    if ([string]::IsNullOrWhiteSpace($CodexSignedProxyJsBase64)) {
      $CodexSignedProxyJsBase64 = [string]$codexSetupConfig.codexSignedProxyJsBase64
    }
  } catch {
    Write-Warning "Unable to read Codex setup payload from ${CodexSetupConfigPath}: $($_.Exception.Message)"
  }
}

function Write-ManagedInstallTiming {
  param(
    [string]$Name,
    [datetime]$StartedAt,
    [string]$Details = ''
  )

  $endedAt = Get-Date
  $elapsedMs = [int][Math]::Round(($endedAt - $StartedAt).TotalMilliseconds)
  $totalMs = [int][Math]::Round(($endedAt - $script:ManagedInstallStartedAt).TotalMilliseconds)
  $line = "[timing] scope=windows-install name=$Name elapsedMs=$elapsedMs totalMs=$totalMs"
  if (-not [string]::IsNullOrWhiteSpace($Details)) {
    $line += " details=$Details"
  }
  Write-Output $line
}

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
    [string]$Password,
    [string[]]$DomainPrefixes = @()
  )

  $candidates = New-Object System.Collections.Generic.List[object]
  $seen = @{}
  $baseUsers = @($PreferredUser, 'Aglit VM', 'User', 'aglit') |
    Where-Object { -not [string]::IsNullOrWhiteSpace($_) }
  $candidateUsers = New-Object System.Collections.Generic.List[string]
  foreach ($user in $baseUsers) {
    $candidateUsers.Add($user) | Out-Null
    if ($user -notmatch '\\') {
      foreach ($domainPrefix in $DomainPrefixes) {
        if ([string]::IsNullOrWhiteSpace($domainPrefix)) {
          continue
        }
        $candidateUsers.Add("$domainPrefix\$user") | Out-Null
      }
    }
  }

  foreach ($user in $candidateUsers) {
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
    [int]$MaxAttempts = 5,
    [switch]$UseSession,
    [int]$TimeoutSeconds = 0
  )

  $lastError = $null
  for ($attempt = 1; $attempt -le $MaxAttempts; $attempt++) {
    try {
      if ($TimeoutSeconds -gt 0) {
        $job = $null
        try {
          $job = Start-Job -ArgumentList @($VmName, $Credential, $ScriptBlock.ToString(), $ArgumentList, [bool]$UseSession) -ScriptBlock {
            param($JobVmName, $JobCredential, $JobScriptText, $JobArgumentList, $JobUseSession)

            $jobScriptBlock = [scriptblock]::Create($JobScriptText)
            if ($JobUseSession) {
              $jobSession = $null
              try {
                $jobSession = New-PSSession -VMName $JobVmName -Credential $JobCredential -ErrorAction Stop
                $jobSessionInvokeArgs = @{
                  Session = $jobSession
                  ScriptBlock = $jobScriptBlock
                  ErrorAction = 'Stop'
                }
                if ($JobArgumentList.Count -gt 0) {
                  $jobSessionInvokeArgs.ArgumentList = $JobArgumentList
                }
                return Invoke-Command @jobSessionInvokeArgs
              } finally {
                if ($null -ne $jobSession) {
                  Remove-PSSession -Session $jobSession -ErrorAction SilentlyContinue
                }
              }
            }

            $jobInvokeArgs = @{
              VMName = $JobVmName
              Credential = $JobCredential
              ScriptBlock = $jobScriptBlock
              ErrorAction = 'Stop'
            }
            if ($JobArgumentList.Count -gt 0) {
              $jobInvokeArgs.ArgumentList = $JobArgumentList
            }
            return Invoke-Command @jobInvokeArgs
          }

          if (-not (Wait-Job -Job $job -Timeout $TimeoutSeconds)) {
            try {
              Stop-Job -Job $job -ErrorAction SilentlyContinue
            } catch {}
            throw "Timed out after $TimeoutSeconds seconds waiting for PowerShell Direct command in guest '$VmName'"
          }

          return Receive-Job -Job $job -Wait -ErrorAction Stop
        } finally {
          if ($null -ne $job) {
            Remove-Job -Job $job -Force -ErrorAction SilentlyContinue
          }
        }
      }

      if ($UseSession) {
        $session = $null
        try {
          $session = New-PSSession -VMName $VmName -Credential $Credential -ErrorAction Stop
          $sessionInvokeArgs = @{
            Session = $session
            ScriptBlock = $ScriptBlock
            ErrorAction = 'Stop'
          }
          if ($ArgumentList.Count -gt 0) {
            $sessionInvokeArgs.ArgumentList = $ArgumentList
          }
          return Invoke-Command @sessionInvokeArgs
        } finally {
          if ($null -ne $session) {
            Remove-PSSession -Session $session -ErrorAction SilentlyContinue
          }
        }
      } else {
        $invokeArgs = @{
          VMName = $VmName
          Credential = $Credential
          ScriptBlock = $ScriptBlock
          ErrorAction = 'Stop'
        }
        if ($ArgumentList.Count -gt 0) {
          $invokeArgs.ArgumentList = $ArgumentList
        }
        return Invoke-Command @invokeArgs
      }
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
    [object[]]$Candidates,
    [int]$TimeoutSeconds = 45
  )

  $errors = New-Object System.Collections.Generic.List[string]
  foreach ($candidate in $Candidates) {
    try {
      Invoke-GuestCommandWithRetry -VmName $VmName -Credential $candidate.Credential -ScriptBlock { $env:USERNAME } -MaxAttempts 1 -TimeoutSeconds $TimeoutSeconds | Out-Null
      return $candidate
    } catch {
      $errors.Add(("{0}: {1}" -f $candidate.User, $_.Exception.Message)) | Out-Null
    }
  }

  throw "Unable to establish PowerShell Direct session with any guest credential candidate. $($errors -join ' | ')"
}

function Sync-ManagedWindowsGuestClock {
  param(
    [string]$VmName,
    [System.Management.Automation.PSCredential]$Credential
  )

  $hostUtcIso = [DateTime]::UtcNow.ToString('o')
  Invoke-GuestCommandWithRetry -VmName $VmName -Credential $Credential -ScriptBlock {
    param($HostUtcIso)
    try {
      Set-Service -Name W32Time -StartupType Automatic -ErrorAction SilentlyContinue
      Start-Service -Name W32Time -ErrorAction SilentlyContinue
      w32tm /resync /force | Out-Null
    } catch {}
    try {
      $hostUtc = [DateTime]::Parse(
        $HostUtcIso,
        [Globalization.CultureInfo]::InvariantCulture,
        [Globalization.DateTimeStyles]::AssumeUniversal -bor [Globalization.DateTimeStyles]::AdjustToUniversal
      )
      Set-Date -Date $hostUtc.ToLocalTime() | Out-Null
    } catch {
      Write-Warning "Unable to sync guest clock from host time: $($_.Exception.Message)"
    }
  } -ArgumentList @($hostUtcIso) -MaxAttempts 3 | Out-Null
}

function Install-ManagedChromeFileUrlPolicy {
  param(
    [string]$VmName,
    [System.Management.Automation.PSCredential]$Credential
  )

  Invoke-GuestCommandWithRetry -VmName $VmName -Credential $Credential -ScriptBlock {
    $ids = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::OrdinalIgnoreCase)
    foreach ($id in @('bbobmchijgohbkajmidhccpdgmdfinno', 'eachkimkigjndnpfnaonddkfhpmahpkf', 'iofbnhmcehcinljmjnjgmneadmpjchag')) {
      [void]$ids.Add($id)
    }

    foreach ($root in @(
      (Join-Path $env:LOCALAPPDATA 'Google\Chrome\User Data'),
      (Join-Path $env:LOCALAPPDATA 'Chromium\User Data')
    )) {
      if (-not (Test-Path -LiteralPath $root -PathType Container)) {
        continue
      }
      Get-ChildItem -LiteralPath $root -Recurse -Filter Preferences -File -ErrorAction SilentlyContinue | ForEach-Object {
        try {
          $prefs = Get-Content -LiteralPath $_.FullName -Raw -ErrorAction Stop | ConvertFrom-Json -ErrorAction Stop
          $settings = $prefs.extensions.settings
          if ($null -eq $settings) {
            return
          }
          $settings.PSObject.Properties | ForEach-Object {
            $extensionId = $_.Name
            $record = $_.Value
            $manifestName = [string]$record.manifest.name
            $extensionPath = [string]$record.path
            if ($manifestName -in @('Aglit AI', 'Aglit AI (Dev)') -or $extensionPath.Contains('chrome-extension')) {
              [void]$ids.Add($extensionId)
            }
          }
        } catch {
          return
        }
      }
    }

    $policyPath = 'HKLM:\Software\Policies\Google\Chrome'
    New-Item -Path $policyPath -Force | Out-Null
    $forceListPath = Join-Path $policyPath 'ExtensionInstallForcelist'
    New-Item -Path $forceListPath -Force | Out-Null
    # Default Store extensions. Installation defaults are separate from the
    # Aglit/Codex file:// navigation grants below.
    # NopeCHA identity/source/permissions: docs/managed-default-chrome-extensions.md.
    $defaultStoreExtensions = @(
      'hehggadaopoacecdllhhajmbjkdcmajg',
      'dknlfmjaanfblgfdfebhijalfmhmjjjo'
    )
    $replacementReady = $false
    try {
      $support = Join-Path $env:APPDATA 'Aglit AI'
      $receiptPath = Join-Path $support 'webauthn-proxy\replacement-accepted.json'
      $metadataPath = Join-Path $support 'deploy\chrome-extension-managed\metadata.json'
      $receipt = Get-Content -LiteralPath $receiptPath -Raw -ErrorAction Stop | ConvertFrom-Json -ErrorAction Stop
      $metadata = Get-Content -LiteralPath $metadataPath -Raw -ErrorAction Stop | ConvertFrom-Json -ErrorAction Stop
      $replacementReady = $receipt.version -ceq $metadata.version -and $receipt.extensionId -ceq $metadata.extensionId -and ($receipt.features -join ',') -ceq 'userScripts,webAuthenticationProxy'
    } catch { $replacementReady = $false }
    $existingForceList = Get-ItemProperty -Path $forceListPath -ErrorAction Stop
    $occupiedNames = [System.Collections.Generic.HashSet[string]]::new()
    $installedIds = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::OrdinalIgnoreCase)
    foreach ($property in $existingForceList.PSObject.Properties) {
      if ($property.Name -notmatch '^\d+$') { continue }
      if ($replacementReady -and [string]$property.Value -ceq 'dhdgffkkebhmkfjojejmpbldmpobfkfo;https://clients2.google.com/service/update2/crx') {
        Remove-ItemProperty -Path $forceListPath -Name $property.Name -ErrorAction Stop
        continue
      }
      [void]$occupiedNames.Add($property.Name)
      [void]$installedIds.Add(([string]$property.Value).Split(';')[0])
    }
    foreach ($extensionId in $defaultStoreExtensions) {
      if ($installedIds.Contains($extensionId)) { continue }
      $slot = 1
      while ($occupiedNames.Contains([string]$slot)) { $slot++ }
      Set-ItemProperty -Path $forceListPath -Name ([string]$slot) -Type String `
        -Value "$extensionId;https://clients2.google.com/service/update2/crx"
      [void]$occupiedNames.Add([string]$slot)
      [void]$installedIds.Add($extensionId)
    }
    $settings = @{}
    try {
      $existingValue = (Get-ItemProperty -Path $policyPath -Name ExtensionSettings -ErrorAction Stop).ExtensionSettings
      if (-not [string]::IsNullOrWhiteSpace($existingValue)) {
        $existing = $existingValue | ConvertFrom-Json -ErrorAction Stop
        foreach ($property in $existing.PSObject.Properties) {
          $settings[$property.Name] = $property.Value
        }
      }
    } catch {}

    # The prepared per-device identity can precede Chrome's profile record.
    try {
      $metadataPath = Join-Path $env:APPDATA 'Aglit AI\deploy\chrome-extension-managed\metadata.json'
      $metadata = Get-Item -LiteralPath $metadataPath -ErrorAction Stop
      if ($metadata.Length -le 4096 -and -not ($metadata.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        $managedId = (Get-Content -LiteralPath $metadataPath -Raw -ErrorAction Stop | ConvertFrom-Json -ErrorAction Stop).extensionId
        if ($managedId -is [string] -and $managedId -cmatch '^[a-p]{32}$') { [void]$ids.Add($managedId) }
      }
    } catch {}
    # Native Codex stable/dev and Aglit need file URL navigation.
    foreach ($nativeId in @('hehggadaopoacecdllhhajmbjkdcmajg', 'odlomjlbamekndcpllcnffbgeohgkmjh')) { [void]$ids.Add($nativeId) }
    foreach ($id in $ids) {
      $record = @{}
      if ($settings.ContainsKey($id) -and $null -ne $settings[$id]) {
        foreach ($property in $settings[$id].PSObject.Properties) {
          $record[$property.Name] = $property.Value
        }
      }
      $record['file_url_navigation_allowed'] = $true
      $settings[$id] = $record
    }

    # Exact native transport policy must override an existing wildcard block.
    $codexId = 'hehggadaopoacecdllhhajmbjkdcmajg'
    $codexRecord = @{}
    if ($settings.ContainsKey($codexId) -and $null -ne $settings[$codexId]) {
      if ($settings[$codexId] -is [System.Collections.IDictionary]) {
        foreach ($key in $settings[$codexId].Keys) { $codexRecord[$key] = $settings[$codexId][$key] }
      } else {
        foreach ($property in $settings[$codexId].PSObject.Properties) { $codexRecord[$property.Name] = $property.Value }
      }
    }
    $codexRecord['file_url_navigation_allowed'] = $true
    $codexRecord['installation_mode'] = 'force_installed'
    $codexRecord['update_url'] = 'https://clients2.google.com/service/update2/crx'
    $settings[$codexId] = $codexRecord
    Set-ItemProperty -Path $policyPath -Name ExtensionSettings -Type String -Value ($settings | ConvertTo-Json -Depth 20 -Compress)
    Write-Output ("Installed Chrome file URL policy for extension ids: {0}" -f (($ids.GetEnumerator() | Sort-Object) -join ', '))
  } -MaxAttempts 3 | Out-Null
}

function Get-GuestFileInfo {
  param(
    [string]$VmName,
    [System.Management.Automation.PSCredential]$Credential,
    [string]$GuestPath
  )

  return Invoke-GuestCommandWithRetry -VmName $VmName -Credential $Credential -ScriptBlock {
    param($Path)
    if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) {
      return [pscustomobject]@{
        Exists = $false
        Length = 0
      }
    }
    $item = Get-Item -LiteralPath $Path -Force
    [pscustomobject]@{
      Exists = $true
      Length = [int64]$item.Length
    }
  } -ArgumentList @($GuestPath) -MaxAttempts 2
}

function Test-GuestFileMatchesHost {
  param(
    [string]$VmName,
    [System.Management.Automation.PSCredential]$Credential,
    [string]$HostSource,
    [string]$GuestPath
  )

  $hostItem = Get-Item -LiteralPath $HostSource -Force
  $guestInfo = Get-GuestFileInfo -VmName $VmName -Credential $Credential -GuestPath $GuestPath
  return ($guestInfo.Exists -eq $true -and [int64]$guestInfo.Length -eq [int64]$hostItem.Length)
}

function Split-HostFileIntoChunks {
  param(
    [string]$SourcePath,
    [string]$ChunkDir,
    [int]$ChunkBytes = 67108864
  )

  if (Test-Path -LiteralPath $ChunkDir) {
    Remove-Item -LiteralPath $ChunkDir -Recurse -Force
  }
  New-Item -ItemType Directory -Path $ChunkDir -Force | Out-Null

  $chunkNames = New-Object System.Collections.Generic.List[string]
  $buffer = New-Object byte[] $ChunkBytes
  $inputStream = [System.IO.File]::Open($SourcePath, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]::Read)
  try {
    $index = 0
    while (($read = $inputStream.Read($buffer, 0, $buffer.Length)) -gt 0) {
      $chunkName = 'part-{0:D6}' -f $index
      $chunkPath = Join-Path $ChunkDir $chunkName
      $outputStream = [System.IO.File]::Open($chunkPath, [System.IO.FileMode]::Create, [System.IO.FileAccess]::Write, [System.IO.FileShare]::None)
      try {
        $outputStream.Write($buffer, 0, $read)
      } finally {
        $outputStream.Dispose()
      }
      $chunkNames.Add($chunkName) | Out-Null
      $index += 1
    }
  } finally {
    $inputStream.Dispose()
  }

  return @($chunkNames)
}

function Copy-HostFileToGuestInChunks {
  param(
    [string]$VmName,
    [System.Management.Automation.PSCredential]$Credential,
    [string]$HostSource,
    [string]$GuestPath
  )

  $hostItem = Get-Item -LiteralPath $HostSource -Force
  $chunkId = [guid]::NewGuid().ToString('N')
  $hostChunkDir = Join-Path ([System.IO.Path]::GetTempPath()) "aglit-managed-vmfile-chunks-$chunkId"
  $guestChunkDir = "$GuestPath.chunks-$chunkId"
  $chunkNames = @()

  try {
    $chunkNames = Split-HostFileIntoChunks -SourcePath $HostSource -ChunkDir $hostChunkDir
    Invoke-GuestCommandWithRetry -VmName $VmName -Credential $Credential -ScriptBlock {
      param($TargetPath, $ChunkDir)
      if (Test-Path -LiteralPath $TargetPath) {
        Remove-Item -LiteralPath $TargetPath -Force
      }
      if (Test-Path -LiteralPath $ChunkDir) {
        Remove-Item -LiteralPath $ChunkDir -Recurse -Force
      }
      New-Item -ItemType Directory -Path $ChunkDir -Force | Out-Null
    } -ArgumentList @($GuestPath, $guestChunkDir) | Out-Null

    foreach ($chunkName in $chunkNames) {
      $hostChunkPath = Join-Path $hostChunkDir $chunkName
      $guestChunkPath = Join-Path $guestChunkDir $chunkName
      Copy-VMFile `
        -Name $VmName `
        -SourcePath $hostChunkPath `
        -DestinationPath $guestChunkPath `
        -FileSource Host `
        -CreateFullPath `
        -Force `
        -ErrorAction Stop
    }

    Invoke-GuestCommandWithRetry -VmName $VmName -Credential $Credential -ScriptBlock {
      param($TargetPath, $ChunkDir, $ChunkNames, $ExpectedLength)
      $targetDir = Split-Path -Parent $TargetPath
      if (-not (Test-Path -LiteralPath $targetDir)) {
        New-Item -ItemType Directory -Path $targetDir -Force | Out-Null
      }
      if (Test-Path -LiteralPath $TargetPath) {
        Remove-Item -LiteralPath $TargetPath -Force
      }
      $outputStream = [System.IO.File]::Open($TargetPath, [System.IO.FileMode]::CreateNew, [System.IO.FileAccess]::Write, [System.IO.FileShare]::None)
      try {
        foreach ($chunkName in $ChunkNames) {
          $chunkPath = Join-Path $ChunkDir $chunkName
          if (-not (Test-Path -LiteralPath $chunkPath -PathType Leaf)) {
            throw "Missing copied guest chunk: $chunkPath"
          }
          $inputStream = [System.IO.File]::Open($chunkPath, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]::Read)
          try {
            $inputStream.CopyTo($outputStream)
          } finally {
            $inputStream.Dispose()
          }
        }
      } finally {
        $outputStream.Dispose()
      }
      $item = Get-Item -LiteralPath $TargetPath -Force
      if ([int64]$item.Length -ne [int64]$ExpectedLength) {
        throw "Reassembled guest file size mismatch for $TargetPath. expected=$ExpectedLength actual=$($item.Length)"
      }
      Remove-Item -LiteralPath $ChunkDir -Recurse -Force -ErrorAction SilentlyContinue
    } -ArgumentList @($GuestPath, $guestChunkDir, [string[]]$chunkNames, [int64]$hostItem.Length) | Out-Null
  } finally {
    if (Test-Path -LiteralPath $hostChunkDir) {
      Remove-Item -LiteralPath $hostChunkDir -Recurse -Force -ErrorAction SilentlyContinue
    }
  }
}

function Copy-AppArtifactToGuest {
  param(
    [string]$VmName,
    [System.Management.Automation.PSCredential]$Credential,
    [string]$HostSource,
    [string]$GuestTempPath
  )

  if (Test-Path -LiteralPath $HostSource -PathType Leaf) {
    try {
      Copy-VMFile `
        -Name $VmName `
        -SourcePath $HostSource `
        -DestinationPath $GuestTempPath `
        -FileSource Host `
        -CreateFullPath `
        -Force `
        -ErrorAction Stop
      if (Test-GuestFileMatchesHost -VmName $VmName -Credential $Credential -HostSource $HostSource -GuestPath $GuestTempPath) {
        return 'hyper-v-copy-vmfile'
      }
      Write-Warning "Copy-VMFile completed but guest file did not match host file; retrying with chunked Copy-VMFile."
    } catch {
      Write-Warning "Copy-VMFile failed, falling back to PowerShell Direct Copy-Item: $($_.Exception.Message)"
    }

    try {
      Copy-HostFileToGuestInChunks -VmName $VmName -Credential $Credential -HostSource $HostSource -GuestPath $GuestTempPath
      if (Test-GuestFileMatchesHost -VmName $VmName -Credential $Credential -HostSource $HostSource -GuestPath $GuestTempPath) {
        return 'hyper-v-copy-vmfile-chunked'
      }
      Write-Warning "Chunked Copy-VMFile completed but guest file did not match host file; falling back to PowerShell Direct Copy-Item."
    } catch {
      Write-Warning "Chunked Copy-VMFile failed, falling back to PowerShell Direct Copy-Item: $($_.Exception.Message)"
    }
  }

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
    if (Test-Path -LiteralPath $HostSource -PathType Leaf) {
      if (-not (Test-GuestFileMatchesHost -VmName $VmName -Credential $Credential -HostSource $HostSource -GuestPath $GuestTempPath)) {
        $hostLength = (Get-Item -LiteralPath $HostSource -Force).Length
        $guestInfo = Get-GuestFileInfo -VmName $VmName -Credential $Credential -GuestPath $GuestTempPath
        throw "Guest file copy verification failed for $GuestTempPath. expected=$hostLength actual=$($guestInfo.Length) exists=$($guestInfo.Exists)"
      }
    }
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
$generatedHostArchive = ''
$hostSourceIsDirectory = Test-Path -LiteralPath $HostSource -PathType Container
if ($hostSourceIsDirectory) {
  $archiveId = [guid]::NewGuid().ToString('N')
  $generatedHostArchive = Join-Path ([System.IO.Path]::GetTempPath()) "aglit-managed-resources-$archiveId.tar"
  & tar.exe -cf $generatedHostArchive -C $HostSource .
  if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $generatedHostArchive -PathType Leaf)) {
    throw "Failed to archive managed Windows directory payload: $HostSource"
  }
  $HostSource = $generatedHostArchive
  $hostSourceIsDirectory = $false
}

$stepStartedAt = Get-Date
$guestService = Get-VMIntegrationService -VMName $VmName -Name 'Guest Service Interface' -ErrorAction Stop
if (-not $guestService.Enabled) {
  throw "Managed Windows guest service interface is disabled for VM '$VmName'. Run scripts/deploy/bootstrap-managed-windows-guest.ps1 before deploying."
}
Write-ManagedInstallTiming -Name 'verify-guest-service-interface' -StartedAt $stepStartedAt

$stepStartedAt = Get-Date
$guestDomainPrefixes = @('WinDev2407Eval', $VmName) |
  Where-Object { -not [string]::IsNullOrWhiteSpace($_) } |
  Select-Object -Unique
$credCandidates = Get-GuestCredentialCandidates -PreferredUser $GuestUser -Password $GuestPassword -DomainPrefixes $guestDomainPrefixes
$guestAccess = Resolve-WorkingGuestCredential -VmName $VmName -Candidates $credCandidates
$cred = $guestAccess.Credential
$resolvedGuestUser = [string]$guestAccess.User
$resolvedGuestProfileUser = ($resolvedGuestUser -split '\\')[-1]
Write-ManagedInstallTiming -Name 'resolve-guest-credential' -StartedAt $stepStartedAt -Details "user=$resolvedGuestUser"

$stepStartedAt = Get-Date
Sync-ManagedWindowsGuestClock -VmName $VmName -Credential $cred
Write-ManagedInstallTiming -Name 'sync-guest-clock' -StartedAt $stepStartedAt

$stepStartedAt = Get-Date
Install-ManagedChromeFileUrlPolicy -VmName $VmName -Credential $cred
Write-ManagedInstallTiming -Name 'install-chrome-file-url-policy' -StartedAt $stepStartedAt

$stepStartedAt = Get-Date
$guestStateJson = Invoke-GuestCommandWithRetry -VmName $VmName -Credential $cred -ScriptBlock {
  $usersRoot = 'C:\Users'
  $credentialProfileRoot = Join-Path $usersRoot $using:resolvedGuestProfileUser
  if (-not (Test-Path -LiteralPath $credentialProfileRoot)) {
    $credentialProfileRoot = Get-ChildItem -Path $usersRoot -Directory -ErrorAction Stop |
      Where-Object { $_.Name -ieq $using:resolvedGuestProfileUser -or $_.Name -like "$($using:resolvedGuestProfileUser).*" } |
      Sort-Object Name |
      Select-Object -First 1 -ExpandProperty FullName
  }
  if ([string]::IsNullOrWhiteSpace($credentialProfileRoot)) {
    throw "Unable to resolve profile root for guest user '$($using:resolvedGuestUser)'."
  }

  $activeConsoleUser = ''
  try {
    $quserOutput = (& quser 2>$null) -join "`n"
    foreach ($line in ($quserOutput -split "`r?`n")) {
      $normalizedLine = $line.TrimStart('>')
      if ($normalizedLine -match '^\s*(\S+)\s+console\s+\d+\s+Active\b') {
        $activeConsoleUser = $Matches[1]
        break
      }
    }
  } catch {}

  $appCandidates = Get-ChildItem -Path $usersRoot -Directory -ErrorAction Stop |
    ForEach-Object { Join-Path $_.FullName 'Apps' } |
    Where-Object { Test-Path $_ } |
    ForEach-Object {
      # Installed apps live directly below Apps. Never traverse immutable
      # generations, controller archives or their dependency trees for discovery.
      Get-ChildItem -LiteralPath $_ -Directory -ErrorAction SilentlyContinue |
        ForEach-Object { Join-Path $_.FullName 'Aglit AI.exe' } |
        Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } |
        ForEach-Object { Get-Item -LiteralPath $_ -ErrorAction Stop }
    } |
    Sort-Object LastWriteTimeUtc -Descending

  $preferredRuntimeUserNames = @($activeConsoleUser, $using:resolvedGuestUser, 'User', 'aglit')
  $runtimeAppExe = $null
  foreach ($preferredUserName in $preferredRuntimeUserNames) {
    if ([string]::IsNullOrWhiteSpace($preferredUserName)) {
      continue
    }
    $runtimeAppExe = $appCandidates | Where-Object {
      $_.FullName -ieq "C:\Users\$preferredUserName\Apps\Aglit AI Prod\Aglit AI.exe"
    } | Select-Object -First 1
    if ($runtimeAppExe) {
      break
    }
    $runtimeAppExe = $appCandidates | Where-Object {
      $_.FullName -like "C:\Users\$preferredUserName.*\Apps\Aglit AI Prod\Aglit AI.exe"
    } | Select-Object -First 1
    if ($runtimeAppExe) {
      break
    }
  }
  if (-not $runtimeAppExe) {
    $runtimeAppExe = $appCandidates | Select-Object -First 1
  }
  $freshInstall = $false
  if (-not $runtimeAppExe) {
    # A first install consumes the complete shared bundle. Do not invent a user,
    # adopt another profile, or treat a delta as a complete application.
    $expectedUser = [string]$using:ExpectedRuntimeUser
    if (-not $using:FullAppBundle -or $expectedUser -notmatch '^[A-Za-z][A-Za-z0-9_.-]{0,31}$' -or
        $activeConsoleUser -ine $expectedUser -or $using:resolvedGuestProfileUser -ine $expectedUser) {
      throw 'First install requires a full shared bundle and the verified assigned interactive guest account.'
    }
    $freshProfile = Join-Path $usersRoot $expectedUser
    if (-not (Test-Path -LiteralPath $freshProfile -PathType Container)) { throw 'Assigned runtime profile is missing.' }
    $freshRoot = Join-Path $freshProfile 'Apps\Aglit AI Prod'
    if (Test-Path -LiteralPath $freshRoot) { throw 'Unrecognized existing app root preserved; first install refused.' }
    New-Item -ItemType Directory -Path (Join-Path $freshRoot 'resources') -ErrorAction Stop | Out-Null
    $runtimeAppExe = [pscustomobject]@{ FullName = (Join-Path $freshRoot 'Aglit AI.exe') }
    $freshInstall = $true
  }

  $runtimeProfileRoot = Split-Path -Parent (Split-Path -Parent (Split-Path -Parent $runtimeAppExe.FullName))
  $runtimeUserName = Split-Path -Leaf $runtimeProfileRoot
  $canonicalAppRoot = Join-Path $runtimeProfileRoot 'Apps\Aglit AI Prod'
  $canonicalAppExe = Join-Path $canonicalAppRoot 'Aglit AI.exe'
  $canonicalAppAsar = Join-Path $canonicalAppRoot 'resources\app.asar'
  $canonicalUnpackedDistElectron = Join-Path $canonicalAppRoot 'resources\app.asar.unpacked\dist-electron'
  $resourcesInstallLockPath = "$(Split-Path -Parent $canonicalAppAsar).managed-install.lock"
  $installLockAvailable = $false
  try {
    $installLockProbe = [System.IO.File]::Open(
      $resourcesInstallLockPath,
      [System.IO.FileMode]::OpenOrCreate,
      [System.IO.FileAccess]::ReadWrite,
      [System.IO.FileShare]::None
    )
    $installLockProbe.Dispose()
    $installLockAvailable = $true
  } catch {}
  $credentialStartupDir = Join-Path $credentialProfileRoot 'AppData\Roaming\Microsoft\Windows\Start Menu\Programs\Startup'
  $runtimeStartupDir = Join-Path $runtimeProfileRoot 'AppData\Roaming\Microsoft\Windows\Start Menu\Programs\Startup'
  $managedStagingDir = Join-Path $runtimeProfileRoot 'AppData\Local\Aglit AI\ManagedStaging'
  if (-not (Test-Path -LiteralPath $managedStagingDir)) {
    New-Item -ItemType Directory -Path $managedStagingDir -Force | Out-Null
  }

  # The host serializes deployments per managed device, so anything left in this
  # dedicated staging directory predates the current install. Record only known
  # installer artifacts here, then retire them asynchronously after the new app is
  # healthy. Traversing old node_modules trees on the discovery path can otherwise
  # delay every delta rollout by minutes.
  $staleManagedArtifactPatterns = @(
    'managed-runtime-*',
    'managed-fast-*',
    'managed-resources-*',
    'app-*.asar.new*',
    'preserved-runtime-*',
    'preserved-electron-main-*',
    'aglit-*.tar*'
  )
  $staleManagedArtifactPaths = @()
  if ($installLockAvailable) {
    $staleManagedArtifactPaths = @(
      Get-ChildItem -LiteralPath $managedStagingDir -Force -ErrorAction SilentlyContinue |
      Where-Object {
        $artifactName = $_.Name
        @($staleManagedArtifactPatterns | Where-Object { $artifactName -like $_ }).Count -gt 0
      } |
      Select-Object -ExpandProperty FullName
    )
  }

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
      $hostSourceLeaf = Split-Path -Leaf $using:HostSource
      if ($hostSourceLeaf -like '*.tar*') {
        if ($hostSourceLeaf -like '*.gz') {
          "managed-resources-{0}.tar.gz" -f [guid]::NewGuid().ToString('N')
        } else {
          "managed-resources-{0}.tar" -f [guid]::NewGuid().ToString('N')
        }
      } else {
        "app-{0}.asar.new" -f [guid]::NewGuid().ToString('N')
      }
    }
  }
  $tempPath = Join-Path $managedStagingDir $tempLeaf
  $tempDir = Split-Path -Parent $tempPath
  if (-not (Test-Path $tempDir)) {
    New-Item -ItemType Directory -Path $tempDir -Force | Out-Null
  }

  [ordered]@{
    guestUser = $using:resolvedGuestUser
    freshInstall = $freshInstall
    activeConsoleUser = $activeConsoleUser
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
    installLockAvailable = $installLockAvailable
    staleManagedArtifactPaths = $staleManagedArtifactPaths
  } | ConvertTo-Json -Compress
}
Write-ManagedInstallTiming -Name 'discover-guest-state' -StartedAt $stepStartedAt

$guestState = $guestStateJson | ConvertFrom-Json

$guestTemp = [string]$guestState.tempPath
$guestRepairTemp = if (-not [string]::IsNullOrWhiteSpace($RepairPackageSource)) { "$guestTemp.repair.tar" } else { '' }
$guestInstallPayloadTemp = "$guestTemp.install-payload.json"
$guestInstallResultTemp = "$guestTemp.install-result.json"
$guestDest = [string]$guestState.appAsar
$guestUnpackedDistElectron = [string]$guestState.appUnpackedDistElectron
$guestAppExe = [string]$guestState.appExe
$guestSeedAppRoot = [string]$guestState.seedAppRoot
$guestRuntimeUserName = [string]$guestState.runtimeUserName
$guestRuntimeProfileRoot = [string]$guestState.runtimeProfileRoot
$guestCredentialStartupDir = [string]$guestState.credentialStartupDir
$guestStartupDir = [string]$guestState.startupDir
$guestStaleManagedArtifactPaths = @($guestState.staleManagedArtifactPaths | ForEach-Object { [string]$_ })

if ($guestState.installLockAvailable -ne $true) {
  throw 'Another managed Windows install owns the guest install lock; refusing before artifact copy.'
}

if ([string]::IsNullOrWhiteSpace($guestTemp) -or [string]::IsNullOrWhiteSpace($guestDest) -or [string]::IsNullOrWhiteSpace($guestAppExe) -or [string]::IsNullOrWhiteSpace($guestUnpackedDistElectron) -or [string]::IsNullOrWhiteSpace($guestRuntimeUserName) -or [string]::IsNullOrWhiteSpace($guestRuntimeProfileRoot) -or [string]::IsNullOrWhiteSpace($guestStartupDir) -or [string]::IsNullOrWhiteSpace($guestCredentialStartupDir)) {
  throw "Guest path discovery failed. appExe='$guestAppExe' appAsar='$guestDest' unpacked='$guestUnpackedDistElectron' runtimeUser='$guestRuntimeUserName' runtimeProfile='$guestRuntimeProfileRoot' startupDir='$guestStartupDir' credentialStartupDir='$guestCredentialStartupDir' tempPath='$guestTemp'"
}
$expectedRuntimeProfileRoot = "C:\Users\$ExpectedRuntimeUser"
if (
  $guestRuntimeUserName -ine $ExpectedRuntimeUser -or
  $guestRuntimeProfileRoot -ine $expectedRuntimeProfileRoot -or
  $guestAppExe -ine (Join-Path $expectedRuntimeProfileRoot 'Apps\Aglit AI Prod\Aglit AI.exe')
) {
  throw "Managed Windows runtime identity is non-canonical. expectedUser='$ExpectedRuntimeUser' expectedProfile='$expectedRuntimeProfileRoot' actualUser='$guestRuntimeUserName' actualProfile='$guestRuntimeProfileRoot' appExe='$guestAppExe'"
}

$stepStartedAt = Get-Date
$copyMethod = ''
try {
  $copyMethod = Copy-AppArtifactToGuest -VmName $VmName -Credential $cred -HostSource $HostSource -GuestTempPath $guestTemp
} finally {
  if (-not [string]::IsNullOrWhiteSpace($generatedHostArchive) -and (Test-Path -LiteralPath $generatedHostArchive)) {
    Remove-Item -LiteralPath $generatedHostArchive -Force -ErrorAction SilentlyContinue
  }
}
Write-ManagedInstallTiming -Name 'copy-artifact-host-to-guest' -StartedAt $stepStartedAt -Details "method=$copyMethod"
$repairCopyMethod = ''
if (-not [string]::IsNullOrWhiteSpace($RepairPackageSource) -and (Test-Path -LiteralPath $RepairPackageSource)) {
  $stepStartedAt = Get-Date
  $repairCopyMethod = Copy-AppArtifactToGuest -VmName $VmName -Credential $cred -HostSource $RepairPackageSource -GuestTempPath $guestRepairTemp
  Write-ManagedInstallTiming -Name 'copy-repair-package-host-to-guest' -StartedAt $stepStartedAt -Details "method=$repairCopyMethod"
}
$hostUtcIsoForLaunch = [DateTime]::UtcNow.ToString('o')

$guestInstallPayloadJson = [ordered]@{
  exePath = $guestAppExe
  freshInstall = [bool]$guestState.freshInstall
  tempPath = $guestTemp
  repairTempPath = $guestRepairTemp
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
  managedWorkspaceIds = $ManagedWorkspaceIds
  emailTaskTriggersEnabled = $EmailTaskTriggersEnabled
  managedDevicePrivateKeyBase64 = $ManagedDevicePrivateKeyBase64
  managedDeviceAccountsBase64 = $ManagedDeviceAccountsBase64
  codexProxyWrapperPs1Base64 = $CodexProxyWrapperPs1Base64
  codexSignedProxyJsBase64 = $CodexSignedProxyJsBase64
  deploymentCleanupScript = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'remove-managed-windows-deployments.ps1'))
  deploymentNativeInspectionScript = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'inspect-managed-windows-deployment.ps1'))
  stagingCleanupScript = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'remove-managed-windows-staging.ps1'))
  nativeControlBootstrapScript = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'managed-windows-native-controls.ps1'))
  hostUtcIso = $hostUtcIsoForLaunch
  launchWaitSeconds = $LaunchWaitSeconds
  guestHealthWaitSeconds = $GuestHealthWaitSeconds
  copyMethod = $copyMethod
  repairCopyMethod = $repairCopyMethod
  hostSourceIsDirectory = $hostSourceIsDirectory
  unpackedRuntimeOnly = [bool]$UnpackedRuntimeOnly
  fullAppBundle = [bool]$FullAppBundle
  fullAppReceiptSha256 = $FullAppReceiptSha256
  staleManagedArtifactPaths = $guestStaleManagedArtifactPaths
  allowDisruptiveCutover = [bool]$AllowDisruptiveCutover
  resultPath = $guestInstallResultTemp
} | ConvertTo-Json -Compress

$hostInstallPayloadPath = Join-Path $env:TEMP ("aglit-managed-install-payload-{0}.json" -f ([Guid]::NewGuid().ToString('N')))
Set-Content -LiteralPath $hostInstallPayloadPath -Value $guestInstallPayloadJson -Encoding UTF8
try {
  $stepStartedAt = Get-Date
  $payloadCopyMethod = Copy-AppArtifactToGuest -VmName $VmName -Credential $cred -HostSource $hostInstallPayloadPath -GuestTempPath $guestInstallPayloadTemp
  Write-ManagedInstallTiming -Name 'copy-install-payload-host-to-guest' -StartedAt $stepStartedAt -Details "method=$payloadCopyMethod"
} finally {
  Remove-Item -LiteralPath $hostInstallPayloadPath -Force -ErrorAction SilentlyContinue
}

$stepStartedAt = Get-Date
$installInvokeError = $null
$installInvokeOutput = $null
try {
  $guestInstallScriptBlock = {
  param($payloadPath)

  try {
    $payloadJson = Get-Content -LiteralPath $payloadPath -Raw -Encoding UTF8
    $payload = $payloadJson | ConvertFrom-Json
  } finally {
    Remove-Item -LiteralPath $payloadPath -Force -ErrorAction Stop
  }
  $exePath = [string]$payload.exePath
  $freshInstall = $payload.freshInstall -is [bool] -and $payload.freshInstall
  $tempPath = [string]$payload.tempPath
  $repairTempPath = [string]$payload.repairTempPath
  $destPath = [string]$payload.destPath
  $destUnpackedDistElectron = [string]$payload.destUnpackedDistElectron
  $seedAppRoot = [string]$payload.seedAppRoot
  $runtimeUserName = [string]$payload.runtimeUserName
  $runtimeProfileRoot = [string]$payload.runtimeProfileRoot
  $credentialStartupDir = [string]$payload.credentialStartupDir
  $startupDir = [string]$payload.startupDir
  $guestPassword = [string]$payload.guestPassword
  $launchWaitSeconds = [int]$payload.launchWaitSeconds
  $guestHealthWaitSeconds = 60
  try {
    $guestHealthWaitSeconds = [int]$payload.guestHealthWaitSeconds
  } catch {}
  if ($guestHealthWaitSeconds -lt 5 -or $guestHealthWaitSeconds -gt 900) {
    throw 'GuestHealthWaitSeconds must be between 5 and 900; refusing to silently shorten the readiness window.'
  }
  $hostSourceIsDirectory = [bool]$payload.hostSourceIsDirectory
  $unpackedRuntimeOnly = [bool]$payload.unpackedRuntimeOnly
  if ($payload.PSObject.Properties['fullAppBundle'] -and $payload.fullAppBundle -isnot [bool]) {
    throw 'fullAppBundle must be a boolean.'
  }
  $fullAppBundle = $payload.fullAppBundle -is [bool] -and $payload.fullAppBundle
  $completeAppPayloadRoot = $null
  $fullAppAsarWebSocketVerified = $false
  $fullAppReceiptSha256 = [string]$payload.fullAppReceiptSha256
  $staleManagedArtifactPaths = @($payload.staleManagedArtifactPaths | ForEach-Object { [string]$_ })
  $allowDisruptiveCutover = [bool]$payload.allowDisruptiveCutover
  $managedDeviceId = [string]$payload.managedDeviceId
  $managedDeviceName = [string]$payload.managedDeviceName
  $managedWorkspaceIds = [string]$payload.managedWorkspaceIds
  $emailTaskTriggersEnabled = [string]$payload.emailTaskTriggersEnabled
  $managedDevicePrivateKeyBase64 = [string]$payload.managedDevicePrivateKeyBase64
  $managedDeviceAccountsBase64 = [string]$payload.managedDeviceAccountsBase64
  $codexProxyWrapperPs1Base64 = [string]$payload.codexProxyWrapperPs1Base64
  $codexSignedProxyJsBase64 = [string]$payload.codexSignedProxyJsBase64
  $hostUtcIso = [string]$payload.hostUtcIso
  $resultPath = [string]$payload.resultPath
  $progressPath = "$resultPath.progress.log"
  $guestInstallStartedAt = Get-Date
  $guestTimings = New-Object System.Collections.Generic.List[object]
  $resourcesInstallLock = $null
  $resourcesPublished = $false
  $browserSetupPending = $false
  $liveResourcesDir = ''
  $previousResourcesDir = ''
  function Add-GuestTiming {
    param(
      [string]$Name,
      [datetime]$StartedAt,
      [string]$Details = ''
    )

    $endedAt = Get-Date
    $guestTimings.Add([ordered]@{
      name = $Name
      elapsedMs = [int][Math]::Round(($endedAt - $StartedAt).TotalMilliseconds)
      totalMs = [int][Math]::Round(($endedAt - $guestInstallStartedAt).TotalMilliseconds)
      details = $Details
    }) | Out-Null
    try {
      $line = "[timing] scope=windows-guest name=$Name elapsedMs=$([int][Math]::Round(($endedAt - $StartedAt).TotalMilliseconds)) totalMs=$([int][Math]::Round(($endedAt - $guestInstallStartedAt).TotalMilliseconds))"
      if (-not [string]::IsNullOrWhiteSpace($Details)) {
        $line += " details=$Details"
      }
      # Catch the error locally; nonterminating errors escape via PowerShell remoting.
      Add-Content -LiteralPath $progressPath -Value $line -Encoding UTF8 -ErrorAction Stop
    } catch {}
  }

	  try {
	  $resourcesInstallLock = [System.IO.File]::Open(
	    "$(Split-Path -Parent $destPath).managed-install.lock",
	    [System.IO.FileMode]::OpenOrCreate,
	    [System.IO.FileAccess]::ReadWrite,
	    [System.IO.FileShare]::None
	  )
	  function Stop-ManagedAglitRuntime {
	    foreach ($taskName in @('Aglit AI Prod Startup', 'Aglit AI Prod Interactive Recovery')) {
	      try { Disable-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue | Out-Null } catch {}
	      try { Stop-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue } catch {}
	    }
	    # Scheduled-task stop does not necessarily reap a detached startup loop.
	    # Terminate only launchers for this installation before stopping its app processes.
	    $ownedStartupPaths = @(
	      (Join-Path $startupDir 'Start Aglit AI Prod.ps1'),
	      (Join-Path $startupDir 'Start Aglit AI Prod.cmd')
	    )
	    foreach ($launcher in @(Get-CimInstance Win32_Process -ErrorAction Stop)) {
	      if ($launcher.ProcessId -eq $PID -or $launcher.Name -notin @('powershell.exe', 'pwsh.exe', 'cmd.exe')) { continue }
	      $ownedLauncher = $false
	      foreach ($ownedStartupPath in $ownedStartupPaths) {
	        if ([string]$launcher.CommandLine -and ([string]$launcher.CommandLine).IndexOf($ownedStartupPath, [System.StringComparison]::OrdinalIgnoreCase) -ge 0) {
	          $ownedLauncher = $true
	        }
	      }
	      if ($ownedLauncher) {
	        & taskkill.exe /PID $launcher.ProcessId /T /F 2>$null | Out-Null
	      }
	    }
	    for ($stopAttempt = 1; $stopAttempt -le 16; $stopAttempt++) {
	      $managedProcesses = @(
	        Get-CimInstance Win32_Process -ErrorAction SilentlyContinue |
	          Where-Object {
	            $_.ProcessId -and (
	              ($_.ExecutablePath -and $_.ExecutablePath.StartsWith(
	                ((Split-Path -Parent $exePath).TrimEnd('\') + '\'),
	                [System.StringComparison]::OrdinalIgnoreCase
	              ) -and $_.Name -ine 'cloudflared.exe')
	            )
	          }
	      ) | Where-Object { $_ -and $_.ProcessId -and $_.ProcessId -ne $PID }
	      if (-not $managedProcesses) {
	        break
	      }
	      foreach ($managedProcess in $managedProcesses) {
	        try { Stop-Process -Id $managedProcess.ProcessId -Force -ErrorAction SilentlyContinue } catch {}
	      }
	      Start-Sleep -Milliseconds 750
	    }
	  }


  $guestStepStartedAt = Get-Date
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
  Add-GuestTiming -Name 'configure-privacy-policy' -StartedAt $guestStepStartedAt

  function Invoke-ManagedStagingRetention {
    # Generation promotion returns before legacy resource retirement. Retire only
    # completed, unreferenced archive inputs on both successful install paths.
    try {
      $retention = & ([scriptblock]::Create([string]$payload.stagingCleanupScript)) -AppRoot $appRoot -SdkConfigPath $sdkConfigPath -ObservedBefore $cleanupObservedBefore -ResourcesInstallLock $resourcesInstallLock
      Write-Output ("Managed Windows staging retention: " + $retention)
    } catch {
      Write-Warning 'Managed Windows staging retention deferred; install inputs preserved.'
    }
  }

  function Get-ManagedWindowsSupervisorStatus {
    param([hashtable]$Headers)
    if (-not $Headers -or [string]::IsNullOrWhiteSpace([string]$Headers['x-aglit-sdk-authorization'])) {
      throw 'Managed Windows supervisor status requires the existing local SDK credential.'
    }
    return (Invoke-RestMethod -Uri 'http://127.0.0.1:49118/__aglit/deploy/status' -Headers $Headers -TimeoutSec 10)
  }

  function Invoke-ManagedWindowsGenerationPromotion {
    param([string]$CandidateExe, [string]$GenerationId, $ExpectedBuild,
          [int]$ExpectedSupervisorPid, [hashtable]$Headers)
    $before = Get-ManagedWindowsSupervisorStatus -Headers $Headers
    $controllerFingerprint = [string]$before.supervisor.process.buildInfo.supervisorFingerprint
    if ($before.success -ne $true -or $before.supervisor.process.pid -ne $ExpectedSupervisorPid -or
        [string]::IsNullOrWhiteSpace($controllerFingerprint)) {
      throw 'Windows controller ownership changed before promotion.'
    }
    $servingVersion = $before.supervisor.capabilities.servingDeploymentCompletionVersion
    $servingCompletion = ($servingVersion -is [int] -or $servingVersion -is [long]) -and $servingVersion -ge 1
    $completion = if ($servingCompletion) { 'serving' } else { 'cleanup' }
    $request = @{appPath=$CandidateExe;generationId=$GenerationId}
    if ($servingCompletion) { $request.completion = 'serving' }
    $requestStartedAt = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    $deferredCleanup = $false
    $promotion = $null
    try {
      # Promotion consumes its stage. Never retry this POST after uncertain observation.
      $promotion = Invoke-RestMethod -Method POST -Uri 'http://127.0.0.1:49118/__aglit/deploy/promote' -Headers $Headers -ContentType 'application/json' -Body ($request | ConvertTo-Json -Compress) -TimeoutSec 600
      if ($promotion.success -ne $true -or $promotion.activeGenerationId -cne $GenerationId) {
        throw 'Windows promotion did not activate the exact candidate.'
      }
    } catch {
      # Preserve the legacy exact cleanup-error recovery. Serving rejection and arbitrary
      # errors are failures even when an alias or generation happens to look healthy.
      if ($servingCompletion -or -not $_.Exception.Response -or [int]$_.Exception.Response.StatusCode -ne 409) { throw }
      $receipt = $null
      try { $receipt = $_.ErrorDetails.Message | ConvertFrom-Json } catch {}
      if ($receipt.error -cne 'generation_cleanup_incomplete' -or
          $receipt.requestedGenerationId -cne $GenerationId -or
          $receipt.activeGenerationId -cne $GenerationId) { throw }
      $deferredCleanup = $true
    }
    $after = Get-ManagedWindowsSupervisorStatus -Headers $Headers
    $active = $after.supervisor.generations.($GenerationId)
    if ($after.success -ne $true -or $after.supervisor.activeGenerationId -cne $GenerationId -or
        $after.supervisor.process.pid -ne $ExpectedSupervisorPid -or $active.status -ne 'ready' -or
        $after.supervisor.process.buildInfo.supervisorFingerprint -cne $controllerFingerprint -or
        -not ($active.pid -is [int] -or $active.pid -is [long]) -or $active.pid -lt 1 -or
        [string]::IsNullOrWhiteSpace([string]$active.appPath)) {
      throw 'Windows promotion did not retain the stable supervisor and exact active candidate.'
    }
    foreach ($port in @($active.mainPort, $active.remotePort)) {
      if (-not ($port -is [int] -or $port -is [long]) -or $port -lt 1 -or $port -gt 65535) {
        throw 'Windows promoted candidate has invalid endpoint ports.'
      }
    }
    $canary = Invoke-RestMethod -Uri ('http://127.0.0.1:49118/__aglit/deploy/canary/' + $GenerationId + '/health') -Headers $Headers -TimeoutSec 15
    if ($canary.success -ne $true -or $canary.generationId -cne $GenerationId -or
        $canary.generationHealth.ok -ne $true -or $canary.generationHealth.mainOk -ne $true -or
        $canary.generationHealth.remoteOk -ne $true -or
        $canary.generationHealth.mainGenerationId -cne $GenerationId -or
        $canary.generationHealth.remoteGenerationId -cne $GenerationId) {
      throw 'Windows promoted candidate does not serve both generation endpoints.'
    }
    $main = Invoke-RestMethod -Uri ('http://127.0.0.1:' + $active.mainPort + '/health') -TimeoutSec 10
    $remote = Invoke-RestMethod -Uri ('http://127.0.0.1:' + $active.remotePort + '/__aglit/runtime/desktop-capture-ready?timeoutMs=10000') -Headers $Headers -TimeoutSec 15
    $buildPath = Join-Path (Split-Path -Parent $active.appPath) 'resources\app.asar.unpacked\dist-electron\desktop-app\build-info.json'
    $actualBuild = Get-Content -LiteralPath $buildPath -Raw | ConvertFrom-Json
    if ([string]::IsNullOrWhiteSpace([string]$ExpectedBuild.gitCommit) -or
        [string]::IsNullOrWhiteSpace([string]$ExpectedBuild.buildId) -or
        [string]::IsNullOrWhiteSpace([string]$ExpectedBuild.fingerprint) -or
        $actualBuild.gitCommit -cne $ExpectedBuild.gitCommit -or $actualBuild.buildId -cne $ExpectedBuild.buildId -or
        $actualBuild.fingerprint -cne $ExpectedBuild.fingerprint -or
        $main.status -cne 'ok' -or $remote.status -cne 'ready' -or $remote.success -ne $true -or
        $main.generationId -cne $GenerationId -or $remote.generationId -cne $GenerationId -or
        $main.buildInfo.gitCommit -cne $ExpectedBuild.gitCommit -or
        $main.buildInfo.fingerprint -cne $ExpectedBuild.fingerprint) {
      throw 'Windows active candidate live build does not match the staged release.'
    }
    if ($servingCompletion) {
      $proof = $active.deployServing
      $verifiedAt = $proof.verifiedAt
      if ($promotion.completion -cne 'serving' -or -not ($active.desktopCaptureReady -is [bool]) -or
          $active.desktopCaptureReady -ne $true -or
          $proof.generationId -cne $GenerationId -or $proof.appPath -cne $active.appPath -or
          $proof.fingerprint -cne $ExpectedBuild.fingerprint -or $proof.gitCommit -cne $ExpectedBuild.gitCommit -or
          -not ($verifiedAt -is [int] -or $verifiedAt -is [long] -or $verifiedAt -is [double]) -or
          [double]::IsNaN([double]$verifiedAt) -or [double]::IsInfinity([double]$verifiedAt) -or
          $verifiedAt -lt $requestStartedAt -or $verifiedAt -gt ([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() + 5000)) {
        throw 'Windows promotion has no fresh persisted serving proof.'
      }
      foreach ($key in @('generationId','appPath','fingerprint','gitCommit','verifiedAt')) {
        if ($promotion.deployServing.$key -cne $proof.$key) { throw 'Windows serving response and durable proof disagree.' }
      }
    }
    # Health reads yield. Confirm the same controller, runtime and proof still own serving.
    $final = Get-ManagedWindowsSupervisorStatus -Headers $Headers
    $finalActive = $final.supervisor.generations.($GenerationId)
    if ($final.success -ne $true -or $final.supervisor.activeGenerationId -cne $GenerationId -or
        $final.supervisor.process.pid -ne $ExpectedSupervisorPid -or
        $final.supervisor.process.buildInfo.supervisorFingerprint -cne $controllerFingerprint) {
      throw 'Windows serving ownership changed during verification.'
    }
    foreach ($key in @('appPath','pid','status','mainPort','remotePort','desktopCaptureReady')) {
      if ($finalActive.$key -cne $active.$key) { throw 'Windows generation identity changed during verification.' }
    }
    if ($servingCompletion) {
      foreach ($key in @('generationId','appPath','fingerprint','gitCommit','verifiedAt')) {
        if ($finalActive.deployServing.$key -cne $proof.$key) { throw 'Windows durable serving proof changed during verification.' }
      }
    }
    if ($deferredCleanup -or $finalActive.deployCleanup.status -ne 'complete') {
      Write-Warning ('Windows promotion verified; older generation cleanup deferred: ' + $finalActive.deployCleanup.error)
    }
    $final | Add-Member -NotePropertyName deploymentCompletion -NotePropertyValue $completion -Force
    return $final
  }

  function Assert-ManagedWindowsColdRefreshIdle {
    param($Status, $Expected, [hashtable]$Headers)
    function Get-ControllerOwnershipSnapshot($Snapshot) {
      $owner = $Snapshot.supervisor.process
      $publisherOwner = $Snapshot.supervisor.persistentPublisher
      $publisherProperty = $Snapshot.supervisor.PSObject.Properties['persistentPublisher']
      $publisherAbsent = $publisherProperty -and $null -eq $publisherOwner
      if ($Snapshot.success -ne $true -or
          [string]::IsNullOrWhiteSpace([string]$Snapshot.supervisor.activeGenerationId) -or
          -not ($owner.pid -is [int] -or $owner.pid -is [long]) -or $owner.pid -lt 1 -or
          [string]::IsNullOrWhiteSpace([string]$owner.appPath) -or
          [string]::IsNullOrWhiteSpace([string]$owner.buildInfo.supervisorFingerprint) -or
          -not $publisherProperty -or
          (-not $publisherAbsent -and (
            -not ($publisherOwner.pid -is [int] -or $publisherOwner.pid -is [long]) -or $publisherOwner.pid -lt 1 -or
            [string]::IsNullOrWhiteSpace([string]$publisherOwner.fingerprint))) -or
          $null -eq $Snapshot.supervisor.generations) {
        throw 'Windows controller refresh has missing ownership identities.'
      }
      $topology = @($Snapshot.supervisor.generations.PSObject.Properties | Sort-Object Name -CaseSensitive | ForEach-Object {
        $generation = $_.Value
        if ([string]::IsNullOrWhiteSpace($_.Name) -or
            -not ($generation.pid -is [int] -or $generation.pid -is [long]) -or $generation.pid -lt 1 -or
            [string]::IsNullOrWhiteSpace([string]$generation.status) -or
            [string]::IsNullOrWhiteSpace([string]$generation.appPath) -or
            -not ($generation.mainPort -is [int] -or $generation.mainPort -is [long]) -or
            $generation.mainPort -lt 1 -or $generation.mainPort -gt 65535 -or
            -not ($generation.remotePort -is [int] -or $generation.remotePort -is [long]) -or
            $generation.remotePort -lt 1 -or $generation.remotePort -gt 65535) {
          throw 'Windows controller refresh has missing generation ownership identities.'
        }
        [ordered]@{id=$_.Name;pid=$generation.pid;status=$generation.status;appPath=$generation.appPath;mainPort=$generation.mainPort;remotePort=$generation.remotePort}
      })
      if ($topology.Count -eq 0 -or -not $Snapshot.supervisor.generations.PSObject.Properties[$Snapshot.supervisor.activeGenerationId]) {
        throw 'Windows controller refresh has no verified active generation ownership.'
      }
      # Global revision includes routine health timestamps; compare ownership only.
      return ([ordered]@{active=$Snapshot.supervisor.activeGenerationId;pid=$owner.pid;appPath=$owner.appPath;fingerprint=$owner.buildInfo.supervisorFingerprint;publisherPid=$publisherOwner.pid;publisherFingerprint=$publisherOwner.fingerprint;generations=$topology} | ConvertTo-Json -Depth 8 -Compress)
    }
    if ((Get-ControllerOwnershipSnapshot $Status) -cne (Get-ControllerOwnershipSnapshot $Expected)) {
      throw 'Windows controller refresh ownership changed; serving work preserved.'
    }
    $publisher = $Status.supervisor.persistentPublisher
    # Explicit null is the authoritative no-publisher state when media fanout is disabled.
    # Ownership snapshots still require the field, and every live generation must prove idle.
    if ($null -ne $publisher -and (-not ($publisher.ready -is [bool]) -or $publisher.ready -ne $false)) {
      throw 'Windows cold controller refresh requires a publisher explicitly not ready.'
    }
    if ($null -eq $Status.supervisor.sessionPins -or @($Status.supervisor.sessionPins.PSObject.Properties).Count -ne 0) {
      throw 'Windows controller refresh has pinned or unknown session ownership.'
    }
    foreach ($retired in @($Status.supervisor.generations.PSObject.Properties | Where-Object { $_.Value.status -in @('stopped', 'failed') })) {
      if ($retired.Value.pid -and (Get-Process -Id $retired.Value.pid -ErrorAction SilentlyContinue)) {
        throw 'Windows controller refresh found a live process in an unverified retired generation.'
      }
    }
    $live = @($Status.supervisor.generations.PSObject.Properties | Where-Object { $_.Value.status -notin @('stopped', 'failed') })
    if ($live.Count -eq 0) { throw 'Windows controller refresh has no live generation.' }
    foreach ($property in $live) {
      $generation = $property.Value
      if ($generation.status -notin @('ready', 'draining') -or $generation.mainPort -lt 1 -or $generation.mainPort -gt 65535) {
        throw 'Windows controller refresh cannot prove a live generation is idle.'
      }
      $drain = Invoke-RestMethod -Uri ("http://127.0.0.1:" + $generation.mainPort + '/system/deploy/drain-status') -Headers $Headers -TimeoutSec 10
      foreach ($count in @('activeProviderInvocations', 'activeWebRtcSessions', 'unknownProviderLinkages')) {
        if ($null -eq $drain.$count -or (-not ($drain.$count -is [int] -or $drain.$count -is [long] -or $drain.$count -is [double])) -or $drain.$count -ne 0) {
          throw "Windows controller refresh rejected generation $($property.Name): $count is not exactly zero."
        }
      }
      if ($drain.success -ne $true -or $drain.generationId -cne $property.Name -or
          $null -eq $drain.activeTaskRuns -or @($drain.activeTaskRuns).Count -ne 0) {
        throw 'Windows controller refresh found active tasks or unverified generation drain.'
      }
    }
  }

  function Wait-ManagedWindowsControllerIdentity {
    param([string]$Fingerprint, [string]$ActiveGenerationId, [string]$ControllerExe, [hashtable]$Headers, [string]$PublisherFingerprint, [bool]$PublisherAbsent = $false)
    $deadline = (Get-Date).AddSeconds(300)
    do {
      try {
        $config = Get-Content -LiteralPath $sdkConfigPath -Raw | ConvertFrom-Json
        $currentHeaders = @{ 'x-aglit-sdk-authorization' = [string]$config.token }
        $observed = Get-ManagedWindowsSupervisorStatus -Headers $currentHeaders
        $observedActiveGenerationId = [string]$observed.supervisor.activeGenerationId
        $active = $observed.supervisor.generations.($observedActiveGenerationId)
        # A cold controller has no in-memory generation table to inherit. It
        # restores the same durable runtime as a new *-recovery generation. Treat
        # that as continuity only after the exact controller, publisher, runtime
        # live health and publisher identity checks below all pass.
        $acceptedActiveGeneration = $observedActiveGenerationId -ceq $ActiveGenerationId -or
          $observedActiveGenerationId.EndsWith('-recovery', [StringComparison]::Ordinal)
        if ($observed.success -eq $true -and $acceptedActiveGeneration -and
            $observed.supervisor.process.buildInfo.supervisorFingerprint -ceq $Fingerprint -and
            [IO.Path]::GetFullPath([string]$observed.supervisor.process.appPath) -ieq [IO.Path]::GetFullPath($ControllerExe) -and
            $active.status -eq 'ready' -and
            (($PublisherAbsent -and $observed.supervisor.PSObject.Properties['persistentPublisher'] -and $null -eq $observed.supervisor.persistentPublisher) -or
             (-not $PublisherAbsent -and -not [string]::IsNullOrWhiteSpace($PublisherFingerprint) -and $observed.supervisor.persistentPublisher.fingerprint -ceq $PublisherFingerprint -and $observed.supervisor.persistentPublisher.alive -eq $true))) {
          $canary = Invoke-RestMethod -Uri ("http://127.0.0.1:49118/__aglit/deploy/canary/" + $observedActiveGenerationId + '/health') -Headers $currentHeaders -TimeoutSec 15
          # Status may retain the first failed startup probe. Test live health rather
          # than waiting for that cached result to change. Windows does not maintain
          # the Darwin-only desktopCaptureReady promotion flag; real desktop capture
          # remains a separate post-deploy QA check.
          if ($canary.success -eq $true -and $canary.generationId -ceq $observedActiveGenerationId -and
              $canary.generationHealth.ok -eq $true) {
            # Live controller continuity is independent of old-generation drain.
            # Preserve the cleanup receipt; do not repeat promotion just to reap files.
            return $observed
          }
        }
      } catch {
        if ($_.Exception.Response -and [int]$_.Exception.Response.StatusCode -in @(401,403)) { throw }
      }
      Start-Sleep -Seconds 2
    } while ((Get-Date) -lt $deadline)
    throw 'Windows controller refresh failed exact build, preserved generation, live health or publisher verification.'
  }

  function Update-ManagedWindowsControllerService {
    param([string]$CandidateExe, $CandidateBuild, $Expected, [hashtable]$Headers)
    if ($Expected.supervisor.capabilities.controllerServiceAdoptionVersion -lt 1) { return $null }
    if ([string]$CandidateBuild.publisherFingerprint -cne [string]$Expected.supervisor.persistentPublisher.fingerprint) { return $null }
    $ownerExe = [string]$Expected.supervisor.process.appPath
    $ownerRoot = Join-Path (Split-Path -Parent $ownerExe) 'resources\app.asar.unpacked\dist-electron\desktop-app'
    $candidateRoot = Join-Path (Split-Path -Parent $CandidateExe) 'resources\app.asar.unpacked\dist-electron\desktop-app'
    $manifestPath = Join-Path $ownerRoot 'build-info.json'
    $loaded = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
    if ([string]$loaded.supervisorFingerprint -cne [string]$Expected.supervisor.process.buildInfo.supervisorFingerprint) {
      throw 'Windows controller manifest differs from loaded identity; adoption preserved current owner.'
    }
    $servicePath = 'electron/runtime-generation-supervisor.js'
    # This bootstrap uses the existing same-path adoption API. Only a service-only
    # revision may update this fixed owner; API generations remain immutable.
    if (@($loaded.files).Count -ne @($CandidateBuild.files).Count) { return $null }
    $executedOwnerArtifacts = @('electron/runtime-supervisor.js', 'electron/runtime-generation-supervisor.js',
      'api/src/services/core/sqlite-storage-worker.cjs', 'api/src/services/core/sqlite-task-list-index.cjs',
      'electron/persistent-desktop-publisher.html', 'electron/persistent-desktop-publisher-preload.js',
      'electron/persistent-desktop-publisher-renderer.js')
    foreach ($artifact in $executedOwnerArtifacts) {
      if (@($CandidateBuild.files | Where-Object { $_.path -ceq $artifact }).Count -ne 1) { return $null }
    }
    foreach ($record in $CandidateBuild.files) {
      $prior = @($loaded.files | Where-Object { $_.path -ceq $record.path })
      if ($prior.Count -ne 1 -or ($record.path -cne $servicePath -and $prior[0].sha256 -cne $record.sha256)) { return $null }
      if ($executedOwnerArtifacts -cnotcontains $record.path) { continue }
      $candidateFile = Join-Path $candidateRoot $record.path
      $ownerFile = Join-Path $ownerRoot $record.path
      if (-not (Test-Path -LiteralPath $candidateFile -PathType Leaf) -or
          (Get-FileHash -LiteralPath $candidateFile -Algorithm SHA256).Hash -ine $record.sha256 -or
          -not (Test-Path -LiteralPath $ownerFile -PathType Leaf) -or
          (Get-FileHash -LiteralPath $ownerFile -Algorithm SHA256).Hash -ine $prior[0].sha256) {
        throw 'Windows controller adoption artifact verification failed; current owner preserved.'
      }
    }
    $fresh = Get-ManagedWindowsSupervisorStatus -Headers $Headers
    if ($fresh.supervisor.process.pid -ne $Expected.supervisor.process.pid -or
        $fresh.supervisor.activeGenerationId -cne $Expected.supervisor.activeGenerationId -or
        $fresh.supervisor.persistentPublisher.pid -ne $Expected.supervisor.persistentPublisher.pid -or
        $fresh.supervisor.process.buildInfo.supervisorFingerprint -cne $loaded.supervisorFingerprint) {
      throw 'Windows controller ownership changed before service adoption.'
    }
    $revision = Join-Path (Split-Path -Parent $ownerRoot) ('controller-service-revisions\' + [guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Path $revision -Force | Out-Null
    $serviceFile = Join-Path $ownerRoot $servicePath
    $nextService = Join-Path (Split-Path -Parent $serviceFile) ('controller-next-' + [guid]::NewGuid().ToString('N') + '.js')
    $nextManifest = Join-Path $ownerRoot ('build-info-next-' + [guid]::NewGuid().ToString('N') + '.json')
    $oldService = Join-Path $revision 'runtime-generation-supervisor.js'
    $oldManifest = Join-Path $revision 'build-info.json'
    Copy-Item -LiteralPath (Join-Path $candidateRoot $servicePath) -Destination $nextService
    Copy-Item -LiteralPath (Join-Path $candidateRoot 'build-info.json') -Destination $nextManifest
    Copy-Item -LiteralPath $serviceFile -Destination $oldService
    Copy-Item -LiteralPath $manifestPath -Destination $oldManifest
    $serviceReplaced = $false
    $manifestReplaced = $false
    try {
      [IO.File]::Replace($nextService, $serviceFile, (Join-Path $revision 'replaced-service.js'))
      $serviceReplaced = $true
      [IO.File]::Replace($nextManifest, $manifestPath, (Join-Path $revision 'replaced-build-info.json'))
      $manifestReplaced = $true
      Invoke-RestMethod -Method POST -Uri 'http://127.0.0.1:49118/__aglit/deploy/restart-supervisor' -Headers $Headers -ContentType 'application/json' -Body '{}' -TimeoutSec 120 | Out-Null
      $after = Get-ManagedWindowsSupervisorStatus -Headers $Headers
      if ($after.supervisor.process.pid -ne $Expected.supervisor.process.pid -or
          $after.supervisor.activeGenerationId -cne $Expected.supervisor.activeGenerationId -or
          $after.supervisor.persistentPublisher.pid -ne $Expected.supervisor.persistentPublisher.pid -or
          $after.supervisor.persistentPublisher.alive -ne $true -or
          $after.supervisor.process.buildInfo.supervisorFingerprint -cne $CandidateBuild.supervisorFingerprint) {
        throw 'Windows preserving controller adoption identity verification failed.'
      }
      return $after
    } catch {
      $adoptionError = $_
      $observed = Get-ManagedWindowsSupervisorStatus -Headers $Headers
      # Never restore bytes underneath code that may already have been adopted.
      if ($observed.supervisor.process.pid -ne $Expected.supervisor.process.pid) {
        throw 'Windows controller adoption outcome changed ownership; preserving current files and work.'
      }
      if ($observed.supervisor.process.buildInfo.supervisorFingerprint -ceq $CandidateBuild.supervisorFingerprint) {
        throw 'Windows controller service was adopted but continuity verification failed; preserving live owner.'
      }
      if ($observed.supervisor.process.buildInfo.supervisorFingerprint -cne $loaded.supervisorFingerprint) {
        throw 'Windows controller adoption outcome is unknown; preserving current files and work.'
      }
      if ($manifestReplaced) { Copy-Item -LiteralPath $oldManifest -Destination $manifestPath -Force }
      if ($serviceReplaced) { Copy-Item -LiteralPath $oldService -Destination $serviceFile -Force }
      throw $adoptionError
    } finally {
      Remove-Item -LiteralPath $nextService,$nextManifest -Force -ErrorAction SilentlyContinue
    }
  }

  function Restore-ManagedWindowsIdleProbeRuntime {
    param($Expected, [hashtable]$Headers)
    $fresh = Get-ManagedWindowsSupervisorStatus -Headers $Headers
    $activeId = [string]$Expected.supervisor.activeGenerationId
    $active = $Expected.supervisor.generations.($activeId)
    if ($fresh.success -ne $true -or $fresh.supervisor.activeGenerationId -cne $activeId -or
        $fresh.supervisor.process.pid -ne $Expected.supervisor.process.pid -or
        $fresh.supervisor.process.buildInfo.supervisorFingerprint -cne $Expected.supervisor.process.buildInfo.supervisorFingerprint -or
        $fresh.supervisor.generations.($activeId).appPath -cne $active.appPath -or
        [string]::IsNullOrWhiteSpace([string]$active.appPath)) {
      throw 'Windows idle-probe recovery ownership changed; preserving runtime.'
    }
    # The old controller may predate recover-active support for unhealthy live
    # generations. Its normal isolated promotion path preserves old work until
    # native ownership drains; never kill a process or force-reap to pass this gate.
    $recoveryId = 'idle-probe-recovery-' + [Guid]::NewGuid().ToString('N')
    $promotion = Invoke-RestMethod -Method POST -Uri 'http://127.0.0.1:49118/__aglit/deploy/promote' -Headers $Headers -ContentType 'application/json' -Body (@{appPath=$active.appPath;generationId=$recoveryId} | ConvertTo-Json -Compress) -TimeoutSec 300
    if ($promotion.success -ne $true -or $promotion.activeGenerationId -cne $recoveryId -or $promotion.deployCleanup.status -ne 'complete') {
      throw 'Windows idle-probe recovery did not confirm exact replacement promotion.'
    }
    $deadline = (Get-Date).AddSeconds(90)
    do {
      $fresh = Get-ManagedWindowsSupervisorStatus -Headers $Headers
      if ($fresh.success -ne $true -or $fresh.supervisor.activeGenerationId -cne $recoveryId -or
          $fresh.supervisor.process.pid -ne $Expected.supervisor.process.pid -or
          $fresh.supervisor.process.buildInfo.supervisorFingerprint -cne $Expected.supervisor.process.buildInfo.supervisorFingerprint) {
        throw 'Windows idle-probe recovery changed controller ownership.'
      }
      $otherLive = @($fresh.supervisor.generations.PSObject.Properties | Where-Object { $_.Name -cne $recoveryId -and $_.Value.status -notin @('stopped','failed') })
      if ($otherLive.Count -eq 0 -and $fresh.supervisor.generations.($recoveryId).deployCleanup.status -eq 'complete') {
        # Re-prove all safety conditions from the replacement's authoritative
        # drain endpoint. A busy/unknown result still aborts the controller swap.
        Assert-ManagedWindowsColdRefreshIdle -Status $fresh -Expected $fresh -Headers $Headers
        return $fresh
      }
      Start-Sleep -Seconds 2
    } while ((Get-Date) -lt $deadline)
    throw 'Windows idle-probe recovery retained old owners; controller refresh aborted.'
  }

  function Refresh-ManagedWindowsIdleController {
    param([string]$CandidateExe, $CandidateBuild, $Expected, [hashtable]$Headers, [switch]$RecoveryAttempted)
    $expectedFingerprint = [string]$Expected.supervisor.process.buildInfo.supervisorFingerprint
    $candidateFingerprint = [string]$CandidateBuild.supervisorFingerprint
    if ([string]::IsNullOrWhiteSpace($expectedFingerprint) -or [string]::IsNullOrWhiteSpace($candidateFingerprint) -or
        [string]::IsNullOrWhiteSpace([string]$CandidateBuild.publisherFingerprint) -or
        -not $Expected.supervisor.PSObject.Properties['persistentPublisher'] -or
        ($null -ne $Expected.supervisor.persistentPublisher -and [string]::IsNullOrWhiteSpace([string]$Expected.supervisor.persistentPublisher.fingerprint))) {
      throw 'Windows controller refresh requires exact loaded and candidate fingerprints.'
    }
    if ($candidateFingerprint -ceq $expectedFingerprint) { return $Expected }
    $preservingAdoption = Update-ManagedWindowsControllerService -CandidateExe $CandidateExe -CandidateBuild $CandidateBuild -Expected $Expected -Headers $Headers
    if ($null -ne $preservingAdoption) { return $preservingAdoption }
    # A controller handoff is safe without a maintenance flag only after the
    # transaction below proves every generation is idle, there are no session
    # pins, tasks, provider calls or WebRTC peers, and the publisher is not
    # serving. Recheck that proof immediately before stopping the old owner so a
    # deploy can never turn an active session into collateral damage.
    $artifactRoot = Join-Path (Split-Path -Parent $CandidateExe) 'resources\app.asar.unpacked\dist-electron\desktop-app'
    foreach ($artifact in @('electron/runtime-supervisor.js', 'electron/runtime-generation-supervisor.js', 'api/src/services/core/sqlite-storage-worker.cjs', 'api/src/services/core/sqlite-task-list-index.cjs', 'electron/persistent-desktop-publisher.html', 'electron/persistent-desktop-publisher-preload.js', 'electron/persistent-desktop-publisher-renderer.js')) {
      $record = @($CandidateBuild.files | Where-Object { $_.path -ceq $artifact })
      $artifactPath = Join-Path $artifactRoot $artifact
      if ($record.Count -ne 1 -or -not (Test-Path -LiteralPath $artifactPath -PathType Leaf) -or
          (Get-FileHash -LiteralPath $artifactPath -Algorithm SHA256).Hash -ine $record[0].sha256) {
        throw "Windows controller candidate artifact failed exact verification: $artifact"
      }
    }
    $taskName = 'Aglit AI Prod Startup'
    $recoveryTaskName = 'Aglit AI Prod Interactive Recovery'
    $recoveryTask = Get-ScheduledTask -TaskName $recoveryTaskName -ErrorAction SilentlyContinue
    $recoveryTaskXml = if ($recoveryTask) { Export-ScheduledTask -TaskName $recoveryTaskName -ErrorAction Stop } else { $null }
    $recoveryEnabled = $recoveryTask -and $recoveryTask.Settings.Enabled -eq $true
    $runnerPath = Join-Path $startupDir 'Start Aglit AI Prod.ps1'
    $runnerBytes = [IO.File]::ReadAllBytes($runnerPath)
    $runnerText = [IO.File]::ReadAllText($runnerPath)
    $runnerHash = (Get-FileHash -LiteralPath $runnerPath -Algorithm SHA256).Hash
    $taskXml = Export-ScheduledTask -TaskName $taskName -ErrorAction Stop
    $task = Get-ScheduledTask -TaskName $taskName -ErrorAction Stop
    $taskActions = $task.Actions | ConvertTo-Json -Depth 10 -Compress
    $taskPrincipal = $task.Principal | ConvertTo-Json -Depth 10 -Compress
    if ($task.Settings.Enabled -ne $true -or $task.Principal.LogonType -ne 'Interactive' -or
        @($task.Actions).Count -ne 1 -or ([string]$task.Actions[0].Arguments).IndexOf($runnerPath, [StringComparison]::OrdinalIgnoreCase) -lt 0) {
      throw 'Windows controller refresh requires its unchanged standard interactive startup task.'
    }
    $oldExe = [string]$Expected.supervisor.process.appPath
    $oldWd = Split-Path -Parent $oldExe
    $exeAssignment = '$exe = "' + $oldExe + '"'
    $wdAssignment = '$wd = "' + $oldWd + '"'
    if (-not $runnerText.Contains($exeAssignment) -or -not $runnerText.Contains($wdAssignment)) {
      throw 'Windows controller startup does not name the exact loaded owner; no cold refresh attempted.'
    }
    $replacement = $runnerText.Replace($exeAssignment, ('$exe = "' + $CandidateExe + '"'))
    $replacement = $replacement.Replace($wdAssignment, ('$wd = "' + (Split-Path -Parent $CandidateExe) + '"'))
    $fresh = Get-ManagedWindowsSupervisorStatus -Headers $Headers
    try {
      Assert-ManagedWindowsColdRefreshIdle -Status $fresh -Expected $Expected -Headers $Headers
    } catch {
      # Recover once only for a transport timeout, never for a busy/unknown drain
      # response, auth rejection, changed ownership, or any other safety failure.
      if ($RecoveryAttempted -or $_.Exception -isnot [System.Net.WebException] -or
          $_.Exception.Status -ne [System.Net.WebExceptionStatus]::Timeout) { throw }
      $recovered = Restore-ManagedWindowsIdleProbeRuntime -Expected $fresh -Headers $Headers
      return (Refresh-ManagedWindowsIdleController -CandidateExe $CandidateExe -CandidateBuild $CandidateBuild -Expected $recovered -Headers $Headers -RecoveryAttempted)
    }
    $recoveryTaskNow = Get-ScheduledTask -TaskName $recoveryTaskName -ErrorAction SilentlyContinue
    if ([bool]$recoveryTaskNow -ne [bool]$recoveryTask) { throw 'Windows recovery watchdog ownership changed during refresh preflight.' }
    if ((Get-FileHash -LiteralPath $runnerPath -Algorithm SHA256).Hash -cne $runnerHash -or
        (Export-ScheduledTask -TaskName $taskName -ErrorAction Stop) -cne $taskXml -or
        ($recoveryTask -and (Export-ScheduledTask -TaskName $recoveryTaskName -ErrorAction Stop) -cne $recoveryTaskXml)) {
      throw 'Windows controller refresh startup changed during preflight.'
    }
    $mutated = $false
    $controllerStopped = $false
    try {
      Disable-ScheduledTask -TaskName $taskName -ErrorAction Stop | Out-Null
      $mutated = $true
      if ($recoveryEnabled) { Disable-ScheduledTask -TaskName $recoveryTaskName -ErrorAction Stop | Out-Null }
      # Recheck every live generation immediately before stopping the idle owner.
      $fresh = Get-ManagedWindowsSupervisorStatus -Headers $Headers
      Assert-ManagedWindowsColdRefreshIdle -Status $fresh -Expected $Expected -Headers $Headers
      $disabledTask = Get-ScheduledTask -TaskName $taskName -ErrorAction Stop
      $recoveryTaskNow = Get-ScheduledTask -TaskName $recoveryTaskName -ErrorAction SilentlyContinue
      if ([bool]$recoveryTaskNow -ne [bool]$recoveryTask) { throw 'Windows recovery watchdog ownership changed immediately before refresh.' }
      if ((Get-FileHash -LiteralPath $runnerPath -Algorithm SHA256).Hash -cne $runnerHash -or
          ($disabledTask.Actions | ConvertTo-Json -Depth 10 -Compress) -cne $taskActions -or
          ($disabledTask.Principal | ConvertTo-Json -Depth 10 -Compress) -cne $taskPrincipal) {
        throw 'Windows startup owner changed immediately before cold refresh.'
      }
      if ($recoveryTask) { Stop-ScheduledTask -TaskName $recoveryTaskName -ErrorAction Stop }
      Stop-ScheduledTask -TaskName $taskName -ErrorAction Stop
      $controllerStopped = $true
      # Do not use /T or the legacy installation-wide process killer: generation
      # providers, streams and shared tunnel processes are never selected here.
      Stop-Process -Id $Expected.supervisor.process.pid -Force -ErrorAction SilentlyContinue
      if ($Expected.supervisor.persistentPublisher.pid) {
        Stop-Process -Id $Expected.supervisor.persistentPublisher.pid -Force -ErrorAction SilentlyContinue
      }
      [IO.File]::WriteAllText($runnerPath, $replacement, (New-Object Text.UTF8Encoding($false)))
      Enable-ScheduledTask -TaskName $taskName -ErrorAction Stop | Out-Null
      Start-ScheduledTask -TaskName $taskName -ErrorAction Stop
      $ready = Wait-ManagedWindowsControllerIdentity -Fingerprint $candidateFingerprint -ActiveGenerationId $Expected.supervisor.activeGenerationId -ControllerExe $CandidateExe -Headers $Headers -PublisherFingerprint ([string]$CandidateBuild.publisherFingerprint) -PublisherAbsent ($null -eq $Expected.supervisor.persistentPublisher)
      if ($recoveryEnabled) { Enable-ScheduledTask -TaskName $recoveryTaskName -ErrorAction Stop | Out-Null }
      return $ready
    } catch {
      $refreshError = $_
      if ($mutated) {
        if ($controllerStopped) {
          # A new owner may already admit work. A failed verification is not
          # permission to stop its providers or viewers during rollback.
          $rollbackConfig = Get-Content -LiteralPath $sdkConfigPath -Raw | ConvertFrom-Json
          $rollbackHeaders = @{ 'x-aglit-sdk-authorization' = [string]$rollbackConfig.token }
          $rollbackStatus = $null
          try {
            $rollbackStatus = Get-ManagedWindowsSupervisorStatus -Headers $rollbackHeaders
          } catch {
            if ($_.Exception.Response -and [int]$_.Exception.Response.StatusCode -in @(401, 403)) { throw }
          }
          if ($null -ne $rollbackStatus) {
            if ($rollbackStatus.supervisor.process.buildInfo.supervisorFingerprint -cne $candidateFingerprint -or
                [string]$rollbackStatus.supervisor.process.appPath -ine $CandidateExe) {
              throw 'Cannot prove candidate ownership for Windows cold refresh rollback; current work preserved.'
            }
            Assert-ManagedWindowsColdRefreshIdle -Status $rollbackStatus -Expected $rollbackStatus -Headers $rollbackHeaders
            if ($rollbackStatus.supervisor.persistentPublisher.pid) {
              Stop-Process -Id $rollbackStatus.supervisor.persistentPublisher.pid -Force -ErrorAction SilentlyContinue
            }
          }
          # A refused rollback must leave the candidate startup owner enabled.
          Disable-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue | Out-Null
          Stop-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
          # If the just-started candidate never exposes its status endpoint, the
          # failed transaction still owns its exact controller executable. Stop
          # only that controller identity before restoring the prior startup
          # bytes; otherwise a dead candidate can leave the task permanently
          # Running and prevent the known-good owner from restarting.
          foreach ($candidateOwner in @(Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -ieq $CandidateExe })) {
            Stop-Process -Id $candidateOwner.ProcessId -Force -ErrorAction SilentlyContinue
          }
        }
        [IO.File]::WriteAllBytes($runnerPath, $runnerBytes)
        Enable-ScheduledTask -TaskName $taskName -ErrorAction Stop | Out-Null
        if ($controllerStopped) {
          Start-ScheduledTask -TaskName $taskName -ErrorAction Stop
          Wait-ManagedWindowsControllerIdentity -Fingerprint $expectedFingerprint -ActiveGenerationId $Expected.supervisor.activeGenerationId -ControllerExe $oldExe -Headers $Headers -PublisherFingerprint ([string]$Expected.supervisor.persistentPublisher.fingerprint) -PublisherAbsent ($null -eq $Expected.supervisor.persistentPublisher) | Out-Null
        }
        if ($recoveryEnabled) { Enable-ScheduledTask -TaskName $recoveryTaskName -ErrorAction Stop | Out-Null }
      }
      throw $refreshError
    }
  }

  $appRoot = Split-Path -Parent $exePath
  $appResourcesDir = Split-Path -Parent $destPath
  $appRuntimeRoot = Split-Path -Parent $destUnpackedDistElectron
  $runtimeUserDataRoot = Join-Path $runtimeProfileRoot 'AppData\Roaming\Aglit AI'
  if (-not (Test-Path -LiteralPath $runtimeUserDataRoot)) {
    New-Item -ItemType Directory -Path $runtimeUserDataRoot -Force | Out-Null
  }
  $supervisorStatus = $null
  $sdkHeaders = $null
  $sdkConfigPath = Join-Path $runtimeUserDataRoot 'ipc\sdk-ipc.json'
  if (Test-Path -LiteralPath $sdkConfigPath) {
    $sdkConfig = Get-Content -LiteralPath $sdkConfigPath -Raw | ConvertFrom-Json
    if (-not [string]::IsNullOrWhiteSpace([string]$sdkConfig.token)) {
      $sdkHeaders = @{ 'x-aglit-sdk-authorization' = [string]$sdkConfig.token }
      try {
        $supervisorStatus = Get-ManagedWindowsSupervisorStatus -Headers $sdkHeaders
      } catch {
        if ($_.Exception.Response -and [int]$_.Exception.Response.StatusCode -in @(401, 403)) { throw }
        if (-not $allowDisruptiveCutover) { throw 'The stable Windows supervisor is unavailable; serving processes were preserved. Bootstrap requires the explicit maintenance flag.' }
      }
    }
  }
  $useGenerationPromotion = $supervisorStatus.success -eq $true -and
    $supervisorStatus.supervisor.capabilities.activeWorkCutoverContinuityVersion -ge 2
  if ($freshInstall -and ($useGenerationPromotion -or $supervisorStatus -or @(Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Where-Object { $_.LocalPort -in @(49117,49118) }).Count -gt 0)) {
    throw 'Fresh installation found an existing runtime or listener; refusing a cold cutover.'
  }
  if ($fullAppBundle -and ((-not $useGenerationPromotion -and -not $freshInstall) -or $unpackedRuntimeOnly)) {
    throw 'Full-app upgrade requires the managed generation supervisor and cannot use runtime-only mode.'
  }
  if (-not $useGenerationPromotion -and -not $allowDisruptiveCutover -and -not $freshInstall) {
    throw 'Windows requires its one-time supervisor bootstrap with native archive staging before noninterrupting updates. Serving processes were preserved.'
  }
  $cleanupObservedBefore = Get-Date
  $cleanupRollbackAppPaths = @([string]$supervisorStatus.supervisor.process.appPath)
  $generationBaselineRoot = $appRoot
  if ($useGenerationPromotion) {
    $activeGeneration = $supervisorStatus.supervisor.generations.($supervisorStatus.supervisor.activeGenerationId)
    if (-not $activeGeneration -or -not (Test-Path -LiteralPath $activeGeneration.appPath -PathType Leaf)) {
      throw 'Active Windows generation executable is unavailable; serving runtime preserved.'
    }
    $generationBaselineRoot = Split-Path -Parent $activeGeneration.appPath
    $cleanupRollbackAppPaths += [string]$activeGeneration.appPath
  }
  # Retired Electron renderers can outlive their parent and saturate the guest.
  # Reap only proven orphans before expensive staging; preserve every live owner.
  if ($useGenerationPromotion) {
    try {
      $orphanCleanup = & ([scriptblock]::Create([string]$payload.deploymentCleanupScript)) -AppRoot $appRoot -SdkConfigPath $sdkConfigPath -RollbackAppPaths $cleanupRollbackAppPaths -ObservedBefore $cleanupObservedBefore -ResourcesInstallLock $resourcesInstallLock -NativeInspectionScript ([string]$payload.deploymentNativeInspectionScript) -OrphanRenderersOnly
      Write-Output ("Managed Windows orphan renderer cleanup: " + $orphanCleanup)
    } catch { Write-Warning ("Orphan renderer ownership could not be verified; preserving processes: " + $_.Exception.Message) }
  }
  $systemSettingsPath = Join-Path $runtimeUserDataRoot 'system-settings.json'
  $guestStepStartedAt = Get-Date
  if (-not [string]::IsNullOrWhiteSpace($managedDevicePrivateKeyBase64)) {
    $privateKeyPath = Join-Path $runtimeUserDataRoot 'app-rsa-key.pem'
    $privateKeyBytes = [System.Convert]::FromBase64String($managedDevicePrivateKeyBase64)
    [System.IO.File]::WriteAllBytes($privateKeyPath, $privateKeyBytes)
  }
  if (-not [string]::IsNullOrWhiteSpace($managedDeviceAccountsBase64) -and -not [string]::IsNullOrWhiteSpace($managedDeviceId)) {
    $managedAccountsDir = Join-Path $runtimeUserDataRoot (Join-Path 'managed-accounts' $managedDeviceId)
    if (-not (Test-Path -LiteralPath $managedAccountsDir)) {
      New-Item -ItemType Directory -Path $managedAccountsDir -Force | Out-Null
    }
    $managedAccountsPath = Join-Path $managedAccountsDir 'accounts.json'
    $managedAccountsBytes = [System.Convert]::FromBase64String($managedDeviceAccountsBase64)
    $wroteAccounts = $false
    foreach ($attempt in 1..5) {
      try {
        $temporaryAccountsPath = "$managedAccountsPath.$PID.tmp"
        [System.IO.File]::WriteAllBytes($temporaryAccountsPath, $managedAccountsBytes)
        # Use the .NET copy API so a locked live file is handled entirely by this
        # retry loop. Copy-Item records its caught access error on the remoting
        # job's error stream, which makes the host's Receive-Job -ErrorAction Stop
        # abort an otherwise recoverable noninterrupting rollout.
        [System.IO.File]::Copy($temporaryAccountsPath, $managedAccountsPath, $true)
        Remove-Item -LiteralPath $temporaryAccountsPath -Force -ErrorAction SilentlyContinue
        $wroteAccounts = $true
        break
      } catch {
        Start-Sleep -Milliseconds (150 * $attempt)
      }
    }
    if (-not $wroteAccounts) {
      Write-Warning "Keeping live managed accounts.json because it is locked by the serving app: $managedAccountsPath"
    }
  }
  if (-not [string]::IsNullOrWhiteSpace($managedDeviceId) -or -not [string]::IsNullOrWhiteSpace($managedDeviceName)) {
    $existingSystemSettings = $null
    if (Test-Path -LiteralPath $systemSettingsPath) {
      try {
        $existingRaw = Get-Content -LiteralPath $systemSettingsPath -Raw -ErrorAction Stop
        if (-not [string]::IsNullOrWhiteSpace($existingRaw)) {
          $existingSystemSettings = $existingRaw | ConvertFrom-Json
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
    $settingsObject | Add-Member -NotePropertyName toolApprovalMode -NotePropertyValue 'intelligent' -Force
    if (-not [string]::IsNullOrWhiteSpace($managedDeviceId)) {
      $settingsObject | Add-Member -NotePropertyName remoteAccessDeviceId -NotePropertyValue $managedDeviceId -Force
    }
    if (-not [string]::IsNullOrWhiteSpace($managedDeviceName)) {
      $settingsObject | Add-Member -NotePropertyName remoteAccessDeviceName -NotePropertyValue $managedDeviceName -Force
    }
    $settingsObject | Add-Member -NotePropertyName updatedAt -NotePropertyValue ([DateTime]::UtcNow.ToString('o')) -Force
    $systemSettingsJson = $existingSystemSettings | ConvertTo-Json -Depth 50
    [System.IO.File]::WriteAllText(
      $systemSettingsPath,
      $systemSettingsJson,
      (New-Object System.Text.UTF8Encoding($false))
    )
  }
  Add-GuestTiming -Name 'write-managed-identity-settings' -StartedAt $guestStepStartedAt

  # Existing generation-based installs return before the startup template is rewritten.
  # Migrate this known managed runner before any controller refresh snapshots its hash.
  $existingRunnerPath = Join-Path $startupDir 'Start Aglit AI Prod.ps1'
  if (Test-Path -LiteralPath $existingRunnerPath -PathType Leaf) {
    $existingRunnerText = [IO.File]::ReadAllText($existingRunnerPath)
    if ($existingRunnerText.Contains('function Set-AglitManagedProcessPolicy {')) {
      $normalRunnerText = $existingRunnerText.Replace(
        '$Process.PriorityClass = [System.Diagnostics.ProcessPriorityClass]::AboveNormal',
        '$Process.PriorityClass = [System.Diagnostics.ProcessPriorityClass]::Normal'
      ).Replace(':AboveNormal")', ':Normal")')
      if ($normalRunnerText -cne $existingRunnerText) {
        [IO.File]::WriteAllText($existingRunnerPath, $normalRunnerText, (New-Object Text.UTF8Encoding($false)))
      }
    }
  }

  function Install-ManagedCodexProxy {
  $guestStepStartedAt = Get-Date
  if (
    -not [string]::IsNullOrWhiteSpace($managedDevicePrivateKeyBase64) -and
    -not [string]::IsNullOrWhiteSpace($codexProxyWrapperPs1Base64) -and
    -not [string]::IsNullOrWhiteSpace($codexSignedProxyJsBase64)
  ) {
    $codexConfigRoot = Join-Path $runtimeProfileRoot '.aglit-ai'
    $codexBinRoot = Join-Path $codexConfigRoot 'bin'
    $codexHome = Join-Path $runtimeProfileRoot '.codex'
    New-Item -ItemType Directory -Path $codexBinRoot, $codexHome -Force | Out-Null

    $codexWrapperPath = Join-Path $codexBinRoot 'codex-proxy-wrapper.ps1'
    $codexProxyPath = Join-Path $codexBinRoot 'aglit-codex-signed-proxy.js'
    $codexShimPath = Join-Path $codexBinRoot 'codex.cmd'
    $codexRealShimPath = Join-Path $codexBinRoot 'codex-real.cmd'
    $codexSecretsPath = Join-Path $codexConfigRoot 'codex-proxy-secrets.env'
    $codexPointerPath = Join-Path $codexConfigRoot 'codex-proxy.env'
    $codexConfigPath = Join-Path $codexHome 'config.toml'

    [System.IO.File]::WriteAllBytes($codexWrapperPath, [System.Convert]::FromBase64String($codexProxyWrapperPs1Base64))
    [System.IO.File]::WriteAllBytes($codexProxyPath, [System.Convert]::FromBase64String($codexSignedProxyJsBase64))

    # These are the same native package layouts required by packaging. Never
    # recurse through node_modules: junctions and large trees can stall installs.
    $codexPlatform = if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { 'arm64' } else { 'x64' }
    $codexTriple = if ($codexPlatform -eq 'arm64') { 'aarch64-pc-windows-msvc' } else { 'x86_64-pc-windows-msvc' }
    $nativeCodex = $null
    foreach ($nativeSubdirectory in @('codex', 'bin')) {
      $nativePath = Join-Path $appRuntimeRoot ("node_modules\@openai\codex-win32-{0}\vendor\{1}\{2}\codex.exe" -f $codexPlatform, $codexTriple, $nativeSubdirectory)
      if (Test-Path -LiteralPath $nativePath -PathType Leaf) {
        $nativeCodex = Get-Item -LiteralPath $nativePath
        break
      }
    }
    $codexJs = Join-Path $appRuntimeRoot 'node_modules\@openai\codex\bin\codex.js'
    if ($null -ne $nativeCodex -and -not [string]::IsNullOrWhiteSpace([string]$nativeCodex.FullName)) {
      $realShim = @"
@echo off
"$($nativeCodex.FullName)" %*
"@
      Set-Content -LiteralPath $codexRealShimPath -Value $realShim -Encoding ASCII
    } elseif (Test-Path -LiteralPath $codexJs) {
      $realShim = @"
@echo off
node "$codexJs" %*
"@
      Set-Content -LiteralPath $codexRealShimPath -Value $realShim -Encoding ASCII
    }

    $shim = @"
@echo off
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$codexWrapperPath" %*
"@
    Set-Content -LiteralPath $codexShimPath -Value $shim -Encoding ASCII

    $workspaceId = ''
    if (-not [string]::IsNullOrWhiteSpace($managedWorkspaceIds)) {
      $workspaceId = @($managedWorkspaceIds -split ',' | Where-Object { -not [string]::IsNullOrWhiteSpace($_) } | Select-Object -First 1)[0]
    }
    $codexSecrets = @(
      '# Durable local Codex proxy secrets imported by managed Windows install.',
      "AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY=$managedDevicePrivateKeyBase64",
      'MODEL_WORKER_BASE_URL=https://console.aglit.ai',
      'AGLIT_CODEX_SIGNED_PROXY_AUTH_MODE=managed-device',
      "AGLIT_MANAGED_DEVICE_ID=$managedDeviceId",
      "AGLIT_REMOTE_ACCESS_DEVICE_ID=$managedDeviceId",
      "AGLIT_CODEX_SIGNED_PROXY_DEVICE_ID=$managedDeviceId",
      "AGLIT_CODEX_SIGNED_PROXY_DEVICE_HOST=$env:COMPUTERNAME",
      'AGLIT_CODEX_SIGNED_PROXY_USER_EMAIL=managed-codex@aglit.ai',
      'AGLIT_CODEX_SIGNED_PROXY_COMPANY_ID=aglit.ai',
      'AGLIT_CODEX_SIGNED_PROXY_COMPANY_TIER=business',
      "AGLIT_CODEX_SIGNED_PROXY_WORKSPACE_ID=$workspaceId"
    )
    Set-Content -LiteralPath $codexSecretsPath -Value $codexSecrets -Encoding ASCII
    Set-Content -LiteralPath $codexPointerPath -Value @(
      '# Durable local pointer used by the Aglit Codex signed proxy helper.',
      "AGLIT_CODEX_SIGNED_PROXY_ENV_FILE=$codexSecretsPath"
    ) -Encoding ASCII
    $codexConfig = @"
model_provider = "aglit"

[model_providers.aglit]
name = "Aglit"
base_url = "http://127.0.0.1:49281/backend-api/codex"
wire_api = "responses"
env_key = "AGLIT_PROXY_DUMMY_TOKEN"
requires_openai_auth = false
"@
    Set-Content -LiteralPath $codexConfigPath -Value $codexConfig -Encoding ASCII

    function Test-CurrentManagedSigner {
      $health = Invoke-RestMethod -Uri 'http://127.0.0.1:49281/health' -TimeoutSec 5
      $expectedHash = (Get-FileHash -LiteralPath $codexProxyPath -Algorithm SHA256).Hash.ToLowerInvariant()
      if ($health.authenticatedPreflightVersion -ne 1 -or $health.authMode -ne 'managed-device' -or
          $health.deviceId -ne $managedDeviceId -or $health.loadedSourceSha256 -ne $expectedHash) { return $false }
      $probe = Invoke-WebRequest -UseBasicParsing -Method POST -Uri 'http://127.0.0.1:49281/backend-api/codex/preflight' -ContentType 'application/json' -Body '{}' -TimeoutSec 15
      return $probe.StatusCode -eq 204 -and $probe.Headers['x-aglit-model-gateway-preflight'] -eq 'ready'
    }
    # Existing signers keep their authentication mode for in-flight requests.
    # Preserve a current signer; replace stale code/identity only after exact
    # process ownership and drained requests are verified below.
    $signerListener = Get-NetTCPConnection -LocalPort 49281 -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $signerListener) {
      # An API/UI-ready desktop cannot continue tasks without its model signer.
      # Recover only the existing runtime-user service; never replace a listener
      # or launch an untracked second signer during a managed rollout.
      $signerTask = Get-ScheduledTask -TaskName 'AglitCandidateModelProxy' -ErrorAction SilentlyContinue
      $signerOwnerName = ([string]$signerTask.Principal.UserId -split '\\')[-1]
      if ($freshInstall -and -not $signerTask) {
        # First installation creates its tracked Limited interactive signer only
        # after the complete released runtime has passed native admission.
        $signerNode = Join-Path $appRuntimeRoot 'dist-electron\runtime\node.exe'
        if (-not $resourcesPublished -or -not (Test-Path -LiteralPath $signerNode -PathType Leaf)) {
          throw 'Fresh signer requires the admitted and published complete runtime.'
        }
        $action = New-ScheduledTaskAction -Execute $signerNode -Argument ('"' + $codexProxyPath + '"') -WorkingDirectory $codexBinRoot
        $principal = New-ScheduledTaskPrincipal -UserId ($env:COMPUTERNAME + '\' + $runtimeUserName) -LogonType Interactive -RunLevel Limited
        $trigger = New-ScheduledTaskTrigger -AtLogOn -User ($env:COMPUTERNAME + '\' + $runtimeUserName)
        $settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
        $signerTask = Register-ScheduledTask -TaskName 'AglitCandidateModelProxy' -Action $action -Principal $principal -Trigger $trigger -Settings $settings
        $signerOwnerName = ([string]$signerTask.Principal.UserId -split '\\')[-1]
      }
      if (-not $signerTask -or $signerOwnerName -ine $runtimeUserName -or $signerTask.Principal.RunLevel -ne 'Limited') {
        throw 'Managed model signer is offline and has no valid Limited runtime-user recovery task.'
      }
      Start-ScheduledTask -TaskName $signerTask.TaskName
      $signerDeadline = (Get-Date).AddSeconds(30)
      do {
        Start-Sleep -Milliseconds 500
        $signerListener = Get-NetTCPConnection -LocalPort 49281 -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
      } while (-not $signerListener -and (Get-Date) -lt $signerDeadline)
      if (-not $signerListener) { throw 'Managed model signer recovery did not open its listener.' }
      if (-not (Test-CurrentManagedSigner)) {
        throw 'Recovered model signer failed authenticated gateway readiness.'
      }
    }
    if ($signerListener) {
      $signerReady = $false
      try {
        $signerReady = Test-CurrentManagedSigner
      } catch {}
      if (-not $signerReady) {
        $signerProcess = Get-CimInstance Win32_Process -Filter ("ProcessId=" + $signerListener.OwningProcess)
        $signerOwner = if ($signerProcess) { Invoke-CimMethod -InputObject $signerProcess -MethodName GetOwner } else { $null }
        $signerScript = [regex]::Match([string]$signerProcess.CommandLine, '(?:^|[\s"])([A-Za-z]:\\[^"\r\n]*?aglit-codex-signed-proxy\.js)(?=[\s"]|$)').Groups[1].Value
        $ownedSigner = $signerProcess.Name -eq 'node.exe' -and $signerOwner.User -eq $runtimeUserName -and
          -not [string]::IsNullOrWhiteSpace($signerScript) -and
          $signerScript.StartsWith($runtimeProfileRoot.TrimEnd('\') + '\', [StringComparison]::OrdinalIgnoreCase) -and
          (Test-Path -LiteralPath $signerScript -PathType Leaf)
        if (-not $ownedSigner) {
          throw 'Port 49281 is not owned by this runtime user signed proxy; refusing to stop an unrelated process.'
        }
        $signerHealth = Invoke-RestMethod -Uri 'http://127.0.0.1:49281/health' -TimeoutSec 5
        if ($signerHealth.ok -ne $true -or $signerHealth.upstreamActiveStreams -ne 0 -or $signerHealth.upstreamQueuedRequests -ne 0) {
          throw 'The signed proxy still has active or queued work; preserve it until requests drain.'
        }
        $signerTask = Get-ScheduledTask -TaskName 'AglitCandidateModelProxy' -ErrorAction SilentlyContinue
        if (-not $signerTask) {
          # Legacy wrappers started an untracked child without a scheduled task.
          # Adopt only the verified idle runtime-user signer, using its existing
          # Node executable and the canonical installed script. Never start a
          # second listener or borrow the provisioning user's credentials.
          if (-not (Test-Path -LiteralPath $signerProcess.ExecutablePath -PathType Leaf)) {
            throw 'Verified signer executable is unavailable for service adoption.'
          }
          $action = New-ScheduledTaskAction -Execute $signerProcess.ExecutablePath -Argument ('"' + $codexProxyPath + '"') -WorkingDirectory $codexBinRoot
          $principal = New-ScheduledTaskPrincipal -UserId ($env:COMPUTERNAME + '\' + $runtimeUserName) -LogonType Interactive -RunLevel Limited
          $settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero)
          $signerTask = Register-ScheduledTask -TaskName 'AglitCandidateModelProxy' -Action $action -Principal $principal -Settings $settings
        }
        $signerOwnerName = ([string]$signerTask.Principal.UserId -split '\\')[-1]
        if (-not $signerTask -or $signerOwnerName -ine $runtimeUserName) {
          throw 'Cannot hand off stale signer without its existing runtime-user service.'
        }
        Stop-ScheduledTask -TaskName $signerTask.TaskName -ErrorAction Stop
        # The task may have already stopped its child; only target the verified PID.
        $remainingSigner = Get-CimInstance Win32_Process -Filter ("ProcessId=" + $signerListener.OwningProcess)
        if ($remainingSigner) {
          if ($remainingSigner.CreationDate -ne $signerProcess.CreationDate -or
              $remainingSigner.ExecutablePath -ne $signerProcess.ExecutablePath) {
            throw 'Signer PID ownership changed during handoff; refusing termination.'
          }
          $termination = Invoke-CimMethod -InputObject $remainingSigner -MethodName Terminate
          if ($termination.ReturnValue -ne 0) { throw 'Verified stale signer termination failed.' }
        }
        Start-ScheduledTask -TaskName $signerTask.TaskName
        $signerDeadline = (Get-Date).AddSeconds(30)
        do {
          Start-Sleep -Milliseconds 500
          try { $signerReady = Test-CurrentManagedSigner } catch { $signerReady = $false }
        } while (-not $signerReady -and (Get-Date) -lt $signerDeadline)
        if (-not $signerReady) { throw 'Replacement signer failed loaded-version or authenticated gateway readiness.' }
      }
    }

    $currentUserPath = [Environment]::GetEnvironmentVariable('PATH', 'User')
    $pathParts = @()
    if (-not [string]::IsNullOrWhiteSpace($currentUserPath)) {
      $pathParts = @($currentUserPath -split ';' | Where-Object { -not [string]::IsNullOrWhiteSpace($_) })
    }
    if (-not ($pathParts | Where-Object { $_ -ieq $codexBinRoot })) {
      [Environment]::SetEnvironmentVariable('PATH', ((@($codexBinRoot) + $pathParts) -join ';'), 'User')
    }
    [Environment]::SetEnvironmentVariable('AGLIT_CODEX_SIGNED_PROXY_BIN', $codexProxyPath, 'User')
    [Environment]::SetEnvironmentVariable('AGLIT_PROXY_DUMMY_TOKEN', 'local-signed-proxy', 'User')
    if (Test-Path -LiteralPath $codexRealShimPath) {
      [Environment]::SetEnvironmentVariable('AGLIT_REAL_CODEX', $codexRealShimPath, 'User')
    }
  }
  Add-GuestTiming -Name 'install-codex-proxy-wrapper' -StartedAt $guestStepStartedAt

  }
  if (-not $freshInstall) { Install-ManagedCodexProxy }

  $guestStepStartedAt = Get-Date
  & ([scriptblock]::Create([string]$payload.nativeControlBootstrapScript)) -RuntimeUserName $runtimeUserName -RuntimeProfileRoot $runtimeProfileRoot
  Add-GuestTiming -Name 'prepare-native-codex-controls' -StartedAt $guestStepStartedAt

  function Remove-DirectoryRobust {
    param(
      [string]$Path
    )

    if (-not (Test-Path -LiteralPath $Path)) {
      return
    }

	    for ($attempt = 1; $attempt -le 6; $attempt++) {
	      try {
	        & attrib.exe -R -S -H "$Path\*" /S /D 2>$null | Out-Null
	      } catch {}
      try {
        & cmd.exe /d /c "rmdir /s /q `"$Path`"" | Out-Null
      } catch {}
      if (-not (Test-Path -LiteralPath $Path)) {
        return
      }
      try {
        Remove-Item -LiteralPath $Path -Recurse -Force -ErrorAction Stop
      } catch {
        if ($attempt -ge 6) {
          $sampleChildren = @(
            Get-ChildItem -LiteralPath $Path -Force -ErrorAction SilentlyContinue |
              Select-Object -First 8 |
              ForEach-Object { $_.FullName }
          )
          throw "Unable to remove managed directory '$Path' after $attempt attempts: $($_.Exception.Message). Remaining children: $($sampleChildren -join '; ')"
        }
      }
      if (-not (Test-Path -LiteralPath $Path)) {
        return
      }
      [System.GC]::Collect()
      [System.GC]::WaitForPendingFinalizers()
      Start-Sleep -Milliseconds ([Math]::Min(1500, 250 * $attempt))
    }

    if (Test-Path -LiteralPath $Path) {
      $sampleChildren = @(
        Get-ChildItem -LiteralPath $Path -Force -ErrorAction SilentlyContinue |
          Select-Object -First 8 |
          ForEach-Object { $_.FullName }
      )
      throw "Unable to remove managed directory '$Path'. Remaining children: $($sampleChildren -join '; ')"
    }
  }

  function Start-ManagedDirectoryRetirement {
    param(
      [string[]]$Paths
    )

    $retirementCommands = New-Object System.Collections.Generic.List[string]
    foreach ($path in @($Paths)) {
      if ([string]::IsNullOrWhiteSpace($path) -or -not (Test-Path -LiteralPath $path)) {
        continue
      }
      $item = Get-Item -LiteralPath $path -Force -ErrorAction Stop
      if ($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint) {
        throw "Refusing asynchronous retirement of reparse-point managed directory at $path"
      }
      $escapedPath = $path.Replace('"', '""')
      if ($item.PSIsContainer) {
        $retirementCommands.Add("rmdir /s /q `"$escapedPath`"") | Out-Null
      } else {
        $retirementCommands.Add("del /f /q `"$escapedPath`"") | Out-Null
      }
    }
    if ($retirementCommands.Count -eq 0) { return }
    $retirement = Start-Process -FilePath 'cmd.exe' `
      -ArgumentList @('/d', '/c', ($retirementCommands -join ' & ')) `
      -WindowStyle Hidden `
      -PassThru
    try { $retirement.PriorityClass = [System.Diagnostics.ProcessPriorityClass]::BelowNormal } catch {}
    Write-Output "Scheduled serial asynchronous retirement for $($retirementCommands.Count) managed directories (pid=$($retirement.Id))"
    $retirement.Dispose()
  }

  function Move-ManagedDirectoryReplacingTarget {
    param(
      [string]$Source,
      [string]$Destination,
      [string]$Description = 'managed directory'
    )

    if ([string]::IsNullOrWhiteSpace($Source) -or -not (Test-Path -LiteralPath $Source)) {
      throw "Unable to replace $Description because the incoming source is missing: $Source"
    }

    $destinationParent = Split-Path -Parent $Destination
    if (-not (Test-Path -LiteralPath $destinationParent)) {
      New-Item -ItemType Directory -Path $destinationParent -Force | Out-Null
    }

    Remove-DirectoryRobust -Path $Destination
    if (Test-Path -LiteralPath $Destination) {
      throw "Unable to replace $Description because the destination still exists after removal: $Destination"
    }

    try {
      Move-Item -LiteralPath $Source -Destination $Destination -Force -ErrorAction Stop
    } catch {
      throw "Unable to replace $Description at '$Destination' from '$Source': $($_.Exception.Message)"
    }

    if (-not (Test-Path -LiteralPath $Destination)) {
      throw "Unable to replace $Description because the destination was not created: $Destination"
    }
  }

  function Preserve-ExistingDistElectronRuntime {
    $existingRuntime = Join-Path $destUnpackedDistElectron 'runtime'
    if (-not (Test-Path -LiteralPath $existingRuntime)) {
      return $null
    }

    $preserveRoot = Join-Path $runtimeProfileRoot ("AppData\Local\Aglit AI\ManagedStaging\preserved-runtime-{0}" -f [guid]::NewGuid().ToString('N'))
    $preserveParent = Split-Path -Parent $preserveRoot
    if (-not (Test-Path -LiteralPath $preserveParent)) {
      New-Item -ItemType Directory -Path $preserveParent -Force | Out-Null
    }
    Move-Item -LiteralPath $existingRuntime -Destination $preserveRoot -Force
    return $preserveRoot
  }

  function Preserve-ExistingElectronEntrypoint {
    $existingEntrypoint = Join-Path $destUnpackedDistElectron 'desktop-app\electron\main.js'
    if (-not (Test-Path -LiteralPath $existingEntrypoint -PathType Leaf)) {
      return $null
    }

    $preservePath = Join-Path $runtimeProfileRoot ("AppData\Local\Aglit AI\ManagedStaging\preserved-electron-main-{0}.js" -f [guid]::NewGuid().ToString('N'))
    $preserveParent = Split-Path -Parent $preservePath
    if (-not (Test-Path -LiteralPath $preserveParent)) {
      New-Item -ItemType Directory -Path $preserveParent -Force | Out-Null
    }
    Move-Item -LiteralPath $existingEntrypoint -Destination $preservePath -Force
    return $preservePath
  }

  function Restore-PreservedElectronEntrypoint {
    param(
      [string]$PreservedEntrypoint
    )

    if ([string]::IsNullOrWhiteSpace($PreservedEntrypoint) -or -not (Test-Path -LiteralPath $PreservedEntrypoint -PathType Leaf)) {
      return
    }

    $targetEntrypoint = Join-Path $destUnpackedDistElectron 'desktop-app\electron\main.js'
    if (-not (Test-Path -LiteralPath $targetEntrypoint -PathType Leaf)) {
      $targetParent = Split-Path -Parent $targetEntrypoint
      if (-not (Test-Path -LiteralPath $targetParent)) {
        New-Item -ItemType Directory -Path $targetParent -Force | Out-Null
      }
      Move-Item -LiteralPath $PreservedEntrypoint -Destination $targetEntrypoint -Force
      return
    }

    Remove-Item -LiteralPath $PreservedEntrypoint -Force -ErrorAction SilentlyContinue
  }

  function Preserve-ExistingWindowsInputHelper {
    param([string]$IncomingDistElectron)

    $relativeHelper = 'desktop-app\native\WindowsInputHelper.exe'
    if (Test-Path -LiteralPath (Join-Path $IncomingDistElectron $relativeHelper) -PathType Leaf) {
      return $null
    }

    $sources = @(
      (Join-Path $destUnpackedDistElectron $relativeHelper),
      (Join-Path $appRoot ('resources\app.asar.unpacked\dist-electron\' + $relativeHelper))
    )
    $source = $sources | Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } | Select-Object -First 1
    if (-not $source) {
      throw 'Managed Windows delta has no WindowsInputHelper.exe in its payload or installed baseline.'
    }

    $preservePath = Join-Path $runtimeProfileRoot ("AppData\Local\Aglit AI\ManagedStaging\preserved-windows-input-helper-{0}.exe" -f [guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Path (Split-Path -Parent $preservePath) -Force | Out-Null
    Copy-Item -LiteralPath $source -Destination $preservePath -Force
    return $preservePath
  }

  function Restore-PreservedWindowsInputHelper {
    param([string]$PreservedHelper)

    $target = Join-Path $destUnpackedDistElectron 'desktop-app\native\WindowsInputHelper.exe'
    if (-not [string]::IsNullOrWhiteSpace($PreservedHelper) -and (Test-Path -LiteralPath $PreservedHelper -PathType Leaf)) {
      if (-not (Test-Path -LiteralPath $target -PathType Leaf)) {
        New-Item -ItemType Directory -Path (Split-Path -Parent $target) -Force | Out-Null
        Move-Item -LiteralPath $PreservedHelper -Destination $target -Force
      } else {
        Remove-Item -LiteralPath $PreservedHelper -Force
      }
    }
    if (-not (Test-Path -LiteralPath $target -PathType Leaf)) {
      throw "Managed Windows generation is missing native input helper: $target"
    }
  }

  function Assert-ManagedWindowsInputHelperReadiness {
    param([string]$DistElectronRoot)

    $helper = Join-Path $DistElectronRoot 'desktop-app\native\WindowsInputHelper.exe'
    if (-not (Test-Path -LiteralPath $helper -PathType Leaf)) {
      throw "Managed Windows generation is missing native input helper: $helper"
    }
    $probeRoot = Join-Path $env:TEMP ("aglit-input-helper-probe-{0}" -f [guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Path $probeRoot -Force | Out-Null
    $inputPath = Join-Path $probeRoot 'stdin.txt'
    $outputPath = Join-Path $probeRoot 'stdout.txt'
    $errorPath = Join-Path $probeRoot 'stderr.txt'
    [System.IO.File]::WriteAllText($inputPath, '')
    $process = $null
    try {
      $process = Start-Process -FilePath $helper -PassThru -RedirectStandardInput $inputPath -RedirectStandardOutput $outputPath -RedirectStandardError $errorPath
      if (-not $process.WaitForExit(15000)) {
        $process.Kill()
        throw 'Managed Windows input helper did not exit after stdin closed.'
      }
      $ready = Get-Content -LiteralPath $outputPath -First 1 -ErrorAction SilentlyContinue | ConvertFrom-Json
      if ($ready.type -ne 'ready' -or $ready.coordinateSystem -ne 'physical') {
        throw 'Managed Windows input helper did not report physical-coordinate readiness.'
      }
    } finally {
      if ($process) { $process.Dispose() }
      Remove-Item -LiteralPath $probeRoot -Recurse -Force -ErrorAction SilentlyContinue
    }
  }

  function Restore-PreservedDistElectronRuntime {
    param(
      [string]$PreservedRuntime
    )

    if ([string]::IsNullOrWhiteSpace($PreservedRuntime) -or -not (Test-Path -LiteralPath $PreservedRuntime)) {
      return
    }

    $targetRuntime = Join-Path $destUnpackedDistElectron 'runtime'
    if (-not (Test-Path -LiteralPath $targetRuntime)) {
      $targetRuntimeParent = Split-Path -Parent $targetRuntime
      if (-not (Test-Path -LiteralPath $targetRuntimeParent)) {
        New-Item -ItemType Directory -Path $targetRuntimeParent -Force | Out-Null
      }
      Move-Item -LiteralPath $PreservedRuntime -Destination $targetRuntime -Force
      return
    }

    function Move-MissingDirectoryChildren {
      param(
        [string]$Source,
        [string]$Destination
      )

      if (-not (Test-Path -LiteralPath $Source)) {
        return
      }
      if (-not (Test-Path -LiteralPath $Destination)) {
        Move-Item -LiteralPath $Source -Destination $Destination -Force
        return
      }
      foreach ($entry in Get-ChildItem -LiteralPath $Source -Force -ErrorAction SilentlyContinue) {
        $targetEntry = Join-Path $Destination $entry.Name
        if (-not (Test-Path -LiteralPath $targetEntry)) {
          Move-Item -LiteralPath $entry.FullName -Destination $targetEntry -Force
        } elseif ($entry.PSIsContainer -and (Get-Item -LiteralPath $targetEntry -Force).PSIsContainer) {
          Move-MissingDirectoryChildren -Source $entry.FullName -Destination $targetEntry
        }
      }
    }

    foreach ($childName in @('node_modules', 'node.exe')) {
      $preservedChild = Join-Path $PreservedRuntime $childName
      $targetChild = Join-Path $targetRuntime $childName
      if (-not (Test-Path -LiteralPath $preservedChild)) {
        continue
      }
      if ($childName -eq 'node_modules') {
        Move-MissingDirectoryChildren -Source $preservedChild -Destination $targetChild
      } elseif (-not (Test-Path -LiteralPath $targetChild)) {
        Move-Item -LiteralPath $preservedChild -Destination $targetChild -Force
      }
    }

    Remove-Item -LiteralPath $PreservedRuntime -Recurse -Force -ErrorAction SilentlyContinue
  }

  function Preserve-ExistingUnpackedRootNodeModules {
    $existingUnpackedRoot = Split-Path -Parent $destUnpackedDistElectron
    $existingNodeModules = Join-Path $existingUnpackedRoot 'node_modules'
    if (-not (Test-Path -LiteralPath $existingNodeModules)) {
      return $null
    }

    $preserveRoot = Join-Path $runtimeProfileRoot ("AppData\Local\Aglit AI\ManagedStaging\preserved-root-node-modules-{0}" -f [guid]::NewGuid().ToString('N'))
    $preserveParent = Split-Path -Parent $preserveRoot
    if (-not (Test-Path -LiteralPath $preserveParent)) {
      New-Item -ItemType Directory -Path $preserveParent -Force | Out-Null
    }
    Move-Item -LiteralPath $existingNodeModules -Destination $preserveRoot -Force
    return $preserveRoot
  }

  function Restore-PreservedUnpackedRootNodeModules {
    param(
      [string]$PreservedNodeModules
    )

    if ([string]::IsNullOrWhiteSpace($PreservedNodeModules) -or -not (Test-Path -LiteralPath $PreservedNodeModules)) {
      return
    }

    $existingUnpackedRoot = Split-Path -Parent $destUnpackedDistElectron
    $targetNodeModules = Join-Path $existingUnpackedRoot 'node_modules'
    if (-not (Test-Path -LiteralPath $targetNodeModules)) {
      $targetParent = Split-Path -Parent $targetNodeModules
      if (-not (Test-Path -LiteralPath $targetParent)) {
        New-Item -ItemType Directory -Path $targetParent -Force | Out-Null
      }
      Move-Item -LiteralPath $PreservedNodeModules -Destination $targetNodeModules -Force
      return
    }

    foreach ($entry in Get-ChildItem -LiteralPath $PreservedNodeModules -Force -ErrorAction SilentlyContinue) {
      if ($entry.PSIsContainer -and $entry.Name.StartsWith('@')) {
        $targetScope = Join-Path $targetNodeModules $entry.Name
        if (-not (Test-Path -LiteralPath $targetScope)) {
          New-Item -ItemType Directory -Path $targetScope -Force | Out-Null
        }
        foreach ($scopedEntry in Get-ChildItem -LiteralPath $entry.FullName -Force -ErrorAction SilentlyContinue) {
          $targetScopedEntry = Join-Path $targetScope $scopedEntry.Name
          if (-not (Test-Path -LiteralPath $targetScopedEntry)) {
            Move-Item -LiteralPath $scopedEntry.FullName -Destination $targetScopedEntry -Force
          }
        }
        continue
      }

      $targetEntry = Join-Path $targetNodeModules $entry.Name
      if (-not (Test-Path -LiteralPath $targetEntry)) {
        Move-Item -LiteralPath $entry.FullName -Destination $targetEntry -Force
      }
    }

    Remove-Item -LiteralPath $PreservedNodeModules -Recurse -Force -ErrorAction SilentlyContinue
  }

  function Install-ManagedDistElectronPayload {
    param(
      [string]$IncomingDistElectron
    )

    if ([string]::IsNullOrWhiteSpace($IncomingDistElectron) -or -not (Test-Path -LiteralPath $IncomingDistElectron)) {
      throw "Managed runtime-only payload is missing dist-electron at $IncomingDistElectron"
    }

    # A runtime-only payload can intentionally skip build-electron. Preserve the
    # installed Electron bundle entrypoint unless the delta supplies a new one.
    $preservedHelper = Preserve-ExistingWindowsInputHelper -IncomingDistElectron $IncomingDistElectron
    $preservedRuntime = Preserve-ExistingDistElectronRuntime
    $preservedEntrypoint = $null
    try {
      $preservedEntrypoint = Preserve-ExistingElectronEntrypoint
      Remove-DirectoryRobust -Path $destUnpackedDistElectron
      $destUnpackedParent = Split-Path -Parent $destUnpackedDistElectron
      if (-not (Test-Path -LiteralPath $destUnpackedParent)) {
        New-Item -ItemType Directory -Path $destUnpackedParent -Force | Out-Null
      }
      Move-Item -LiteralPath $IncomingDistElectron -Destination $destUnpackedDistElectron -Force
    } finally {
      Restore-PreservedDistElectronRuntime -PreservedRuntime $preservedRuntime
      Restore-PreservedElectronEntrypoint -PreservedEntrypoint $preservedEntrypoint
      Restore-PreservedWindowsInputHelper -PreservedHelper $preservedHelper
    }
  }

  function Remove-ManagedPayloadTarget {
    param(
      [string]$Path
    )

    if ([string]::IsNullOrWhiteSpace($Path) -or -not (Test-Path -LiteralPath $Path)) {
      return
    }

    $item = Get-Item -LiteralPath $Path -Force
    if ($item.PSIsContainer) {
      Remove-DirectoryRobust -Path $Path
    } else {
      & attrib.exe -R -S -H $Path 2>$null | Out-Null
      & cmd.exe /d /c "del /f /q `"$Path`"" | Out-Null
      if (Test-Path -LiteralPath $Path) {
        Remove-Item -LiteralPath $Path -Force -ErrorAction Stop
      }
      if (Test-Path -LiteralPath $Path) {
        throw "Failed to remove existing file: $Path"
      }
    }
  }

  function Test-ManagedPackageVersionMatch {
    param(
      [string]$ExistingPath,
      [string]$IncomingPath
    )

    $existingPackageJson = Join-Path $ExistingPath 'package.json'
    $incomingPackageJson = Join-Path $IncomingPath 'package.json'
    if (
      -not (Test-Path -LiteralPath $existingPackageJson -PathType Leaf) -or
      -not (Test-Path -LiteralPath $incomingPackageJson -PathType Leaf)
    ) {
      return $false
    }
    try {
      $existingPackage = Get-Content -LiteralPath $existingPackageJson -Raw -ErrorAction Stop | ConvertFrom-Json -ErrorAction Stop
      $incomingPackage = Get-Content -LiteralPath $incomingPackageJson -Raw -ErrorAction Stop | ConvertFrom-Json -ErrorAction Stop
      return (
        -not [string]::IsNullOrWhiteSpace([string]$existingPackage.name) -and
        [string]$existingPackage.name -eq [string]$incomingPackage.name -and
        [string]$existingPackage.version -eq [string]$incomingPackage.version
      )
    } catch {
      return $false
    }
  }

  function Test-ManagedPackageCanKeepLocked {
    param(
      [string]$ExistingPath,
      [string]$IncomingPath
    )

    $incomingPackageJson = Join-Path $IncomingPath 'package.json'
    try {
      $incomingPackage = Get-Content -LiteralPath $incomingPackageJson -Raw -ErrorAction Stop | ConvertFrom-Json -ErrorAction Stop
      $packageName = [string]$incomingPackage.name
    } catch {
      return $false
    }

    $requiredRelativeFiles = @()
    if ($packageName -eq 'better-sqlite3') {
      $requiredRelativeFiles = @('lib\index.js', 'build\Release\better_sqlite3.node')
    } elseif ($packageName -eq 'cloudflared') {
      $requiredRelativeFiles = @('bin\cloudflared.exe')
    } elseif ($packageName -eq '@img/sharp-libvips-win32-x64') {
      $requiredRelativeFiles = @('lib\libvips-42.dll')
    } elseif ($packageName -eq '@img/sharp-win32-x64') {
      $requiredRelativeFiles = @('lib\sharp-win32-x64.node', 'lib\libvips-42.dll')
    }

    if ($requiredRelativeFiles.Count -eq 0) {
      return (Test-ManagedPackageVersionMatch -ExistingPath $ExistingPath -IncomingPath $IncomingPath)
    }

    foreach ($relativeFile in $requiredRelativeFiles) {
      $incomingFile = Join-Path $IncomingPath $relativeFile
      if (Test-Path -LiteralPath $incomingFile -PathType Leaf) {
        $existingFile = Join-Path $ExistingPath $relativeFile
        if (-not (Test-Path -LiteralPath $existingFile -PathType Leaf)) {
          return $false
        }
      }
    }

    return $true
  }

  function Install-ManagedNodeModulesPayload {
    param(
      [string]$IncomingNodeModules,
      [string]$TargetNodeModules
    )

    if ([string]::IsNullOrWhiteSpace($IncomingNodeModules) -or -not (Test-Path -LiteralPath $IncomingNodeModules)) {
      return
    }
    if (-not (Test-Path -LiteralPath $TargetNodeModules)) {
      New-Item -ItemType Directory -Path $TargetNodeModules -Force | Out-Null
    }

    foreach ($entry in Get-ChildItem -LiteralPath $IncomingNodeModules -Force -ErrorAction SilentlyContinue) {
      if ($entry.PSIsContainer -and $entry.Name.StartsWith('@')) {
        $targetScope = Join-Path $TargetNodeModules $entry.Name
        if (-not (Test-Path -LiteralPath $targetScope)) {
          New-Item -ItemType Directory -Path $targetScope -Force | Out-Null
        }
        foreach ($scopedEntry in Get-ChildItem -LiteralPath $entry.FullName -Force -ErrorAction SilentlyContinue) {
          $targetScopedEntry = Join-Path $targetScope $scopedEntry.Name
          try {
            Remove-ManagedPayloadTarget -Path $targetScopedEntry
          } catch {
            if (
              (Test-Path -LiteralPath $targetScopedEntry -PathType Container) -and
              (Test-ManagedPackageCanKeepLocked -ExistingPath $targetScopedEntry -IncomingPath $scopedEntry.FullName)
            ) {
              Write-Warning "Keeping locked managed root package at '$targetScopedEntry' because it already matches incoming package metadata and required native files: $($_.Exception.Message)"
              continue
            }
            throw
          }
          Move-Item -LiteralPath $scopedEntry.FullName -Destination $targetScopedEntry -Force
        }
        Remove-Item -LiteralPath $entry.FullName -Recurse -Force -ErrorAction SilentlyContinue
        continue
      }

      $targetEntry = Join-Path $TargetNodeModules $entry.Name
      try {
        Remove-ManagedPayloadTarget -Path $targetEntry
      } catch {
        if (
          (Test-Path -LiteralPath $targetEntry -PathType Container) -and
          (Test-ManagedPackageCanKeepLocked -ExistingPath $targetEntry -IncomingPath $entry.FullName)
        ) {
          Write-Warning "Keeping locked managed root package at '$targetEntry' because it already matches incoming package metadata and required native files: $($_.Exception.Message)"
          continue
        }
        throw
      }
      Move-Item -LiteralPath $entry.FullName -Destination $targetEntry -Force
    }
  }

  function Remove-ForbiddenManagedRootNodeModules {
    param(
      [string]$TargetNodeModules
    )

    if ([string]::IsNullOrWhiteSpace($TargetNodeModules) -or -not (Test-Path -LiteralPath $TargetNodeModules)) {
      return
    }

    $forbiddenRelativePaths = @(
      '@hurdlegroup\robotjs',
      'better-sqlite3',
      'cloudflared',
      'electron',
      'fsevents',
      'node-pty', # Retired direct Electron PTY
      'sharp'
    )
    foreach ($relativePath in $forbiddenRelativePaths) {
      $targetPath = Join-Path $TargetNodeModules $relativePath
      Remove-ManagedPayloadTarget -Path $targetPath
    }
  }

  function Copy-WindowsElectronRuntimePackagesToRootNodeModules {
    $sourceNodeModules = Join-Path $destUnpackedDistElectron 'runtime\node_modules'
    $targetNodeModules = Join-Path $appRuntimeRoot 'node_modules'
    if (-not (Test-Path -LiteralPath $sourceNodeModules)) {
      return
    }
    if (-not (Test-Path -LiteralPath $targetNodeModules)) {
      New-Item -ItemType Directory -Path $targetNodeModules -Force | Out-Null
    }

    $runtimePackages = @(
      '@aglit-ai\sdk',
      '@aglit-ai\types',
      'better-sqlite3',
      'cloudflared',
      'sharp',
      'ws',
      '@img\sharp-win32-x64',
      '@img\sharp-libvips-win32-x64'
    )

    function Copy-ManagedRuntimePackageDirectory {
      param(
        [string]$SourcePath,
        [string]$TargetPath
      )

      if (-not (Test-Path -LiteralPath $SourcePath)) {
        return
      }
      $targetParent = Split-Path -Parent $TargetPath
      if (-not (Test-Path -LiteralPath $targetParent)) {
        New-Item -ItemType Directory -Path $targetParent -Force | Out-Null
      }

      try {
        Remove-ManagedPayloadTarget -Path $TargetPath
      } catch {
        if (
          (Test-Path -LiteralPath $TargetPath -PathType Container) -and
          (Test-ManagedPackageCanKeepLocked -ExistingPath $TargetPath -IncomingPath $SourcePath)
        ) {
          Write-Warning "Keeping locked managed runtime package at '$TargetPath' because it already matches incoming package metadata and required native files: $($_.Exception.Message)"
          return
        }
        throw
      }
      New-Item -ItemType Directory -Path $TargetPath -Force | Out-Null
      & robocopy.exe $SourcePath $TargetPath /E /NFL /NDL /NJH /NJS /NC /NS | Out-Null
      if ($LASTEXITCODE -gt 7) {
        throw "Failed to mirror Windows runtime package from $SourcePath to $TargetPath with robocopy exit code $LASTEXITCODE"
      }
    }

    foreach ($relativePath in $runtimePackages) {
      $sourcePath = Join-Path $sourceNodeModules $relativePath
      if (-not (Test-Path -LiteralPath $sourcePath)) {
        continue
      }
      $targetPath = Join-Path $targetNodeModules $relativePath
      Copy-ManagedRuntimePackageDirectory -SourcePath $sourcePath -TargetPath $targetPath
    }

    $localHttpClientPath = Join-Path $targetNodeModules '@aglit-ai\sdk\dist\local-http-client.js'
    if (-not (Test-Path -LiteralPath $localHttpClientPath -PathType Leaf)) {
      throw "Managed Windows root SDK is missing localhost HTTP transport after runtime package mirror: $localHttpClientPath"
    }
  }

  function Install-ManagedRuntimeRootPayload {
    param(
      [string]$IncomingRuntimeRoot
    )

    if ([string]::IsNullOrWhiteSpace($IncomingRuntimeRoot) -or -not (Test-Path -LiteralPath $IncomingRuntimeRoot)) {
      throw "Managed runtime-only payload is missing app.asar.unpacked root at $IncomingRuntimeRoot"
    }
    if (-not (Test-Path -LiteralPath $appRuntimeRoot)) {
      if (-not (Test-Path -LiteralPath $appResourcesDir)) {
        New-Item -ItemType Directory -Path $appResourcesDir -Force | Out-Null
      }
      New-Item -ItemType Directory -Path $appRuntimeRoot -Force | Out-Null
    }

    foreach ($entry in Get-ChildItem -LiteralPath $IncomingRuntimeRoot -Force -ErrorAction SilentlyContinue) {
      if ($entry.PSIsContainer -and $entry.Name -eq 'dist-electron') {
        Install-ManagedDistElectronPayload -IncomingDistElectron $entry.FullName
        continue
      }

      if ($entry.PSIsContainer -and $entry.Name -eq 'node_modules') {
        Install-ManagedNodeModulesPayload `
          -IncomingNodeModules $entry.FullName `
          -TargetNodeModules (Join-Path $appRuntimeRoot 'node_modules')
        continue
      }

      $targetEntry = Join-Path $appRuntimeRoot $entry.Name
      Remove-ManagedPayloadTarget -Path $targetEntry
      Move-Item -LiteralPath $entry.FullName -Destination $targetEntry -Force
    }
  }

  function Install-ManagedSupplementalResourcesPayload {
    param(
      [string]$PayloadRoot
    )

    if ([string]::IsNullOrWhiteSpace($PayloadRoot) -or -not (Test-Path -LiteralPath $PayloadRoot)) {
      return
    }

    $incomingWorkspaces = $null
    foreach ($candidate in @(
      (Join-Path $PayloadRoot 'workspaces'),
      (Join-Path $PayloadRoot 'resources\workspaces')
    )) {
      if (Test-Path -LiteralPath $candidate) {
        $incomingWorkspaces = $candidate
        break
      }
    }
    if (-not [string]::IsNullOrWhiteSpace($incomingWorkspaces)) {
      $targetWorkspaces = Join-Path $appResourcesDir 'workspaces'
      Move-ManagedDirectoryReplacingTarget `
        -Source $incomingWorkspaces `
        -Destination $targetWorkspaces `
        -Description 'workspace resources'
    }

    $incomingActionTools = $null
    foreach ($candidate in @(
      (Join-Path $PayloadRoot 'action-tools'),
      (Join-Path $PayloadRoot 'resources\action-tools')
    )) {
      if (Test-Path -LiteralPath $candidate) {
        $incomingActionTools = $candidate
        break
      }
    }
    if (-not [string]::IsNullOrWhiteSpace($incomingActionTools)) {
      $targetActionTools = Join-Path $appResourcesDir 'action-tools'
      Move-ManagedDirectoryReplacingTarget `
        -Source $incomingActionTools `
        -Destination $targetActionTools `
        -Description 'action-tools resources'
    }

    $incomingWebAuthnProxy = $null
    foreach ($candidate in @(
      (Join-Path $PayloadRoot 'chrome-extension'),
      (Join-Path $PayloadRoot 'resources\chrome-extension')
    )) {
      if (Test-Path -LiteralPath $candidate) {
        $incomingWebAuthnProxy = $candidate
        break
      }
    }
    if (-not [string]::IsNullOrWhiteSpace($incomingWebAuthnProxy)) {
      $targetWebAuthnProxy = Join-Path $appResourcesDir 'chrome-extension'
      Move-ManagedDirectoryReplacingTarget `
        -Source $incomingWebAuthnProxy `
        -Destination $targetWebAuthnProxy `
        -Description 'chrome-extension resources'
    }

  }

  function Install-ManagedRootNodeModulesRepairPayload {
    param(
      [string]$RepairArchivePath
    )

    if ([string]::IsNullOrWhiteSpace($RepairArchivePath) -or -not (Test-Path -LiteralPath $RepairArchivePath -PathType Leaf)) {
      return
    }

    $repairExtractRoot = "$RepairArchivePath.extracted"
    if (Test-Path -LiteralPath $repairExtractRoot) {
      Remove-Item -LiteralPath $repairExtractRoot -Recurse -Force
    }
    New-Item -ItemType Directory -Path $repairExtractRoot -Force | Out-Null
    & tar.exe -xf $RepairArchivePath -C $repairExtractRoot
    if ($LASTEXITCODE -ne 0) {
      throw "Failed to extract managed root package repair archive: $RepairArchivePath"
    }

    $incomingPackageJson = $null
    foreach ($candidate in @(
      (Join-Path $repairExtractRoot 'app.asar.unpacked\package.json'),
      (Join-Path $repairExtractRoot 'resources\app.asar.unpacked\package.json')
    )) {
      if (Test-Path -LiteralPath $candidate -PathType Leaf) {
        $incomingPackageJson = $candidate
        break
      }
    }

    $incomingNodeModules = $null
    foreach ($candidate in @(
      (Join-Path $repairExtractRoot 'app.asar.unpacked\node_modules'),
      (Join-Path $repairExtractRoot 'resources\app.asar.unpacked\node_modules')
    )) {
      if (Test-Path -LiteralPath $candidate) {
        $incomingNodeModules = $candidate
        break
      }
    }
    if ([string]::IsNullOrWhiteSpace($incomingNodeModules)) {
      throw "Managed root package repair archive is missing app.asar.unpacked\\node_modules"
    }

    $incomingRuntimeNodeModules = $null
    foreach ($candidate in @(
      (Join-Path $repairExtractRoot 'app.asar.unpacked\dist-electron\runtime\node_modules'),
      (Join-Path $repairExtractRoot 'resources\app.asar.unpacked\dist-electron\runtime\node_modules')
    )) {
      if (Test-Path -LiteralPath $candidate) {
        $incomingRuntimeNodeModules = $candidate
        break
      }
    }
    if (-not [string]::IsNullOrWhiteSpace($incomingRuntimeNodeModules)) {
      Install-ManagedNodeModulesPayload `
        -IncomingNodeModules $incomingRuntimeNodeModules `
        -TargetNodeModules (Join-Path $destUnpackedDistElectron 'runtime\node_modules')
    }

    Remove-ForbiddenManagedRootNodeModules -TargetNodeModules (Join-Path $appRuntimeRoot 'node_modules')
    Install-ManagedNodeModulesPayload `
      -IncomingNodeModules $incomingNodeModules `
      -TargetNodeModules (Join-Path $appRuntimeRoot 'node_modules')
    Copy-WindowsElectronRuntimePackagesToRootNodeModules
    if (-not [string]::IsNullOrWhiteSpace($incomingPackageJson)) {
      Copy-Item -LiteralPath $incomingPackageJson -Destination (Join-Path $appRuntimeRoot 'package.json') -Force
    }
    Remove-Item -LiteralPath $repairExtractRoot -Recurse -Force -ErrorAction SilentlyContinue
    Remove-Item -LiteralPath $RepairArchivePath -Force -ErrorAction SilentlyContinue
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
      [string]$NodeModulesRoot,
      [string]$Context = 'deployment payload'
    )

    if ([string]::IsNullOrWhiteSpace($NodeModulesRoot)) {
      return
    }

    # Validate the shipped provider entry. Its declared dependency closure is packaged
    # and native CLI/SDK readiness is verified separately; retired provider transitive
    # packages must not become mandatory top-level runtime dependencies.
    $requiredChecks = @(
      '@openai\codex\package.json'
    )
    $missingChecks = New-Object System.Collections.Generic.List[string]
    foreach ($relativePath in $requiredChecks) {
      if (-not (Test-Path -LiteralPath (Join-Path $NodeModulesRoot $relativePath))) {
        $missingChecks.Add($relativePath) | Out-Null
      }
    }
    if ($missingChecks.Count -eq 0) {
      return
    }
    throw "Managed Windows root node_modules is incomplete in the $Context. Missing: $($missingChecks -join ', ')"
  }

  function Get-WindowsElectronRuntimeMissingChecks {
    param(
      [string]$NodeModulesRoot
    )

    if ([string]::IsNullOrWhiteSpace($NodeModulesRoot)) {
      return @('__node_modules_path_empty__')
    }

    $requiredChecks = @(
      'better-sqlite3\package.json',
      'better-sqlite3\lib\index.js',
      'cloudflared\bin\cloudflared.exe',
      'sharp\package.json',
      'ws\package.json',
      '@img\sharp-win32-x64\package.json',
      '@img\sharp-libvips-win32-x64\package.json'
    )
    $missingChecks = New-Object System.Collections.Generic.List[string]
    foreach ($relativePath in $requiredChecks) {
      # Standard releases may keep ws in ASAR; its actual candidate probe must pass first.
      if ($fullAppBundle -and $fullAppAsarWebSocketVerified -and $relativePath -eq 'ws\package.json') { continue }
      if (-not (Test-Path -LiteralPath (Join-Path $NodeModulesRoot $relativePath))) {
        $missingChecks.Add($relativePath) | Out-Null
      }
    }
    # SQLite must retain its native payload; Codex PTY is admitted separately.
    $ptyArchitecture = if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { 'arm64' } else { 'x64' }
    $sqliteNativeCandidates = @(
      (Join-Path $NodeModulesRoot 'better-sqlite3\build\Release\better_sqlite3.node'),
      (Join-Path $NodeModulesRoot "better-sqlite3\prebuilds\win32-$ptyArchitecture.node")
    )
    if (-not @($sqliteNativeCandidates | Where-Object { Test-Path -LiteralPath $_ -PathType Leaf }).Count) {
      $missingChecks.Add('better-sqlite3 native addon (build/Release or matching N-API prebuild)') | Out-Null
    }

    return @($missingChecks)
  }

  function Test-WindowsElectronRuntimeNodeModules {
    param(
      [string]$NodeModulesRoot
    )

    $missingChecks = @(Get-WindowsElectronRuntimeMissingChecks -NodeModulesRoot $NodeModulesRoot)
    return $missingChecks.Count -eq 0
  }

  function Repair-ManagedWindowsRuntimeBaselineFromPeerInstall {
    $targetRuntimeNodeModules = Join-Path $destUnpackedDistElectron 'runtime\node_modules'
    $targetUnpackedRoot = Split-Path -Parent $destUnpackedDistElectron
    $targetRootNodeModules = Join-Path $targetUnpackedRoot 'node_modules'
    $targetPackageJson = Join-Path $targetUnpackedRoot 'package.json'
    if (
      ((Test-WindowsElectronRuntimeNodeModules -NodeModulesRoot $targetRuntimeNodeModules) -or
      (Test-WindowsElectronRuntimeNodeModules -NodeModulesRoot $targetRootNodeModules)) -and
      (Test-Path -LiteralPath $targetPackageJson -PathType Leaf)
    ) {
      return $false
    }

    $sourceRoots = @(
      Get-ChildItem -Path 'C:\Users' -Directory -ErrorAction SilentlyContinue |
        ForEach-Object {
          Join-Path $_.FullName 'Apps\Aglit AI Prod\resources\app.asar.unpacked'
        } |
        Where-Object {
          $_ -and
          (Test-Path -LiteralPath $_) -and
          ((Resolve-Path -LiteralPath $_).Path -ine (Resolve-Path -LiteralPath (Split-Path -Parent $destUnpackedDistElectron)).Path)
        }
    )

    $sourceNodeModules = $null
    $sourceUnpackedRoot = $null
    foreach ($sourceRoot in $sourceRoots) {
      foreach ($candidate in @(
        (Join-Path $sourceRoot 'dist-electron\runtime\node_modules'),
        (Join-Path $sourceRoot 'node_modules')
      )) {
        if (Test-WindowsElectronRuntimeNodeModules -NodeModulesRoot $candidate) {
          $sourceNodeModules = $candidate
          $sourceUnpackedRoot = $sourceRoot
          break
        }
      }
      if ($sourceNodeModules) {
        break
      }
    }
    if (-not $sourceNodeModules) {
      return $false
    }

    $packages = @(
      'better-sqlite3',
      'cloudflared',
      'sharp',
      'ws',
      '@img\sharp-win32-x64',
      '@img\sharp-libvips-win32-x64'
    )

    foreach ($targetNodeModules in @($targetRuntimeNodeModules, $targetRootNodeModules)) {
      if (-not (Test-Path -LiteralPath $targetNodeModules)) {
        New-Item -ItemType Directory -Path $targetNodeModules -Force | Out-Null
      }
      foreach ($relativePackage in $packages) {
        $sourcePackage = Join-Path $sourceNodeModules $relativePackage
        if (-not (Test-Path -LiteralPath $sourcePackage)) {
          continue
        }
        $targetPackage = Join-Path $targetNodeModules $relativePackage
        $targetParent = Split-Path -Parent $targetPackage
        if (-not (Test-Path -LiteralPath $targetParent)) {
          New-Item -ItemType Directory -Path $targetParent -Force | Out-Null
        }
        if (Test-Path -LiteralPath $targetPackage) {
          Remove-Item -LiteralPath $targetPackage -Recurse -Force -ErrorAction SilentlyContinue
        }
        & robocopy.exe $sourcePackage $targetPackage /E /NFL /NDL /NJH /NJS /NC /NS | Out-Null
        if ($LASTEXITCODE -gt 7) {
          throw "Failed to repair Windows runtime package '$relativePackage' from peer baseline with robocopy exit code $LASTEXITCODE"
        }
      }
    }

    $sourcePackageJson = Join-Path $sourceUnpackedRoot 'package.json'
    if (-not (Test-Path -LiteralPath $sourcePackageJson -PathType Leaf)) {
      throw "Managed Windows peer baseline is missing app.asar.unpacked package.json: $sourcePackageJson"
    }
    Copy-Item -LiteralPath $sourcePackageJson -Destination $targetPackageJson -Force

    return $true
  }

  function Ensure-WindowsElectronRuntimeNodeModules {
    param(
      [string]$NodeModulesRoot,
      [string]$Context = 'deployment payload'
    )

    $missingChecks = @(Get-WindowsElectronRuntimeMissingChecks -NodeModulesRoot $NodeModulesRoot)
    if ($missingChecks.Count -eq 0) {
      return
    }
    throw "Managed Windows Electron runtime node_modules is incomplete in the $Context. Missing: $($missingChecks -join ', ')"
  }

  function Ensure-WindowsRuntimeExecutable {
    param(
      [string]$RuntimeRoot,
      [string]$Context = 'deployment payload'
    )

    if ([string]::IsNullOrWhiteSpace($RuntimeRoot) -or -not (Test-Path -LiteralPath (Join-Path $RuntimeRoot 'node.exe'))) {
      throw "Managed Windows runtime executable is incomplete in the $Context. Missing: node.exe"
    }
  }

  function Invoke-ManagedWindowsReadinessProbe {
    param(
      [string]$RuntimeRoot,
      [string]$ProbeScript,
      [hashtable]$ProbeEnvironment,
      [string]$SuccessMarker,
      [string]$Context,
      [string]$ProbeExecutable = ''
    )

    $probeRoot = Join-Path ([System.IO.Path]::GetTempPath()) ("aglit-managed-readiness-{0}" -f [guid]::NewGuid().ToString('N'))
    $probe = $null
    $probeStarted = $false
    try {
      New-Item -ItemType Directory -Path $probeRoot -ErrorAction Stop | Out-Null
      $probeScriptPath = Join-Path $probeRoot 'check.cjs'
      Set-Content -LiteralPath $probeScriptPath -Value $probeScript -Encoding ASCII
      $startInfo = New-Object System.Diagnostics.ProcessStartInfo
      $startInfo.FileName = if ($ProbeExecutable) { $ProbeExecutable } else { Join-Path $RuntimeRoot 'node.exe' }
      # The only argument is a generated Windows file path (no trailing separator).
      $startInfo.Arguments = '"' + $probeScriptPath + '"'
      $startInfo.UseShellExecute = $false
      $startInfo.CreateNoWindow = $true
      $startInfo.RedirectStandardOutput = $true
      $startInfo.RedirectStandardError = $true
      foreach ($key in $ProbeEnvironment.Keys) {
        $startInfo.EnvironmentVariables[$key] = [string]$ProbeEnvironment[$key]
      }
      $probe = New-Object System.Diagnostics.Process
      $probe.StartInfo = $startInfo
      $probeStarted = $probe.Start()
      if (-not $probeStarted) { throw "Unable to start $Context readiness probe" }
      $probeOutput = $probe.StandardOutput.ReadToEndAsync()
      $probeError = $probe.StandardError.ReadToEndAsync()
      if (-not $probe.WaitForExit(60000)) {
        throw "$Context readiness exceeded its 60-second process limit"
      }
      if (-not $probeOutput.Wait(5000) -or -not $probeError.Wait(5000)) {
        throw "$Context readiness output did not close after the probe exited"
      }
      if ($probe.ExitCode -ne 0 -or $probeOutput.Result -notmatch [regex]::Escape($SuccessMarker)) {
        throw "Readiness failed for $Context (exit=$($probe.ExitCode)): $($probeError.Result)"
      }
    } finally {
      if ($null -ne $probe) {
        if ($probeStarted -and -not $probe.HasExited) {
          # Kill only this owned probe tree; never select app/browser processes by name.
          & taskkill.exe /PID $probe.Id /T /F 2>$null | Out-Null
          if (-not $probe.WaitForExit(5000)) {
            throw "Unable to stop owned readiness probe pid=$($probe.Id)"
          }
        }
        $probe.Dispose()
      }
      if (Test-Path -LiteralPath $probeRoot) {
        Remove-Item -LiteralPath $probeRoot -Recurse -Force -ErrorAction Stop
      }
    }
  }

  function Assert-ManagedWindowsNativeIoReadiness {
    param([string]$RuntimeRoot, [string]$NodeModulesRoot)
    # Native Codex owns PTY execution; validate output through its app-server.
    $probeScript = @'
'use strict';
// Bounded release admission: the packaged native runtime must complete a PTY command.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
async function checkNativeIo(modulesRoot) {
  const platform = process.platform, arch = process.arch;
  const triples = { 'darwin:arm64': 'aarch64-apple-darwin', 'darwin:x64': 'x86_64-apple-darwin', 'win32:x64': 'x86_64-pc-windows-msvc', 'win32:arm64': 'aarch64-pc-windows-msvc', 'linux:x64': 'x86_64-unknown-linux-musl', 'linux:arm64': 'aarch64-unknown-linux-musl' };
  const triple = triples[`${platform}:${arch}`];
  if (!triple) throw new Error('Unsupported native I/O platform');
  const metadata = JSON.parse(fs.readFileSync(path.join(modulesRoot, '@openai', 'codex', 'package.json'), 'utf8'));
  if (metadata.name !== '@openai/codex' || !(metadata.version === '0.153.4' || (metadata.version === '0.159.2' && ((platform === 'darwin' && arch === 'arm64') || (platform === 'win32' && arch === 'x64'))))) throw new Error('Unreviewed packaged Codex version');
  const roots = [path.join(modulesRoot, '@openai', `codex-${platform}-${arch}`, 'vendor', triple), path.join(modulesRoot, '@openai', 'codex', 'vendor', triple)];
  const exe = platform === 'win32' ? 'codex.exe' : 'codex';
  const binary = roots.flatMap(root => ['bin', 'codex'].map(dir => path.join(root, dir, exe))).find(file => fs.existsSync(file) && fs.statSync(file).isFile());
  if (!binary) throw new Error('Packaged Codex executable missing');
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-native-io-admission-'));
  fs.writeFileSync(path.join(temp, 'config.toml'), 'approval_policy="on-request"\nsandbox_mode="read-only"\ncli_auth_credentials_store="ephemeral"\n', { mode: 0o600 });
  const env = {};
  for (const key of ['PATH', 'Path', 'HOME', 'USERPROFILE', 'TMPDIR', 'TEMP', 'TMP', 'SystemRoot', 'COMSPEC', 'LANG']) if (process.env[key]) env[key] = process.env[key];
  env.CODEX_HOME = temp;
  const child = spawn(binary, ['app-server', '--stdio'], { cwd: temp, env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, detached: platform !== 'win32' });
  let buffer = '', seq = 0, output = '', pending = new Map();
  const send = value => child.stdin.write(JSON.stringify(value) + '\n');
  const request = (method, params) => new Promise((resolve, reject) => { const id = ++seq; pending.set(id, { resolve, reject }); send({ id, method, params }); });
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', chunk => {
    buffer += chunk;
    if (buffer.length > 65536) { child.kill(); return; }
    let split;
    while ((split = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, split); buffer = buffer.slice(split + 1);
      let message; try { message = JSON.parse(line); } catch { child.kill(); return; }
      if (message.method && message.id !== undefined) send({ id: message.id, error: { code: -32601, message: 'Admission grants no additional permissions' } });
      else if (pending.has(message.id)) { const entry = pending.get(message.id); pending.delete(message.id); message.error ? entry.reject(new Error(JSON.stringify(message.error))) : entry.resolve(message.result); }
      else if (message.method === 'command/exec/outputDelta') output = (output + Buffer.from(message.params.deltaBase64 || '', 'base64').toString()).slice(-4096);
    }
  });
  child.stderr.on('data', () => {});
  const fail = error => { for (const entry of pending.values()) entry.reject(error); pending.clear(); };
  child.on('error', fail); child.on('exit', () => fail(new Error('Native admission runtime exited')));
  const deadline = setTimeout(() => { fail(new Error('Native I/O admission timed out')); child.kill(); }, 15000);
  try {
    await request('initialize', { clientInfo: { name: 'aglit_io_admission', version: '1' }, capabilities: { experimentalApi: true } }); send({ method: 'initialized', params: {} });
    const command = platform === 'win32' ? [process.execPath, '-e', 'process.stdout.write("AGLIT_NATIVE_IO_READY")'] : ['/usr/bin/printf', 'AGLIT_NATIVE_IO_READY'];
    const result = await request('command/exec', { command, cwd: temp, processId: 'aglit-admission', tty: true, sandboxPolicy: { type: 'readOnly' }, timeoutMs: 5000, outputBytesCap: 4096 });
    if (result.exitCode !== 0 || !(output + (result.stdout || '')).includes('AGLIT_NATIVE_IO_READY')) throw new Error('Native PTY output or clean exit missing');
    if (fs.existsSync(path.join(temp, 'auth.json'))) throw new Error('Admission unexpectedly wrote credentials');
  } finally {
    clearTimeout(deadline);
    if (child.exitCode === null) {
      if (platform !== 'win32') { try { process.kill(-child.pid, 'SIGTERM'); } catch {} } else child.kill();
      await new Promise(resolve => { if (child.exitCode !== null) return resolve(); const timeout = setTimeout(() => { child.kill('SIGKILL'); resolve(); }, 2000); child.once('exit', () => { clearTimeout(timeout); resolve(); }); });
    }
    fs.rmSync(temp, { recursive: true, force: true });
  }
}
if (require.main === module) checkNativeIo(process.env.AGLIT_IO_CHECK_MODULES || process.argv[2]).then(() => process.stdout.write('AGLIT_NATIVE_IO_READY\n')).catch(error => { console.error(error.message); process.exitCode = 1; });
module.exports = { checkNativeIo };

'@
    Invoke-ManagedWindowsReadinessProbe -RuntimeRoot $RuntimeRoot -ProbeScript $probeScript -ProbeEnvironment @{
      AGLIT_IO_CHECK_MODULES = $NodeModulesRoot
    } -SuccessMarker 'AGLIT_NATIVE_IO_READY' -Context 'staged native Codex I/O'
  }

  function Publish-ManagedWindowsLegacySdkEndpoint {
    param([string]$RuntimeRoot, [string]$NodeModulesRoot, [string]$UserDataRoot)
    $probeScript = @'
const fs = require('fs');
const path = require('path');
(async () => {
  const { createDesktopClient } = require(path.join(process.env.AGLIT_SDK_CHECK_MODULES, '@aglit-ai', 'sdk'));
  const configPath = path.join(process.env.AGLIT_SDK_CHECK_USER_DATA, 'ipc', 'sdk-ipc.json');
  const mainHttpBaseUrl = 'http://127.0.0.1:49117';
  const deadline = Date.now() + 15000;
  do {
    try {
      const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      if (typeof config.token !== 'string' || !config.token.trim()) throw new Error('No SDK credential');
      const client = createDesktopClient({
        baseUrl: mainHttpBaseUrl,
        headers: { 'x-aglit-sdk-authorization': config.token },
        fetch: (input, init) => fetch(input, { ...init, redirect: 'error', signal: AbortSignal.timeout(2000) })
      });
      const result = await client.GET('/user/tools');
      if (!result.response.ok || !Array.isArray(result.data?.tools) || !result.data.tools.length) {
        throw new Error('Main SDK tool discovery was not ready');
      }
      // Re-read to retain any credential/socket metadata rotated during the request.
      const current = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      current.httpBaseUrl = mainHttpBaseUrl;
      const temporaryPath = configPath + '.http-publish-' + process.pid;
      try {
        fs.writeFileSync(temporaryPath, JSON.stringify(current, null, 2) + '\n', { mode: 0o600 });
        fs.renameSync(temporaryPath, configPath);
      } finally {
        fs.rmSync(temporaryPath, { force: true });
      }
      process.stdout.write('AGLIT_LEGACY_SDK_ENDPOINT_READY\n');
      process.exit(0);
    } catch {
      await new Promise(resolve => setTimeout(resolve, 500));
    }
  } while (Date.now() < deadline);
  throw new Error('Authenticated legacy main SDK tool discovery did not become ready');
})().catch(() => {
  process.stderr.write('Authenticated legacy main SDK endpoint publication failed\n');
  process.exit(1);
});
'@
    Invoke-ManagedWindowsReadinessProbe -RuntimeRoot $RuntimeRoot -ProbeScript $probeScript -ProbeEnvironment @{
      AGLIT_SDK_CHECK_MODULES = $NodeModulesRoot
      AGLIT_SDK_CHECK_USER_DATA = $UserDataRoot
    } -SuccessMarker 'AGLIT_LEGACY_SDK_ENDPOINT_READY' -Context 'authenticated legacy main SDK endpoint publication'
  }

  function Assert-ManagedWindowsSdkDiscoveryReadiness {
    param([string]$RuntimeRoot, [string]$NodeModulesRoot, [string]$UserDataRoot)
    $probeScript = @'
const path = require('path');
(async () => {
  const { createLocalHttpClient } = require(path.join(process.env.AGLIT_SDK_CHECK_MODULES, '@aglit-ai', 'sdk'));
  const configPath = path.join(process.env.AGLIT_SDK_CHECK_USER_DATA, 'ipc', 'sdk-ipc.json');
  const config = JSON.parse(require('fs').readFileSync(configPath, 'utf8'));
  const publishedUrl = new URL(config.httpBaseUrl);
  if (publishedUrl.protocol !== 'http:' ||
      !['localhost', '127.0.0.1', '[::1]'].includes(publishedUrl.hostname) ||
      !/^\d+$/.test(publishedUrl.port) || publishedUrl.pathname !== '/' ||
      publishedUrl.username || publishedUrl.password || publishedUrl.search || publishedUrl.hash) {
    throw new Error('Runtime did not publish a localhost SDK endpoint');
  }
  const client = createLocalHttpClient({
    configPath, timeoutMs: 15000,
    fetch: (input, init) => {
      // SDK fallback discovery cannot turn a stale published endpoint into success.
      if (new URL(String(input)).origin !== publishedUrl.origin) {
        return Promise.reject(new Error('Readiness must use the published runtime endpoint'));
      }
      return fetch(input, { ...init, redirect: 'error' });
    }
  });
  const result = await client.GET('/user/tools');
  if (!result.response.ok || !result.data || !Array.isArray(result.data.tools) || !result.data.tools.length) {
    throw new Error('Tool discovery returned no tool inventory');
  }
  process.stdout.write('AGLIT_SDK_DISCOVERY_READY\n');
  process.exit(0);
})().catch(() => {
  // Do not print SDK errors: transport diagnostics may contain auth configuration.
  process.stderr.write('Authenticated packaged SDK tool discovery failed\n');
  process.exit(1);
});
'@
    Invoke-ManagedWindowsReadinessProbe -RuntimeRoot $RuntimeRoot -ProbeScript $probeScript -ProbeEnvironment @{
      AGLIT_SDK_CHECK_MODULES = $NodeModulesRoot
      AGLIT_SDK_CHECK_USER_DATA = $UserDataRoot
    } -SuccessMarker 'AGLIT_SDK_DISCOVERY_READY' -Context 'authenticated packaged SDK tool discovery'
  }

  function Assert-ManagedWindowsRuntimeBaselineForDelta {
    param(
      [string]$IncomingDistElectron
    )

    $incomingRuntimeNodeModules = Join-Path $IncomingDistElectron 'runtime\node_modules'
    if (Test-WindowsElectronRuntimeNodeModules -NodeModulesRoot $incomingRuntimeNodeModules) {
      return
    }

    $existingRuntimeNodeModules = Join-Path $destUnpackedDistElectron 'runtime\node_modules'
    $existingUnpackedRoot = Split-Path -Parent $destUnpackedDistElectron
    $existingRootNodeModules = Join-Path $existingUnpackedRoot 'node_modules'
    if (
      (Test-WindowsElectronRuntimeNodeModules -NodeModulesRoot $existingRuntimeNodeModules) -or
      (Test-WindowsElectronRuntimeNodeModules -NodeModulesRoot $existingRootNodeModules)
    ) {
      return
    }

    Repair-ManagedWindowsRuntimeBaselineFromPeerInstall | Out-Null
    if (
      (Test-WindowsElectronRuntimeNodeModules -NodeModulesRoot $existingRuntimeNodeModules) -or
      (Test-WindowsElectronRuntimeNodeModules -NodeModulesRoot $existingRootNodeModules)
    ) {
      return
    }

    $runtimeMissing = @(Get-WindowsElectronRuntimeMissingChecks -NodeModulesRoot $existingRuntimeNodeModules)
    $rootMissing = @(Get-WindowsElectronRuntimeMissingChecks -NodeModulesRoot $existingRootNodeModules)
    if ($runtimeMissing.Count -gt 0 -or $rootMissing.Count -gt 0) {
      throw (
        "Managed Windows runtime-only deploy requires a complete Windows-built baseline before applying a delta. " +
        "This payload intentionally omits native Windows runtime packages; run a full Windows baseline deploy built on a trusted Windows build host before using fast deploy on this device. " +
        "Missing in dist-electron runtime node_modules: $($runtimeMissing -join ', '); " +
        "missing in app.asar.unpacked root node_modules: $($rootMissing -join ', ')"
      )
    }
  }

  function Restore-ManagedWindowsPublishedResources {
    param(
      [string]$LiveResourcesDir,
      [string]$PreviousResourcesDir
    )

    $failedResourcesDir = "$LiveResourcesDir.managed-failed"
    # Quiesce only this installation, even if a locked diagnostic directory prevents
    # recovery. Never restart the failed candidate or recursively delete live files.
    Stop-ManagedAglitRuntime
    if (-not (Test-Path -LiteralPath $PreviousResourcesDir -PathType Container)) {
      throw "Previous Windows resources are unavailable for rollback: $PreviousResourcesDir"
    }
    if (Test-Path -LiteralPath $failedResourcesDir) {
      Remove-Item -LiteralPath $failedResourcesDir -Recurse -Force -ErrorAction Stop
    }
    [System.IO.Directory]::Move($LiveResourcesDir, $failedResourcesDir)
    # If this fails, leave both directories intact for recovery, with the candidate
    # stopped. Do not put known-bad resources back into service as a fallback.
    [System.IO.Directory]::Move($PreviousResourcesDir, $LiveResourcesDir)
    Enable-ScheduledTask -TaskName 'Aglit AI Prod Startup' -ErrorAction Stop | Out-Null
          Start-ScheduledTask -TaskName 'Aglit AI Prod Startup' -ErrorAction Stop
    Publish-ManagedWindowsLegacySdkEndpoint -RuntimeRoot (Join-Path $LiveResourcesDir 'app.asar.unpacked\dist-electron\runtime') -NodeModulesRoot (Join-Path $LiveResourcesDir 'app.asar.unpacked\node_modules') -UserDataRoot $runtimeUserDataRoot
    return [ordered]@{
      status = 'baseline-restored-sdk-ready'
      failedResources = $failedResourcesDir
    }
  }

  function Assert-ManagedCompleteWindowsAppPayload {
    param([string]$Root, [string]$ExpectedReceiptSha256)
    $receiptPath = Join-Path $Root 'managed-full-windows-app.json'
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
      $item = Get-Item -LiteralPath (Join-Path $Root $file.path) -ErrorAction Stop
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
      if (-not $seen.Contains($required) -or (Get-Item -LiteralPath (Join-Path $Root $required)).Length -le 0) {
        throw 'Complete Windows app is missing a required native/runtime file.'
      }
    }
    $build = Get-Content -LiteralPath (Join-Path $Root 'resources/app.asar.unpacked/dist-electron/desktop-app/build-info.json') -Raw | ConvertFrom-Json
    if ($build.dirty -isnot [bool] -or $build.dirty -ne $false -or $build.gitCommit -cne $receipt.gitCommit -or
        $build.buildId -cne $receipt.buildId -or $build.fingerprint -cne $receipt.fingerprint) {
      throw 'Complete Windows app build identity does not match its receipt.'
    }
    if ($receipt.PSObject.Properties['sharedInstallerSha256']) {
      if ($receipt.sharedInstallerSha256 -cnotmatch '^[a-f0-9]{64}$') { throw 'Invalid shared installer provenance.' }
      $signature = Get-AuthenticodeSignature -LiteralPath (Join-Path $Root 'Aglit AI.exe')
      if ($receipt.PSObject.Properties['allowUnsignedWindows'] -and $receipt.allowUnsignedWindows -isnot [bool]) { throw 'Invalid Windows signing policy.' }
      $unsignedAllowed = $receipt.PSObject.Properties['allowUnsignedWindows'] -and $receipt.allowUnsignedWindows -eq $true -and $signature.Status -eq 'NotSigned'
      if (-not $unsignedAllowed -and ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notmatch '(?:^|,\s*)CN=Aglit AI(?:,|$)')) {
        throw 'Shared Windows installer app must have a valid Aglit AI Authenticode signature.'
      }
    }
    return $receipt
  }

  function Install-ManagedFullResourcesPayload {
    param(
      [string]$PayloadRoot
    )

    $incomingAsar = $null
    foreach ($candidate in @(
      (Join-Path $PayloadRoot 'app.asar'),
      (Join-Path $PayloadRoot 'resources\app.asar')
    )) {
      if (Test-Path -LiteralPath $candidate) {
        $incomingAsar = $candidate
        break
      }
    }
    if (-not $incomingAsar) {
      $incomingAsarMatch = Get-ChildItem -Path $PayloadRoot -Recurse -Force -ErrorAction SilentlyContinue |
        Where-Object { -not $_.PSIsContainer -and $_.Name -eq 'app.asar' } |
        Select-Object -First 1
      if ($incomingAsarMatch) {
        $incomingAsar = $incomingAsarMatch.FullName
      }
    }

    $incomingAsarUnpacked = $null
    foreach ($candidate in @(
      (Join-Path $PayloadRoot 'app.asar.unpacked'),
      (Join-Path $PayloadRoot 'resources\app.asar.unpacked')
    )) {
      if (Test-Path -LiteralPath $candidate) {
        $incomingAsarUnpacked = $candidate
        break
      }
    }

    $incomingDistElectron = $null
    foreach ($candidate in @(
      (Join-Path $PayloadRoot 'dist-electron'),
      (Join-Path $PayloadRoot 'app.asar.unpacked\dist-electron'),
      (Join-Path $PayloadRoot 'resources\app.asar.unpacked\dist-electron')
    )) {
      if (Test-Path -LiteralPath $candidate) {
        $incomingDistElectron = $candidate
        break
      }
    }
    if (-not $incomingDistElectron) {
      $mainCandidate = Get-ChildItem -Path $PayloadRoot -Recurse -Force -ErrorAction SilentlyContinue |
        Where-Object { -not $_.PSIsContainer -and $_.Name -eq 'main.js' -and $_.FullName -like '*dist-electron*desktop-app*electron*' } |
        Select-Object -First 1
      if ($mainCandidate) {
        $incomingDistElectron = Split-Path -Parent (Split-Path -Parent (Split-Path -Parent $mainCandidate.FullName))
      }
    }

    if (-not [string]::IsNullOrWhiteSpace($incomingAsar) -and (Test-Path -LiteralPath $incomingAsar)) {
      Remove-ManagedPayloadTarget -Path $destPath
      Move-Item -LiteralPath $incomingAsar -Destination $destPath -Force
      if (-not [string]::IsNullOrWhiteSpace($incomingAsarUnpacked) -and (Test-Path -LiteralPath $incomingAsarUnpacked)) {
        $preservedRuntime = Preserve-ExistingDistElectronRuntime
        $preservedRootNodeModules = Preserve-ExistingUnpackedRootNodeModules
        $destUnpackedRoot = Split-Path -Parent $destUnpackedDistElectron
        try {
          Remove-DirectoryRobust -Path $destUnpackedRoot
          $destUnpackedParent = Split-Path -Parent $destUnpackedRoot
          if (-not (Test-Path -LiteralPath $destUnpackedParent)) {
            New-Item -ItemType Directory -Path $destUnpackedParent -Force | Out-Null
          }
          Move-Item -LiteralPath $incomingAsarUnpacked -Destination $destUnpackedRoot -Force
        } finally {
          Restore-PreservedUnpackedRootNodeModules -PreservedNodeModules $preservedRootNodeModules
          Restore-PreservedDistElectronRuntime -PreservedRuntime $preservedRuntime
        }
      } elseif (-not [string]::IsNullOrWhiteSpace($incomingDistElectron) -and (Test-Path -LiteralPath $incomingDistElectron)) {
        Remove-DirectoryRobust -Path $destUnpackedDistElectron
        $destUnpackedParent = Split-Path -Parent $destUnpackedDistElectron
        if (-not (Test-Path -LiteralPath $destUnpackedParent)) {
          New-Item -ItemType Directory -Path $destUnpackedParent -Force | Out-Null
        }
        Move-Item -LiteralPath $incomingDistElectron -Destination $destUnpackedDistElectron -Force
      }
      Install-ManagedSupplementalResourcesPayload -PayloadRoot $PayloadRoot
    } else {
      $plainResourcesRoot = $PayloadRoot
      if (Test-Path -LiteralPath (Join-Path $PayloadRoot 'resources')) {
        $plainResourcesRoot = Join-Path $PayloadRoot 'resources'
      }
      if (-not (Test-Path -LiteralPath (Join-Path $plainResourcesRoot 'app'))) {
        throw "Managed fast payload is missing both app.asar and plain-file resources/app at $PayloadRoot"
      }
      Remove-DirectoryRobust -Path $appResourcesDir
      $appResourcesParent = Split-Path -Parent $appResourcesDir
      if (-not (Test-Path -LiteralPath $appResourcesParent)) {
        New-Item -ItemType Directory -Path $appResourcesParent -Force | Out-Null
      }
      Move-Item -LiteralPath $plainResourcesRoot -Destination $appResourcesDir -Force
    }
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
  # All destructive legacy payload helpers operate on this private copy. Never delete
  # children of live resources: Windows can lock a native DLL after sibling JS files
  # have already been removed. A same-volume directory rename fails without that damage.
  $liveResourcesDir = $appResourcesDir
  $liveDestPath = $destPath
  $liveRuntimeRoot = $appRuntimeRoot
  $liveDistElectron = $destUnpackedDistElectron
  $transactionId = [guid]::NewGuid().ToString('N').Substring(0, 12)
  $stagedResourcesDir = "$liveResourcesDir.managed-stage-$transactionId"
  $previousResourcesDir = "$liveResourcesDir.managed-previous-$transactionId"
  $resourcesPublished = $false
  $managedDirectoriesToRetire = New-Object System.Collections.Generic.List[string]
  try {
    # A failed copy can leave a complete private resources clone behind. Retiring these only after
    # the next healthy launch can deadlock rollout when the abandoned copies consume the remaining
    # guest disk. They are never live or rollback roots, so remove only the exact managed-stage
    # siblings synchronously before creating this transaction's new stage.
    $resourcesParentDir = Split-Path -Parent $liveResourcesDir
    $resourcesLeafName = Split-Path -Leaf $liveResourcesDir
    $abandonedResourcesStagePaths = @(
      Get-ChildItem -LiteralPath $resourcesParentDir -Directory -Force -ErrorAction SilentlyContinue |
        Where-Object {
          $_.Name -like ($resourcesLeafName + '.managed-stage-*') -and
          -not ($_.Attributes -band [System.IO.FileAttributes]::ReparsePoint)
        } |
        Select-Object -ExpandProperty FullName
    )
    foreach ($abandonedResourcesStagePath in $abandonedResourcesStagePaths) {
      Write-Output "Removing abandoned Windows resources stage before deployment: $abandonedResourcesStagePath"
      Remove-DirectoryRobust -Path $abandonedResourcesStagePath
    }
    $previousResourcesToRetire = @(
      Get-ChildItem -LiteralPath $resourcesParentDir -Directory -Force |
        Where-Object {
          $_.Name -like ((Split-Path -Leaf $liveResourcesDir) + '.managed-previous-*') -and
          -not ($_.Attributes -band [System.IO.FileAttributes]::ReparsePoint)
        } | Select-Object -ExpandProperty FullName
    )
    # Immutable deployment bundles are retired only after promotion, using fresh
    # supervisor/process ownership and the pre-promotion rollback baseline.
    Get-ChildItem -LiteralPath $resourcesParentDir -Force -ErrorAction SilentlyContinue |
      Where-Object {
        $_.PSIsContainer -and
        $_.Name -like ($resourcesLeafName + '.managed-*') -and
        $_.Name -notlike ($resourcesLeafName + '.managed-stage-*')
      } |
      ForEach-Object {
        Write-Output "Queueing leftover Windows resources copy for retirement: $($_.FullName)"
        $managedDirectoriesToRetire.Add($_.FullName) | Out-Null
      }
    if (Test-Path -LiteralPath $stagedResourcesDir) {
      Remove-Item -LiteralPath $stagedResourcesDir -Recurse -Force -ErrorAction Stop
    }
    New-Item -ItemType Directory -Path $stagedResourcesDir -ErrorAction Stop | Out-Null
    $baselineResourcesDir = Join-Path $generationBaselineRoot 'resources'
    if (-not $fullAppBundle -and (Test-Path -LiteralPath $baselineResourcesDir)) {
      & robocopy.exe $baselineResourcesDir $stagedResourcesDir /E /XJ /MT:8 /R:2 /W:2 /NFL /NDL /NJH /NJS /NC /NS /XD 'resources.managed-failed' 'resources.managed-previous-*' | Out-Null
      if ($LASTEXITCODE -gt 7) {
        throw "Failed to stage existing Windows resources (robocopy $LASTEXITCODE); live installation unchanged. stage=$stagedResourcesDir"
      }
    }
    $appResourcesDir = $stagedResourcesDir
    $destPath = Join-Path $stagedResourcesDir (Split-Path -Leaf $liveDestPath)
    $appRuntimeRoot = Join-Path $stagedResourcesDir (Split-Path -Leaf $liveRuntimeRoot)
    $destUnpackedDistElectron = Join-Path $appRuntimeRoot (Split-Path -Leaf $liveDistElectron)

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

  $earlyRepairArchivePresent = -not [string]::IsNullOrWhiteSpace($repairTempPath) -and (Test-Path -LiteralPath $repairTempPath -PathType Leaf)
  $guestStepStartedAt = Get-Date
  if (-not $fullAppBundle) { Install-ManagedRootNodeModulesRepairPayload -RepairArchivePath $repairTempPath }
  Add-GuestTiming -Name 'apply-root-package-repair-before-delta-assert' -StartedAt $guestStepStartedAt -Details "present=$earlyRepairArchivePresent"

  $guestStepStartedAt = Get-Date
  if ($fullAppBundle) {
    $fullAppStageParent = Join-Path (Split-Path -Parent $appRoot) '.aglit-stage'
    if (Test-Path -LiteralPath $fullAppStageParent) {
      if ((Get-Item -LiteralPath $fullAppStageParent -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Full app staging parent cannot be a link.' }
    } else { New-Item -ItemType Directory -Path $fullAppStageParent -ErrorAction Stop | Out-Null }
    $completeAppPayloadRoot = Join-Path $fullAppStageParent ('F' + $transactionId)
    if (Test-Path -LiteralPath $completeAppPayloadRoot) { throw 'Complete Windows app stage already exists.' }
    # Validate archive paths before extracting; only our own bounded full bundle is accepted.
    $members = @(& tar.exe -tf $tempPath)
    if ($LASTEXITCODE -ne 0 -or $members.Count -gt 100000 -or $members.Count -eq 0) { throw 'Invalid complete Windows app archive.' }
    foreach ($member in $members) {
      if ($member -match '(^/|[\\:]|(^|/)\.\.(/|$))') { throw 'Unsafe complete Windows app archive path.' }
    }
    $details = @(& tar.exe -tvf $tempPath)
    if ($LASTEXITCODE -ne 0 -or $details.Count -ne $members.Count) { throw 'Unable to verify complete Windows archive entry types.' }
    foreach ($detail in $details) {
      if ($detail -cnotmatch '^[-d]' -or $detail -match ' link to | -> ') { throw 'Complete Windows archive cannot contain links or special entries.' }
    }
    New-Item -ItemType Directory -Path $completeAppPayloadRoot -ErrorAction Stop | Out-Null
    & tar.exe -xf $tempPath -C $completeAppPayloadRoot
    if ($LASTEXITCODE -ne 0) { throw 'Complete Windows app extraction failed; serving runtime preserved.' }
    $completeReceipt = Assert-ManagedCompleteWindowsAppPayload -Root $completeAppPayloadRoot -ExpectedReceiptSha256 $fullAppReceiptSha256
    # Full mode does not preserve or repair native modules from an older generation.
    Remove-Item -LiteralPath $stagedResourcesDir -Recurse -Force -ErrorAction Stop
    [IO.Directory]::Move((Join-Path $completeAppPayloadRoot 'resources'), $stagedResourcesDir)
    $destPath = Join-Path $stagedResourcesDir 'app.asar'
    $appRuntimeRoot = Join-Path $stagedResourcesDir 'app.asar.unpacked'
    $destUnpackedDistElectron = Join-Path $appRuntimeRoot 'dist-electron'
    Remove-Item -LiteralPath $tempPath -Force
  } elseif ($hostSourceIsDirectory) {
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
      Assert-ManagedWindowsRuntimeBaselineForDelta -IncomingDistElectron $incomingDistElectron
      Install-ManagedSupplementalResourcesPayload -PayloadRoot $tempPath

      if (-not [string]::IsNullOrWhiteSpace($incomingRuntimeRoot) -and (Test-Path -LiteralPath $incomingRuntimeRoot)) {
        Install-ManagedRuntimeRootPayload -IncomingRuntimeRoot $incomingRuntimeRoot
        if (
          -not [string]::IsNullOrWhiteSpace($incomingDistElectron) -and
          (Test-Path -LiteralPath $incomingDistElectron) -and
          ((Resolve-Path -LiteralPath $incomingDistElectron).Path -ne (Resolve-Path -LiteralPath (Join-Path $appRuntimeRoot 'dist-electron') -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Path -First 1))
        ) {
          Install-ManagedDistElectronPayload -IncomingDistElectron $incomingDistElectron
        }
      } else {
        Install-ManagedDistElectronPayload -IncomingDistElectron $incomingDistElectron
      }
      Remove-Item -LiteralPath $tempPath -Recurse -Force -ErrorAction SilentlyContinue
    } else {
      Install-ManagedFullResourcesPayload -PayloadRoot $tempPath
      Remove-Item -LiteralPath $tempPath -Recurse -Force -ErrorAction SilentlyContinue
    }
  } else {
    if ($unpackedRuntimeOnly) {
      $extractRoot = "$tempPath.extracted"
      if (Test-Path -LiteralPath $extractRoot) {
        Remove-Item -LiteralPath $extractRoot -Recurse -Force
      }
      if (-not (Test-Path -LiteralPath $tempPath -PathType Leaf)) {
        throw "Managed runtime archive was not present before extraction: $tempPath"
      }
      $archiveItem = Get-Item -LiteralPath $tempPath -Force
      if ($archiveItem.Length -le 0) {
        throw "Managed runtime archive is empty before extraction: $tempPath"
      }
      New-Item -ItemType Directory -Path $extractRoot -Force | Out-Null
      & tar.exe -xf $tempPath -C $extractRoot
      if ($LASTEXITCODE -ne 0) {
        $archiveStillExists = Test-Path -LiteralPath $tempPath -PathType Leaf
        $archiveLength = if ($archiveStillExists) { (Get-Item -LiteralPath $tempPath -Force).Length } else { 0 }
        throw "Failed to extract managed runtime archive: $tempPath existsAfterFailure=$archiveStillExists lengthAfterFailure=$archiveLength"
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
      Assert-ManagedWindowsRuntimeBaselineForDelta -IncomingDistElectron $incomingDistElectron
      Install-ManagedSupplementalResourcesPayload -PayloadRoot $extractRoot

      if (-not [string]::IsNullOrWhiteSpace($incomingRuntimeRoot) -and (Test-Path -LiteralPath $incomingRuntimeRoot)) {
        Install-ManagedRuntimeRootPayload -IncomingRuntimeRoot $incomingRuntimeRoot
        if (
          -not [string]::IsNullOrWhiteSpace($incomingDistElectron) -and
          (Test-Path -LiteralPath $incomingDistElectron) -and
          ((Resolve-Path -LiteralPath $incomingDistElectron).Path -ne (Resolve-Path -LiteralPath (Join-Path $appRuntimeRoot 'dist-electron') -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Path -First 1))
        ) {
          Install-ManagedDistElectronPayload -IncomingDistElectron $incomingDistElectron
        }
      } else {
        Install-ManagedDistElectronPayload -IncomingDistElectron $incomingDistElectron
      }
      Remove-Item -LiteralPath $extractRoot -Recurse -Force -ErrorAction SilentlyContinue
      Remove-Item -LiteralPath $tempPath -Force -ErrorAction SilentlyContinue
    } else {
      $tempLeafName = Split-Path -Leaf $tempPath
      if ($tempLeafName -like '*.tar*') {
        $extractRoot = "$tempPath.extracted"
        if (Test-Path -LiteralPath $extractRoot) {
          Remove-Item -LiteralPath $extractRoot -Recurse -Force
        }
        if (-not (Test-Path -LiteralPath $tempPath -PathType Leaf)) {
          throw "Managed resources archive was not present before extraction: $tempPath"
        }
        $archiveItem = Get-Item -LiteralPath $tempPath -Force
        if ($archiveItem.Length -le 0) {
          throw "Managed resources archive is empty before extraction: $tempPath"
        }
        New-Item -ItemType Directory -Path $extractRoot -Force | Out-Null
        & tar.exe -xf $tempPath -C $extractRoot
        if ($LASTEXITCODE -ne 0) {
          $archiveStillExists = Test-Path -LiteralPath $tempPath -PathType Leaf
          $archiveLength = if ($archiveStillExists) { (Get-Item -LiteralPath $tempPath -Force).Length } else { 0 }
          throw "Failed to extract managed resources archive: $tempPath existsAfterFailure=$archiveStillExists lengthAfterFailure=$archiveLength"
        }
        Install-ManagedFullResourcesPayload -PayloadRoot $extractRoot
        Remove-Item -LiteralPath $extractRoot -Recurse -Force -ErrorAction SilentlyContinue
        Remove-Item -LiteralPath $tempPath -Force -ErrorAction SilentlyContinue
      } else {
        Move-Item -LiteralPath $tempPath -Destination $destPath -Force
      }
    }
  }
  Add-GuestTiming -Name 'apply-payload' -StartedAt $guestStepStartedAt -Details "unpackedRuntimeOnly=$unpackedRuntimeOnly hostSourceIsDirectory=$hostSourceIsDirectory"

  $repairArchivePresent = -not [string]::IsNullOrWhiteSpace($repairTempPath) -and (Test-Path -LiteralPath $repairTempPath -PathType Leaf)
  $guestStepStartedAt = Get-Date
  if (-not $fullAppBundle) { Install-ManagedRootNodeModulesRepairPayload -RepairArchivePath $repairTempPath }
  Add-GuestTiming -Name 'apply-root-package-repair' -StartedAt $guestStepStartedAt -Details "present=$repairArchivePresent"

  $guestStepStartedAt = Get-Date
  $peerRuntimeRepairApplied = if ($fullAppBundle) { $false } else { Repair-ManagedWindowsRuntimeBaselineFromPeerInstall }
  Add-GuestTiming -Name 'repair-runtime-packages-from-peer-install' -StartedAt $guestStepStartedAt -Details "applied=$peerRuntimeRepairApplied"

  $guestStepStartedAt = Get-Date
  if (-not $fullAppBundle) { Copy-WindowsElectronRuntimePackagesToRootNodeModules }
  if ($fullAppBundle) {
    # This is a bounded Node-mode module probe, not an application launch. Use the
    # verified candidate's Electron ASAR loader, as the embedded desktop API does.
    $packedWsProbe = @'
const path = require('node:path');
const fs = require('original-fs');
const archive = process.env.AGLIT_READINESS_APP_ASAR;
if (!path.isAbsolute(archive || '') || !fs.statSync(archive).isFile()) throw new Error('Invalid candidate ASAR');
const ws = require(path.join(archive, 'node_modules', 'ws'));
if (typeof ws.WebSocket !== 'function' || typeof ws.WebSocketServer !== 'function') throw new Error('Candidate WebSocket exports unavailable');
console.log('AGLIT_PACKED_WS_READY');
'@
    Invoke-ManagedWindowsReadinessProbe `
      -RuntimeRoot '' `
      -ProbeExecutable (Join-Path $completeAppPayloadRoot $completeReceipt.executable) `
      -ProbeScript $packedWsProbe `
      -ProbeEnvironment @{ ELECTRON_RUN_AS_NODE = '1'; AGLIT_READINESS_APP_ASAR = $destPath } `
      -SuccessMarker 'AGLIT_PACKED_WS_READY' `
      -Context 'immutable Windows ASAR WebSocket module'
    $fullAppAsarWebSocketVerified = $true
  }
  Ensure-WindowsElectronRuntimeNodeModules -NodeModulesRoot (Join-Path $appRuntimeRoot 'node_modules') -Context 'app.asar.unpacked root after runtime package mirror'
  Add-GuestTiming -Name 'mirror-windows-runtime-packages-to-root' -StartedAt $guestStepStartedAt

  $guestStepStartedAt = Get-Date
  Ensure-WindowsRuntimeExecutable -RuntimeRoot (Join-Path $destUnpackedDistElectron 'runtime') -Context 'staged app runtime'
  Ensure-WindowsRuntimeNodeModules -NodeModulesRoot (Join-Path $appRuntimeRoot 'node_modules') -Context 'staged app runtime'
  $installedElectronRuntimeNodeModules = Join-Path $destUnpackedDistElectron 'runtime\node_modules'
  $installedRootNodeModules = Join-Path $appRuntimeRoot 'node_modules'
  $installedRuntimePackageJson = Join-Path $appRuntimeRoot 'package.json'
  # Standard Electron bundles keep the application manifest inside app.asar.
  # Only the legacy unpacked/delta layout requires an additional root manifest.
  if (-not $fullAppBundle -and -not (Test-Path -LiteralPath $installedRuntimePackageJson -PathType Leaf)) {
    throw "Managed Windows app.asar.unpacked root package.json is missing in the installed app: $installedRuntimePackageJson"
  }
  if (
    -not (Test-WindowsElectronRuntimeNodeModules -NodeModulesRoot $installedElectronRuntimeNodeModules) -and
    -not (Test-WindowsElectronRuntimeNodeModules -NodeModulesRoot $installedRootNodeModules)
  ) {
    $runtimeMissing = @(Get-WindowsElectronRuntimeMissingChecks -NodeModulesRoot $installedElectronRuntimeNodeModules)
    $rootMissing = @(Get-WindowsElectronRuntimeMissingChecks -NodeModulesRoot $installedRootNodeModules)
    throw (
      "Managed Windows Electron runtime node_modules is incomplete in the installed app. " +
      "Missing in dist-electron runtime node_modules: $($runtimeMissing -join ', '); " +
      "missing in app.asar.unpacked root node_modules: $($rootMissing -join ', ')"
    )
  }
  Assert-ManagedWindowsNativeIoReadiness -RuntimeRoot (Join-Path $destUnpackedDistElectron 'runtime') -NodeModulesRoot $installedRootNodeModules
  Assert-ManagedWindowsInputHelperReadiness -DistElectronRoot $destUnpackedDistElectron
  Add-GuestTiming -Name 'validate-installed-runtime' -StartedAt $guestStepStartedAt

    if ($useGenerationPromotion) {
      $generationId = 'deploy-' + (Get-Date -Format 'yyyyMMdd-HHmmss') + '-' + $transactionId.Substring(0, 8)
      $generationStage = Join-Path $appRoot ('.aglit-deploys\' + $generationId + '.stage')
      New-Item -ItemType Directory -Path $generationStage -ErrorAction Stop | Out-Null
      $excludedResources = @((Join-Path $generationBaselineRoot 'resources'), $liveResourcesDir, $stagedResourcesDir, (Join-Path $appRoot '.aglit-deploys')) + @($previousResourcesToRetire)
      # Legacy provider homes and Git metadata belong to the baseline/user-data root,
      # never to a disposable application generation.
      $excludedResources += @('.codex', '.codex-home', 'codex-home', 'codex-proxy-home', '.git') | ForEach-Object { Join-Path $generationBaselineRoot $_ }
      $outerBundleRoot = if ($fullAppBundle) { $completeAppPayloadRoot } else { $generationBaselineRoot }
      & robocopy.exe $outerBundleRoot $generationStage /E /XJ /MT:8 /R:2 /W:2 /NFL /NDL /NJH /NJS /NC /NS /XD $excludedResources /XF "$liveResourcesDir.managed-install.lock" 'managed-full-windows-app.json' | Out-Null
      if ($LASTEXITCODE -gt 7) { throw "Failed to stage the Windows executable and DLLs (robocopy $LASTEXITCODE); serving runtime preserved." }
      [System.IO.Directory]::Move($stagedResourcesDir, (Join-Path $generationStage 'resources'))
      if ($fullAppBundle) {
        # Extraction can retain the provisioning account's ACLs. Grant only the
        # interactive runtime user read/execute access to this private candidate.
        & icacls.exe $generationStage /grant "${runtimeUserName}:(OI)(CI)(RX)" /T /C /Q | Out-Null
        if ($LASTEXITCODE -ne 0) { throw 'Failed to grant runtime access to the complete Windows candidate.' }
        foreach ($file in $completeReceipt.files) {
          if ($file.path.StartsWith('resources/', [StringComparison]::OrdinalIgnoreCase)) { continue }
          $copied = Get-Item -LiteralPath (Join-Path $generationStage $file.path) -ErrorAction Stop
          if ($copied.Length -ne $file.size -or
              (Get-FileHash -LiteralPath $copied.FullName -Algorithm SHA256).Hash -ine $file.sha256) {
            throw 'Staged Windows native shell does not match the incoming full bundle; serving runtime preserved.'
          }
        }
        Remove-Item -LiteralPath $completeAppPayloadRoot -Recurse -Force -ErrorAction Stop
        $completeAppPayloadRoot = $null
      }
      $candidateExe = Join-Path $generationStage $(if ($fullAppBundle) { $completeReceipt.executable } else { Split-Path -Leaf $exePath })
      $candidateBuildPath = Join-Path $generationStage 'resources\app.asar.unpacked\dist-electron\desktop-app\build-info.json'
      $candidateBuild = Get-Content -LiteralPath $candidateBuildPath -Raw | ConvertFrom-Json
      if ([string]$candidateBuild.supervisorFingerprint -cne [string]$supervisorStatus.supervisor.process.buildInfo.supervisorFingerprint) {
        # Promotion consumes its exact <generationId>.stage source by rename.
        # Controller candidates need a separate fixed root before adoption or
        # maintenance; promotion must never move or reap owner resources.
        $controllerRoot = Join-Path $appRoot ('.aglit-deploys\controllers\' + $generationId)
        New-Item -ItemType Directory -Path (Split-Path -Parent $controllerRoot) -Force | Out-Null
        if (Test-Path -LiteralPath $controllerRoot) { throw 'Refusing to replace an existing immutable Windows controller bundle.' }
        [IO.Directory]::Move($generationStage, $controllerRoot)
        $candidateExe = Join-Path $controllerRoot (Split-Path -Leaf $exePath)
      }
      $supervisorStatus = Refresh-ManagedWindowsIdleController -CandidateExe $candidateExe -CandidateBuild $candidateBuild -Expected $supervisorStatus -Headers $sdkHeaders
      $sdkConfig = Get-Content -LiteralPath $sdkConfigPath -Raw | ConvertFrom-Json
      $sdkHeaders = @{ 'x-aglit-sdk-authorization' = [string]$sdkConfig.token }
      $after = Invoke-ManagedWindowsGenerationPromotion -CandidateExe $candidateExe -GenerationId $generationId -ExpectedBuild $candidateBuild -ExpectedSupervisorPid $supervisorStatus.supervisor.process.pid -Headers $sdkHeaders
      $active = $after.supervisor.generations.($generationId)
      $installResultJson = [ordered]@{
        status='ok'; healthReady=$true; mode='generation-promotion'; generationId=$generationId
        supervisorPid=$after.supervisor.process.pid; appExe=$active.appPath
        deploymentCompletion=$after.deploymentCompletion; deployServing=$active.deployServing
        deployCleanup=$active.deployCleanup
        runtimeUserName=$runtimeUserName; runtimeProfileRoot=$runtimeProfileRoot
      } | ConvertTo-Json -Depth 6 -Compress
      # This branch returns before legacy resource retirement. Run immutable
      # bundle cleanup here, only after the exact new generation is healthy.
      try {
        $cleanup = & ([scriptblock]::Create([string]$payload.deploymentCleanupScript)) -AppRoot $appRoot -SdkConfigPath $sdkConfigPath -RollbackAppPaths $cleanupRollbackAppPaths -ObservedBefore $cleanupObservedBefore -ResourcesInstallLock $resourcesInstallLock -NativeInspectionScript ([string]$payload.deploymentNativeInspectionScript)
        Write-Output ("Managed Windows deployment cleanup: " + $cleanup)
      } catch {
        Write-Warning ("Managed Windows deployment cleanup deferred; serving runtime preserved: " + $_.Exception.Message)
      }
      Invoke-ManagedStagingRetention
      Set-Content -LiteralPath $resultPath -Value $installResultJson -Encoding UTF8
      'managed-install-result-written'
      return
    }

    if ($fullAppBundle) {
      if ($freshInstall) {
        if (Test-Path -LiteralPath $exePath) { throw 'Fresh app executable appeared concurrently; installation refused.' }
        & robocopy.exe $completeAppPayloadRoot $appRoot /E /XJ /R:2 /W:2 /NFL /NDL /NJH /NJS /NC /NS /XD (Join-Path $completeAppPayloadRoot 'resources') /XF 'managed-full-windows-app.json' | Out-Null
        if ($LASTEXITCODE -gt 7) { throw 'First-install native shell copy failed.' }
      }
      # A cold full-bundle launch cannot silently retain an older Electron shell.
      foreach ($file in $completeReceipt.files) {
        if ($file.path.StartsWith('resources/', [StringComparison]::OrdinalIgnoreCase)) { continue }
        $native = Get-Item -LiteralPath (Join-Path $appRoot $file.path) -ErrorAction Stop
        if ($native.Length -ne $file.size -or (Get-FileHash -LiteralPath $native.FullName -Algorithm SHA256).Hash -ine $file.sha256) {
          throw 'Cold Windows native shell does not match the reviewed full installer.'
        }
      }
      if ($freshInstall) {
        Remove-Item -LiteralPath $completeAppPayloadRoot -Recurse -Force -ErrorAction Stop
        $completeAppPayloadRoot = $null
      }
    }

    # Validation above must finish before the first live-path mutation. Keep the
    # complete previous resources for recovery; never recursively remove them here.
    $previousResourcesMoved = $false
    $runtimeStoppedForPublish = $false
    try {
      Stop-ManagedAglitRuntime
      $runtimeStoppedForPublish = $true
      if (Test-Path -LiteralPath $liveResourcesDir) {
        [System.IO.Directory]::Move($liveResourcesDir, $previousResourcesDir)
        $previousResourcesMoved = $true
      }
      [System.IO.Directory]::Move($stagedResourcesDir, $liveResourcesDir)
      $resourcesPublished = $true
    } catch {
      $publishError = $_
      if ($previousResourcesMoved) {
        try {
          [System.IO.Directory]::Move($previousResourcesDir, $liveResourcesDir)
        } catch {
          throw "Windows resources publish failed and automatic restore failed. Previous installation remains at $previousResourcesDir; stage=$stagedResourcesDir. Restore error: $($_.Exception.Message). Publish error: $($publishError.Exception.Message)"
        }
      }
      if ($runtimeStoppedForPublish) {
        try {
          Enable-ScheduledTask -TaskName 'Aglit AI Prod Startup' -ErrorAction Stop | Out-Null
          Start-ScheduledTask -TaskName 'Aglit AI Prod Startup' -ErrorAction Stop
          Publish-ManagedWindowsLegacySdkEndpoint -RuntimeRoot (Join-Path $liveResourcesDir 'app.asar.unpacked\dist-electron\runtime') -NodeModulesRoot (Join-Path $liveResourcesDir 'app.asar.unpacked\node_modules') -UserDataRoot $runtimeUserDataRoot
        } catch {
          throw "Windows resources restored but baseline restart failed: $($_.Exception.Message). Publish error: $($publishError.Exception.Message)"
        }
      }
      throw "Windows resources switch failed; previous installation preserved. stage=$stagedResourcesDir. $($publishError.Exception.Message)"
    }
    Write-Output "Managed Windows resources validated and switched; previous resources retained at $previousResourcesDir"
  } finally {
    $appResourcesDir = $liveResourcesDir
    $destPath = $liveDestPath
    $appRuntimeRoot = $liveRuntimeRoot
    $destUnpackedDistElectron = $liveDistElectron
    # Retain exclusive ownership through runtime readiness and any rollback.
    if (-not $resourcesPublished) { $resourcesInstallLock.Dispose() }
  }

  $guestStepStartedAt = Get-Date
  Grant-RuntimeAppAccess -RootPath $appRoot -UserName $runtimeUserName -CriticalPaths @(
    $exePath,
    $destPath,
    $appResourcesDir,
    $appRuntimeRoot,
    (Join-Path $appRuntimeRoot 'dist-electron'),
    (Join-Path $appRuntimeRoot 'node_modules'),
    (Join-Path $appResourcesDir 'workspaces')
  )
  Add-GuestTiming -Name 'grant-runtime-app-access' -StartedAt $guestStepStartedAt
  if ($freshInstall) { Install-ManagedCodexProxy }


  $guestStepStartedAt = Get-Date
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
$env:AGLIT_USER_DATA_PATH = '__USER_DATA_PATH__'
$stdout = "__STDOUT__"
$stderr = "__STDERR__"
$managedDeviceId = "__MANAGED_DEVICE_ID__"
$managedDeviceName = "__MANAGED_DEVICE_NAME__"
$managedWorkspaceIds = "__MANAGED_WORKSPACE_IDS__"
$emailTaskTriggersEnabled = "__EMAIL_TASK_TRIGGERS_ENABLED__"
function Get-AglitManagedAffinityMask {
  $rawMask = [Environment]::GetEnvironmentVariable('AGLIT_MANAGED_APP_AFFINITY_MASK', 'Machine')
  if ([string]::IsNullOrWhiteSpace($rawMask)) {
    $rawMask = [Environment]::GetEnvironmentVariable('AGLIT_MANAGED_APP_AFFINITY_MASK', 'User')
  }
  if ([string]::IsNullOrWhiteSpace($rawMask)) {
    $rawMask = [Environment]::GetEnvironmentVariable('AGLIT_MANAGED_APP_AFFINITY_MASK', 'Process')
  }
  if (-not [string]::IsNullOrWhiteSpace($rawMask)) {
    try {
      if ($rawMask.Trim().StartsWith('0x')) {
        return [Int64]::Parse($rawMask.Trim().Substring(2), [Globalization.NumberStyles]::HexNumber)
      }
      return [Int64]$rawMask.Trim()
    } catch {
      Add-Content -Path $log -Value ("affinity-mask-parse-error=" + $_.Exception.Message)
    }
  }

  $rawCpu = [Environment]::GetEnvironmentVariable('AGLIT_MANAGED_APP_CPU', 'Machine')
  if ([string]::IsNullOrWhiteSpace($rawCpu)) {
    $rawCpu = [Environment]::GetEnvironmentVariable('AGLIT_MANAGED_APP_CPU', 'User')
  }
  if ([string]::IsNullOrWhiteSpace($rawCpu)) {
    $rawCpu = [Environment]::GetEnvironmentVariable('AGLIT_MANAGED_APP_CPU', 'Process')
  }
  if ([string]::IsNullOrWhiteSpace($rawCpu)) {
    return 0
  }
  $cpuCount = [Math]::Max(1, [Environment]::ProcessorCount)
  $cpuIndex = $cpuCount - 1
  try {
    $candidate = [Int32]$rawCpu.Trim()
    if ($candidate -ge 0 -and $candidate -lt 63) {
      $cpuIndex = [Math]::Min($candidate, $cpuCount - 1)
    }
  } catch {
    Add-Content -Path $log -Value ("affinity-cpu-parse-error=" + $_.Exception.Message)
  }
  if ($cpuIndex -ge 63) {
    $cpuIndex = 62
  }
  return ([Int64]1 -shl $cpuIndex)
}
function Set-AglitManagedProcessPolicy {
  param(
    [System.Diagnostics.Process]$Process,
    [string]$Label
  )
  if ($null -eq $Process) {
    return
  }
  try {
    # Elevated app priority can starve installers and browser helpers under load.
    $Process.PriorityClass = [System.Diagnostics.ProcessPriorityClass]::Normal
    Add-Content -Path $log -Value ("priority-$Label=" + $Process.Id + ":Normal")
  } catch {
    Add-Content -Path $log -Value ("priority-$Label-error=" + $Process.Id + ":" + $_.Exception.Message)
  }
  try {
    $mask = Get-AglitManagedAffinityMask
    if ($mask -gt 0) {
      $Process.ProcessorAffinity = [IntPtr]$mask
      Add-Content -Path $log -Value ("affinity-$Label=" + $Process.Id + ":0x" + $mask.ToString('x'))
    }
  } catch {
    Add-Content -Path $log -Value ("affinity-$Label-error=" + $Process.Id + ":" + $_.Exception.Message)
  }
}
function Test-AglitManagedSupervisorProcess {
  param($Process, [string]$Executable)
  if ($Process.Name -ine 'Aglit AI.exe') { return $false }
  $command = [string]$Process.CommandLine
  # Electron renderers share the executable but cannot own the supervisor ports.
  if ($command -notmatch '(?:^|\s)--aglit-runtime-supervisor(?:\s|$)' -or
      $command -match '(?:^|\s)--type=') { return $false }
  if ([string]$Process.ExecutablePath -ieq $Executable) { return $true }
  $quotedExecutable = '^\s*"?' + [regex]::Escape($Executable) + '"?(?:\s|$)'
  return $command -imatch $quotedExecutable
}
Add-Content -Path $log -Value ("exe-exists=" + (Test-Path -LiteralPath $exe))
Add-Content -Path $log -Value ("wd-exists=" + (Test-Path -LiteralPath $wd))
try {
  $mutex = New-Object System.Threading.Mutex($false, 'Global\AglitAIProdManagedStartup')
  if (-not $mutex.WaitOne(0)) {
    Add-Content -Path $log -Value "watchdog=already-running"
    exit 0
  }
  try {
    while ($true) {
      $existing = Get-CimInstance Win32_Process -ErrorAction SilentlyContinue |
        Where-Object { Test-AglitManagedSupervisorProcess -Process $_ -Executable $exe } |
        Select-Object -First 1
      if ($null -ne $existing) {
        Add-Content -Path $log -Value ("watching-existing-pid=" + $existing.ProcessId)
        Wait-Process -Id $existing.ProcessId -ErrorAction SilentlyContinue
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
      $managedWorkspaceIdsCmd = if (-not [string]::IsNullOrWhiteSpace($managedWorkspaceIds)) {
        "set `"AGLIT_MANAGED_WORKSPACE_IDS=$managedWorkspaceIds`" && "
      } else {
        ''
      }
      $webRtcFanoutCmd = ''
      if (-not [string]::IsNullOrWhiteSpace($env:AGLIT_WEBRTC_MEDIA_FANOUT)) {
        $webRtcFanoutCmd += "set `"AGLIT_WEBRTC_MEDIA_FANOUT=$env:AGLIT_WEBRTC_MEDIA_FANOUT`" && "
      }
      if (-not [string]::IsNullOrWhiteSpace($env:AGLIT_CLOUDFLARE_STREAM_WEBRTC_PUBLISH_URL)) {
        $webRtcFanoutCmd += "set `"AGLIT_CLOUDFLARE_STREAM_WEBRTC_PUBLISH_URL=$env:AGLIT_CLOUDFLARE_STREAM_WEBRTC_PUBLISH_URL`" && "
      }
      if (-not [string]::IsNullOrWhiteSpace($env:AGLIT_CLOUDFLARE_STREAM_WEBRTC_PLAYBACK_URL)) {
        $webRtcFanoutCmd += "set `"AGLIT_CLOUDFLARE_STREAM_WEBRTC_PLAYBACK_URL=$env:AGLIT_CLOUDFLARE_STREAM_WEBRTC_PLAYBACK_URL`" && "
      }
      # Preserved child processes can retain Windows stdout handles across app restarts.
      # Each launch owns new log files instead of reopening or deleting those handles.
      $launchLogId = [Guid]::NewGuid().ToString('N')
      $launchStdout = "$stdout.$launchLogId"
      $launchStderr = "$stderr.$launchLogId"
      Add-Content -Path $log -Value ("stdoutPath=" + $launchStdout)
      Add-Content -Path $log -Value ("stderrPath=" + $launchStderr)
      # The watchdog survives deployments. Reload persisted pause settings for
      # every launch rather than inheriting its original environment forever.
      foreach ($pauseSetting in @('AGLIT_DISABLE_TASK_SCHEDULER', 'AGLIT_DISABLE_TASK_RESUMPTION', 'AGLIT_DISABLE_EVALUATION_PUBLISHER', 'AGLIT_DISABLE_WORKSPACE_START_STREAM_HEARTBEAT')) {
        $pauseValue = [Environment]::GetEnvironmentVariable($pauseSetting, 'User')
        if ($pauseValue -eq '1') {
          [Environment]::SetEnvironmentVariable($pauseSetting, '1', 'Process')
        } elseif ($pauseValue -eq '0') {
          [Environment]::SetEnvironmentVariable($pauseSetting, '0', 'Process')
        }
      }
      $cmdLine = "set `"NODE_ENV=production`" && set `"AGLIT_RUNTIME_MODE=production`" && set `"AGLIT_IS_PACKAGED=1`" && set `"AGLIT_MANAGED_DEVICE=1`" && set `"AGLIT_EMAIL_TASK_TRIGGERS_ENABLED=$emailTaskTriggersEnabled`" && set `"AGLIT_DISABLE_BACKGROUND_THROTTLING=1`" && set `"AGLIT_REMOTE_ACCESS_TUNNEL_DIAGNOSTICS=1`" && set `"AGLIT_SKIP_STARTUP_RUNTIME_ENSURE=1`" && set `"ELECTRON_ENABLE_LOGGING=1`" && set `"ELECTRON_ENABLE_STACK_DUMPING=1`" && ${managedDeviceIdCmd}${managedDeviceNameCmd}${managedWorkspaceIdsCmd}${webRtcFanoutCmd}`"$exe`" --aglit-runtime-supervisor --enable-logging --v=1 1>`"$launchStdout`" 2>`"$launchStderr`""
      $p = Start-Process -FilePath 'cmd.exe' -ArgumentList '/d', '/c', $cmdLine -WorkingDirectory $wd -PassThru
      Add-Content -Path $log -Value ("pid=" + $p.Id)
      Set-AglitManagedProcessPolicy -Process $p -Label 'cmd'
      Start-Sleep -Seconds 3
      try {
        Get-CimInstance Win32_Process |
          Where-Object {
            $_.Name -eq 'Aglit AI.exe' -and (
              $_.ExecutablePath -eq $exe -or
              (-not [string]::IsNullOrWhiteSpace($_.CommandLine) -and $_.CommandLine -like "*$exe*")
            )
          } |
          ForEach-Object {
            try {
              $child = Get-Process -Id $_.ProcessId -ErrorAction Stop
              Set-AglitManagedProcessPolicy -Process $child -Label 'app'
            } catch {
              Add-Content -Path $log -Value ("process-policy-app-error=" + $_.ProcessId + ":" + $_.Exception.Message)
            }
          }
      } catch {
        Add-Content -Path $log -Value ("priority-scan-error=" + $_.Exception.Message)
      }
      Start-Sleep -Seconds 12
      try {
        Get-CimInstance Win32_Process |
          Where-Object {
            $_.Name -eq 'Aglit AI.exe' -and (
              $_.ExecutablePath -eq $exe -or
              (-not [string]::IsNullOrWhiteSpace($_.CommandLine) -and $_.CommandLine -like "*$exe*")
            )
          } |
          ForEach-Object {
            try {
              $child = Get-Process -Id $_.ProcessId -ErrorAction Stop
              Set-AglitManagedProcessPolicy -Process $child -Label 'app-rescan'
            } catch {
              Add-Content -Path $log -Value ("process-policy-app-rescan-error=" + $_.ProcessId + ":" + $_.Exception.Message)
            }
          }
      } catch {
        Add-Content -Path $log -Value ("priority-rescan-error=" + $_.Exception.Message)
      }
      $p.Refresh()
      Add-Content -Path $log -Value ("hasExited=" + $p.HasExited)
      if ($p.HasExited) {
        Add-Content -Path $log -Value ("exitCode=" + $p.ExitCode)
        Start-Sleep -Seconds 5
        continue
      }
      try {
        Get-NetTCPConnection -LocalPort 49117,49118,49119 -State Listen -ErrorAction SilentlyContinue | ForEach-Object {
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
  $startupPowerShell = $startupPowerShell.Replace('__USER_DATA_PATH__', $runtimeUserDataRoot.Replace("'", "''"))
  $startupStdoutPath = Join-Path $runtimeProfileRoot 'aglit-startup-stdout.log'
  $startupStderrPath = Join-Path $runtimeProfileRoot 'aglit-startup-stderr.log'
  $startupPowerShell = $startupPowerShell.Replace('__STDOUT__', $startupStdoutPath.Replace("'", "''"))
  $startupPowerShell = $startupPowerShell.Replace('__STDERR__', $startupStderrPath.Replace("'", "''"))
  $managedDeviceIdForStartup = if ($null -ne $managedDeviceId) { $managedDeviceId } else { '' }
  $managedDeviceNameForStartup = if ($null -ne $managedDeviceName) { $managedDeviceName } else { '' }
  $managedWorkspaceIdsForStartup = if ($null -ne $managedWorkspaceIds) { $managedWorkspaceIds } else { '' }
  $startupPowerShell = $startupPowerShell.Replace('__MANAGED_DEVICE_ID__', $managedDeviceIdForStartup.Replace("'", "''"))
  $startupPowerShell = $startupPowerShell.Replace('__MANAGED_DEVICE_NAME__', $managedDeviceNameForStartup.Replace("'", "''"))
  $startupPowerShell = $startupPowerShell.Replace('__MANAGED_WORKSPACE_IDS__', $managedWorkspaceIdsForStartup.Replace("'", "''"))
  $startupPowerShell = $startupPowerShell.Replace('__EMAIL_TASK_TRIGGERS_ENABLED__', $emailTaskTriggersEnabled)
  Set-Content -LiteralPath $startupRunnerPath -Value $startupPowerShell -Encoding UTF8
  $startupScript = @"
@echo off
>> "$startupLogPath" echo ===== boot %DATE% %TIME% =====
powershell -NoProfile -ExecutionPolicy Bypass -File "$startupRunnerPath"
"@
  Set-Content -LiteralPath $startupScriptPath -Value $startupScript -Encoding ASCII
  foreach ($launchPath in @($exePath, $startupRunnerPath, $startupScriptPath)) {
    try {
      if (Test-Path -LiteralPath $launchPath) {
        Unblock-File -LiteralPath $launchPath -ErrorAction SilentlyContinue
      }
    } catch {}
  }
  $scheduledTaskName = 'Aglit AI Prod Startup'
  $scheduledTaskAction = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -ExecutionPolicy Bypass -File `"$startupRunnerPath`""
  $scheduledTaskLogonTrigger = New-ScheduledTaskTrigger -AtLogOn -User $runtimeUserName
  $scheduledTaskWatchdogTrigger = New-ScheduledTaskTrigger -Once -At ((Get-Date).AddMinutes(1)) -RepetitionInterval (New-TimeSpan -Minutes 1) -RepetitionDuration (New-TimeSpan -Days 3650)
  # Elevated Electron can fail Windows Graphics Capture with E_ACCESSDENIED.
  $scheduledTaskPrincipal = New-ScheduledTaskPrincipal -UserId $runtimeUserName -LogonType Interactive -RunLevel Limited
  $scheduledTaskSettings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1)
  Register-ScheduledTask -TaskName $scheduledTaskName -Action $scheduledTaskAction -Trigger @($scheduledTaskLogonTrigger, $scheduledTaskWatchdogTrigger) -Principal $scheduledTaskPrincipal -Settings $scheduledTaskSettings -Force | Out-Null
  $desktopPrincipal = (Get-ScheduledTask -TaskName $scheduledTaskName -ErrorAction Stop).Principal
  if ([string]$desktopPrincipal.RunLevel -ne 'Limited' -or [string]$desktopPrincipal.LogonType -ne 'Interactive') {
    throw 'Desktop startup must use a Limited interactive user token; elevation can deny Windows Graphics Capture.'
  }
  $bridgePath = Join-Path $startupDir 'Bridge To User.cmd'
  if (Test-Path -LiteralPath $bridgePath) {
    Remove-Item -LiteralPath $bridgePath -Force
  }

  # Winlogon supports an LSA secret. Never put the password in a readable
  # registry value or a native process command line, and preserve the existing
  # account password already validated by the provisioning transport.
  if (-not ('AglitManaged.AutologonSecret' -as [type])) {
    Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
namespace AglitManaged {
  public static class AutologonSecret {
    [StructLayout(LayoutKind.Sequential)]
    private struct UnicodeString { public ushort Length, MaximumLength; public IntPtr Buffer; }
    [StructLayout(LayoutKind.Sequential)]
    private struct ObjectAttributes {
      public uint Length; public IntPtr RootDirectory, ObjectName;
      public uint Attributes; public IntPtr SecurityDescriptor, SecurityQualityOfService;
    }
    [DllImport("advapi32.dll")]
    private static extern uint LsaOpenPolicy(IntPtr system, ref ObjectAttributes attributes, uint access, out IntPtr handle);
    [DllImport("advapi32.dll")]
    private static extern uint LsaStorePrivateData(IntPtr handle, ref UnicodeString name, ref UnicodeString data);
    [DllImport("advapi32.dll")]
    private static extern uint LsaRetrievePrivateData(IntPtr handle, ref UnicodeString name, out IntPtr data);
    [DllImport("advapi32.dll")]
    private static extern uint LsaFreeMemory(IntPtr data);
    [DllImport("advapi32.dll")]
    private static extern uint LsaNtStatusToWinError(uint status);
    [DllImport("advapi32.dll")]
    private static extern uint LsaClose(IntPtr handle);
    private static UnicodeString Allocate(string value) {
      if (value == null || value.Length > 32766) throw new ArgumentException("Invalid secret length");
      return new UnicodeString {
        Length = checked((ushort)(value.Length * 2)),
        MaximumLength = checked((ushort)((value.Length + 1) * 2)),
        Buffer = Marshal.StringToHGlobalUni(value)
      };
    }
    private static void Check(uint status) {
      if (status != 0) throw new Win32Exception((int)LsaNtStatusToWinError(status));
    }
    public static void Store(string password) {
      if (String.IsNullOrEmpty(password)) throw new ArgumentException("Autologon credential required");
      IntPtr policy = IntPtr.Zero, stored = IntPtr.Zero;
      UnicodeString name = new UnicodeString(), data = new UnicodeString();
      try {
        name = Allocate("DefaultPassword"); data = Allocate(password);
        ObjectAttributes attributes = new ObjectAttributes();
        attributes.Length = (uint)Marshal.SizeOf(typeof(ObjectAttributes));
        Check(LsaOpenPolicy(IntPtr.Zero, ref attributes, 0x24, out policy));
        Check(LsaStorePrivateData(policy, ref name, ref data));
        Check(LsaRetrievePrivateData(policy, ref name, out stored));
        UnicodeString actual = (UnicodeString)Marshal.PtrToStructure(stored, typeof(UnicodeString));
        if (!String.Equals(Marshal.PtrToStringUni(actual.Buffer, actual.Length / 2), password, StringComparison.Ordinal))
          throw new InvalidOperationException("Autologon secret verification failed");
      } finally {
        if (stored != IntPtr.Zero) LsaFreeMemory(stored);
        if (policy != IntPtr.Zero) LsaClose(policy);
        if (data.Buffer != IntPtr.Zero) Marshal.ZeroFreeGlobalAllocUnicode(data.Buffer);
        if (name.Buffer != IntPtr.Zero) Marshal.FreeHGlobal(name.Buffer);
      }
    }
  }
}
'@
  }
  [AglitManaged.AutologonSecret]::Store($guestPassword)
  $winlogonKey = 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon'
  Remove-ItemProperty -Path $winlogonKey -Name 'DefaultPassword' -ErrorAction SilentlyContinue
  if ((Get-ItemProperty -Path $winlogonKey).PSObject.Properties.Name -contains 'DefaultPassword') {
    throw 'Plaintext Winlogon password remains; refusing automatic logon'
  }
  New-ItemProperty -Path $winlogonKey -Name 'AutoAdminLogon' -PropertyType String -Value '1' -Force | Out-Null
  # Unattended first boot sets a one-shot count. Persistent managed login must
  # not inherit that exhausted count, which can disable login on the next boot.
  Remove-ItemProperty -Path $winlogonKey -Name 'AutoLogonCount' -ErrorAction SilentlyContinue
  if ((Get-ItemProperty -Path $winlogonKey).PSObject.Properties.Name -contains 'AutoLogonCount') {
    throw 'One-shot automatic logon count remains'
  }
  New-ItemProperty -Path $winlogonKey -Name 'DefaultUserName' -PropertyType String -Value $runtimeUserName -Force | Out-Null
  New-ItemProperty -Path $winlogonKey -Name 'DefaultDomainName' -PropertyType String -Value $env:COMPUTERNAME -Force | Out-Null
  New-ItemProperty -Path $winlogonKey -Name 'LastUsedUsername' -PropertyType String -Value $runtimeUserName -Force | Out-Null
  Add-GuestTiming -Name 'write-startup-configuration' -StartedAt $guestStepStartedAt

  $guestStepStartedAt = Get-Date
  Enable-ScheduledTask -TaskName $scheduledTaskName -ErrorAction Stop | Out-Null
  Start-ScheduledTask -TaskName $scheduledTaskName
  $launchProcess = $null
  $launchDeadline = (Get-Date).AddSeconds([Math]::Max(10, $launchWaitSeconds))
  do {
    $launchCimProcess = Get-CimInstance Win32_Process -ErrorAction SilentlyContinue |
      Where-Object {
        $_.Name -eq 'Aglit AI.exe' -and (
          $_.ExecutablePath -eq $exePath -or
          (-not [string]::IsNullOrWhiteSpace($_.CommandLine) -and $_.CommandLine -like "*$exePath*")
        )
      } |
      Sort-Object CreationDate -Descending |
      Select-Object -First 1
    $launchProcess = if ($launchCimProcess) {
      Get-Process -Id $launchCimProcess.ProcessId -ErrorAction SilentlyContinue
    } else {
      $null
    }
    if ($launchProcess) {
      break
    }
    Start-Sleep -Seconds 1
  } while ((Get-Date) -lt $launchDeadline)
  $latestStartupStdout = Get-ChildItem -LiteralPath $runtimeProfileRoot -Filter 'aglit-startup-stdout.log.*' -File -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending | Select-Object -First 1
  $latestStartupStderr = Get-ChildItem -LiteralPath $runtimeProfileRoot -Filter 'aglit-startup-stderr.log.*' -File -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending | Select-Object -First 1
  if ($latestStartupStdout) { $startupStdoutPath = $latestStartupStdout.FullName }
  if ($latestStartupStderr) { $startupStderrPath = $latestStartupStderr.FullName }
  Add-GuestTiming -Name 'start-scheduled-task-and-find-process' -StartedAt $guestStepStartedAt -Details "pid=$(if ($launchProcess) { $launchProcess.Id } else { 'none' })"
  $explorerSessionIds = @(
    Get-Process -Name explorer -ErrorAction SilentlyContinue |
      Select-Object -ExpandProperty SessionId
  )
  $launchSessionId = if ($launchProcess) { [int]$launchProcess.SessionId } else { $null }
  $activeConsoleUserName = $null
  $activeConsoleSessionId = $null
  $activeConsoleState = $null
  try {
    $quserOutput = (& quser 2>$null) -join "`n"
    foreach ($line in ($quserOutput -split "`r?`n")) {
      $normalizedLine = $line.TrimStart('>').Trim()
      if ($normalizedLine -match '^(\S+)\s+console\s+(\d+)\s+(\S+)\b') {
        $activeConsoleUserName = $Matches[1]
        $activeConsoleSessionId = [int]$Matches[2]
        $activeConsoleState = $Matches[3]
        break
      }
    }
  } catch {}

  $health = $null
  $guestStepStartedAt = Get-Date
  $healthDeadline = (Get-Date).AddSeconds($guestHealthWaitSeconds)
  do {
    try {
      $health = Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:49117/health' -TimeoutSec 3 |
        Select-Object -ExpandProperty Content
      break
    } catch {
      Start-Sleep -Seconds 2
    }
  } while ((Get-Date) -lt $healthDeadline)
  Add-GuestTiming -Name 'wait-health-endpoint' -StartedAt $guestStepStartedAt -Details "ready=$([bool]$health),timeoutSeconds=$guestHealthWaitSeconds"

  $bootstrapSupervisorStatus = $null
  if ($health) {
    $bootstrapSdkConfig = Get-Content -LiteralPath $sdkConfigPath -Raw | ConvertFrom-Json
    $bootstrapHeaders = @{ 'x-aglit-sdk-authorization' = [string]$bootstrapSdkConfig.token }
    $bootstrapSupervisorStatus = Get-ManagedWindowsSupervisorStatus -Headers $bootstrapHeaders
    if ($bootstrapSupervisorStatus.success -ne $true -or
        $bootstrapSupervisorStatus.supervisor.capabilities.activeWorkCutoverContinuityVersion -lt 1 -or
        -not $bootstrapSupervisorStatus.supervisor.activeGenerationId) {
      throw 'Windows bootstrap did not start a capable supervisor with an active generation.'
    }
  }
  if ($launchProcess -and $null -ne $launchSessionId -and -not ($explorerSessionIds -contains $launchSessionId)) {
    throw "Aglit AI launched outside an interactive Explorer desktop session. pid=$($launchProcess.Id) sessionId=$launchSessionId explorerSessionIds=$($explorerSessionIds -join ',')"
  }
  if ($null -eq $launchProcess) {
    throw "Aglit AI launch verification failed: no Aglit AI.exe process was found after starting the interactive scheduled task."
  }
  if ($launchSessionId -ne 1 -or $activeConsoleSessionId -ne 1 -or $activeConsoleState -ne 'Active' -or $activeConsoleUserName -ne $runtimeUserName) {
    throw "Aglit AI launched outside the required active console session. runtimeUser=$runtimeUserName activeConsoleUser=$activeConsoleUserName activeConsoleSessionId=$activeConsoleSessionId activeConsoleState=$activeConsoleState launchPid=$($launchProcess.Id) launchSessionId=$launchSessionId"
  }

  $guestStepStartedAt = Get-Date
  Assert-ManagedWindowsSdkDiscoveryReadiness -RuntimeRoot (Join-Path $destUnpackedDistElectron 'runtime') -NodeModulesRoot (Join-Path $appRuntimeRoot 'node_modules') -UserDataRoot $runtimeUserDataRoot
  Add-GuestTiming -Name 'validate-authenticated-sdk-tool-discovery' -StartedAt $guestStepStartedAt

  $managedRemoteAccessUpdate = $null
  $remoteUserAccessStatus = $null
  if (-not [string]::IsNullOrWhiteSpace($managedDeviceId) -or -not [string]::IsNullOrWhiteSpace($managedDeviceName)) {
    if ($health) {
      $guestStepStartedAt = Get-Date
      try {
        $hostUtc = [DateTime]::Parse(
          $hostUtcIso,
          [Globalization.CultureInfo]::InvariantCulture,
          [Globalization.DateTimeStyles]::AssumeUniversal -bor [Globalization.DateTimeStyles]::AdjustToUniversal
        )
        Set-Date -Date $hostUtc.ToLocalTime() | Out-Null
      } catch {}
      $managedSettingsBody = @{
        enableAnywhereAccess = $true
        isDemoComputer = $true
        demoModeEnabled = $true
        toolApprovalMode = 'intelligent'
      }
      if (-not [string]::IsNullOrWhiteSpace($managedDeviceId)) {
        $managedSettingsBody.remoteAccessDeviceId = $managedDeviceId
      }
      if (-not [string]::IsNullOrWhiteSpace($managedDeviceName)) {
        $managedSettingsBody.remoteAccessDeviceName = $managedDeviceName
      }
      try {
        $managedSdkConfig = Get-Content -LiteralPath $sdkConfigPath -Raw | ConvertFrom-Json
        $managedSdkHeaders = @{ 'x-aglit-sdk-authorization' = [string]$managedSdkConfig.token }
        $managedRemoteAccessUpdate = Invoke-WebRequest -UseBasicParsing -Method PUT -Uri 'http://127.0.0.1:49117/system/user-settings' -Headers $managedSdkHeaders -ContentType 'application/json' -Body ($managedSettingsBody | ConvertTo-Json -Depth 6 -Compress) -TimeoutSec 5 |
          Select-Object -ExpandProperty Content
        Start-Sleep -Seconds 8
        $remoteUserAccessStatus = Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:49117/system/remote-user-access' -Headers $managedSdkHeaders -TimeoutSec 5 |
          Select-Object -ExpandProperty Content
      } catch {
        $managedRemoteAccessUpdate = "ERROR: $($_.Exception.Message)"
      }
      Add-GuestTiming -Name 'update-remote-access-settings' -StartedAt $guestStepStartedAt -Details "status=$(if ($remoteUserAccessStatus) { 'ready-response' } else { 'missing-response' })"
    } else {
      $managedRemoteAccessUpdate = 'SKIPPED: app health endpoint did not become ready'
    }
  }

  $healthFailureContext = $null
  if (-not $health) {
    $stdoutTail = if (Test-Path -LiteralPath $startupStdoutPath) {
      (Get-Content -LiteralPath $startupStdoutPath -Tail 80 -ErrorAction SilentlyContinue) -join "`n"
    } else {
      ''
    }
    $stderrTail = if (Test-Path -LiteralPath $startupStderrPath) {
      (Get-Content -LiteralPath $startupStderrPath -Tail 80 -ErrorAction SilentlyContinue) -join "`n"
    } else {
      ''
    }
    $bootstrapLogPath = Join-Path $runtimeUserDataRoot 'bootstrap.log'
    $bootstrapTail = if (Test-Path -LiteralPath $bootstrapLogPath) {
      (Get-Content -LiteralPath $bootstrapLogPath -Tail 80 -ErrorAction SilentlyContinue) -join "`n"
    } else {
      ''
    }
    $processSnapshot = try {
      @(
        Get-CimInstance Win32_Process -ErrorAction SilentlyContinue |
          Where-Object { $_.Name -like 'Aglit*' -or $_.CommandLine -like '*Aglit AI*' -or $_.CommandLine -like '*cloudflared*' } |
          ForEach-Object {
            $owner = $null
            try {
              $owner = $_ | Invoke-CimMethod -MethodName GetOwner -ErrorAction Stop
            } catch {}
            [ordered]@{
              name = $_.Name
              processId = $_.ProcessId
              parentProcessId = $_.ParentProcessId
              owner = if ($owner -and $owner.User) { "$($owner.Domain)\$($owner.User)" } else { $null }
              commandLine = $_.CommandLine
              executablePath = $_.ExecutablePath
            }
          }
      ) | ConvertTo-Json -Depth 6 -Compress
    } catch {
      "ERROR: $($_.Exception.Message)"
    }
    $listeningSnapshot = try {
      @(
        Get-NetTCPConnection -ErrorAction SilentlyContinue |
          Where-Object { $_.LocalPort -in 49117, 49118, 49119 } |
          Select-Object State, LocalAddress, LocalPort, RemoteAddress, RemotePort, OwningProcess
      ) | ConvertTo-Json -Depth 4 -Compress
    } catch {
      "ERROR: $($_.Exception.Message)"
    }
    $recentCrashEvents = try {
      @(
        Get-WinEvent -FilterHashtable @{ LogName = 'Application'; StartTime = (Get-Date).AddMinutes(-30) } -ErrorAction SilentlyContinue |
          Where-Object {
            $_.ProviderName -like '*Application Error*' -or
            $_.ProviderName -like '*Windows Error Reporting*' -or
            $_.Message -like '*Aglit AI*' -or
            $_.Message -like '*app.asar*' -or
            $_.Message -like '*electron*'
          } |
          Select-Object -First 20 TimeCreated, ProviderName, Id, LevelDisplayName, Message
      ) | ConvertTo-Json -Depth 5 -Compress
    } catch {
      "ERROR: $($_.Exception.Message)"
    }
    $healthFailureContext = [ordered]@{
      message = 'Aglit AI health endpoint did not become ready during the guest install readiness window'
      timeoutSeconds = $guestHealthWaitSeconds
      pid = $(if ($launchProcess) { $launchProcess.Id } else { $null })
      sessionId = $(if ($launchProcess) { $launchProcess.SessionId } else { $null })
      processes = $processSnapshot
      listening = $listeningSnapshot
      recentCrashEvents = $recentCrashEvents
      stdoutTail = $stdoutTail
      stderrTail = $stderrTail
      bootstrapTail = $bootstrapTail
    }
    'managed-health-not-ready'
    throw 'Managed Windows app health did not become ready during the guest install readiness window'
  }

  # Retire only older snapshots observed before this deployment, after staged native
  # PTY, app health, interactive launch, and browser readiness have passed. Always
  # retain this deployment's complete previous resources as the rollback baseline.
  if ($health -and $previousResourcesMoved) {
    $retirementPaths = @(@($staleManagedArtifactPaths) + @($managedDirectoriesToRetire) + @($previousResourcesToRetire) | Select-Object -Unique)
    try {
      Start-ManagedDirectoryRetirement -Paths $retirementPaths
    } catch {
      Write-Warning "Older Windows managed directories could not be queued for retirement; current rollback baseline retained. error=$($_.Exception.Message)"
    }
  }

  # Legacy/bootstrap cutovers also retire immutable bundles after readiness.
  if ($health) {
    try {
      $rollbackPaths = @($cleanupRollbackAppPaths | Where-Object { -not [string]::IsNullOrWhiteSpace($_) })
      if ($rollbackPaths.Count -eq 0) { $rollbackPaths = @($exePath) }
      $cleanup = & ([scriptblock]::Create([string]$payload.deploymentCleanupScript)) -AppRoot $appRoot -SdkConfigPath $sdkConfigPath -RollbackAppPaths $rollbackPaths -ObservedBefore $cleanupObservedBefore -ResourcesInstallLock $resourcesInstallLock -NativeInspectionScript ([string]$payload.deploymentNativeInspectionScript)
      Write-Output ("Managed Windows deployment cleanup: " + $cleanup)
    } catch {
      Write-Warning ("Managed Windows deployment cleanup deferred; serving runtime preserved: " + $_.Exception.Message)
    }
  }

  if ($health) { Invoke-ManagedStagingRetention }

  $appAsarSize = $null
  try {
    $appAsarSize = (Get-Item -LiteralPath $destPath -ErrorAction Stop).Length
  } catch {}

  $processes = @()
  $processDiagnosticsError = $null
  try {
    $processes = @(
      Get-Process -ErrorAction SilentlyContinue |
        Where-Object { $_.ProcessName -like 'Aglit*' -or $_.ProcessName -like 'cloudflared*' } |
        Select-Object ProcessName, Id, Path
    )
  } catch {
    $processDiagnosticsError = $_.Exception.Message
  }

  $runtimePortOwners = @()
  $runtimePortDiagnosticsError = $null
  try {
    foreach ($port in @(49117, 49118)) {
      $connections = @(Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue)
      foreach ($connection in $connections) {
        $ownerProcess = Get-CimInstance Win32_Process -Filter "ProcessId = $($connection.OwningProcess)" -ErrorAction SilentlyContinue
        $runtimePortOwners += [ordered]@{
          port = [int]$port
          pid = [int]$connection.OwningProcess
          processName = if ($ownerProcess) { [string]$ownerProcess.Name } else { $null }
          sessionId = if ($ownerProcess) { [int]$ownerProcess.SessionId } else { $null }
          path = if ($ownerProcess) { [string]$ownerProcess.ExecutablePath } else { $null }
        }
      }
    }
  } catch {
    $runtimePortDiagnosticsError = $_.Exception.Message
  }

  $recoveryTaskExists = $false
  $recoveryTaskState = $null
  try {
    $recoveryTask = Get-ScheduledTask -TaskName 'Aglit AI Prod Interactive Recovery' -ErrorAction Stop
    $recoveryTaskExists = $true
    $recoveryTaskState = [string]$recoveryTask.State
  } catch {}

  $startupTaskExists = $false
  $startupTaskState = $null
  $startupTaskLastTaskResult = $null
  $startupTaskTriggerCount = 0
  try {
    $startupTask = Get-ScheduledTask -TaskName $scheduledTaskName -ErrorAction Stop
    $startupTaskExists = $true
    $startupTaskState = [string]$startupTask.State
    $startupTaskTriggerCount = @($startupTask.Triggers).Count
    try {
      $startupTaskInfo = Get-ScheduledTaskInfo -TaskName $scheduledTaskName -ErrorAction Stop
      $startupTaskLastTaskResult = $startupTaskInfo.LastTaskResult
    } catch {}
  } catch {}

  $runtimePortOwnerPids = @($runtimePortOwners | ForEach-Object { $_.pid } | Sort-Object -Unique)
  $runtimePortSet = @($runtimePortOwners | ForEach-Object { $_.port } | Sort-Object -Unique)
  $runtimePortsReady = (
    $runtimePortDiagnosticsError -eq $null -and
    $runtimePortOwners.Count -eq 2 -and
    $runtimePortSet.Count -eq 2 -and
    $runtimePortOwnerPids.Count -eq 1 -and
    (@($runtimePortOwners | Where-Object {
      $_.processName -eq 'Aglit AI.exe' -and
      $_.sessionId -eq 1 -and
      $_.path -eq $exePath -and
      $_.pid -eq $bootstrapSupervisorStatus.supervisor.process.pid
    }).Count -eq 2)
  )
  $displayModes = @()
  $displayDiagnosticsError = $null
  try {
    $displayModes = @(
      Get-CimInstance Win32_VideoController -ErrorAction Stop |
        Where-Object { $_.CurrentHorizontalResolution -gt 0 -and $_.CurrentVerticalResolution -gt 0 } |
        ForEach-Object {
          [ordered]@{
            name = [string]$_.Name
            width = [int]$_.CurrentHorizontalResolution
            height = [int]$_.CurrentVerticalResolution
            refreshRate = [int]$_.CurrentRefreshRate
          }
        }
    )
  } catch {
    $displayDiagnosticsError = $_.Exception.Message
  }
  $displayReady = @($displayModes | Where-Object { $_.width -eq 1440 -and $_.height -eq 900 }).Count -gt 0
  # This is preparation, not proof of an interactive browser connection.
  # Missing native assets block rollout instead of falling back to the retired extension.
  $nativePluginRoot = if ($env:AGLIT_CODEX_NATIVE_PLUGIN_SOURCE) { $env:AGLIT_CODEX_NATIVE_PLUGIN_SOURCE } else { Join-Path $runtimeUserDataRoot 'codex-home\.codex' }
  $nativeControlPrepared = (
    (Test-Path -LiteralPath (Join-Path $nativePluginRoot '.tmp\bundled-marketplaces\openai-bundled') -PathType Container) -and
    (Test-Path -LiteralPath (Join-Path $appRuntimeRoot 'node_modules\@openai\codex\bin\codex.js') -PathType Leaf)
  )
  $startupGates = [ordered]@{
    activeConsoleUser = $activeConsoleUserName
    activeConsoleSessionId = $activeConsoleSessionId
    activeConsoleState = $activeConsoleState
    launchPid = $launchProcess.Id
    launchSessionId = $launchSessionId
    interactiveSessionReady = ($launchSessionId -eq 1 -and $activeConsoleSessionId -eq 1 -and $activeConsoleState -eq 'Active' -and $activeConsoleUserName -eq $runtimeUserName)
    runtimePortsReady = $runtimePortsReady
    nativeControlPrepared = $nativeControlPrepared
    nativeControlAcceptanceRequired = $true
    displayReady = $displayReady
    displayModes = $displayModes
    displayDiagnosticsError = $displayDiagnosticsError
    runtimePortOwners = $runtimePortOwners
    runtimePortDiagnosticsError = $runtimePortDiagnosticsError
    durableStartupTaskExists = $startupTaskExists
    durableStartupTaskState = $startupTaskState
    durableStartupTaskRunning = ($startupTaskExists -and $startupTaskState -eq 'Running')
    durableStartupTaskTriggerCount = $startupTaskTriggerCount
    durableStartupTaskLastTaskResult = $startupTaskLastTaskResult
    temporaryRecoveryTaskAbsent = -not $recoveryTaskExists
    temporaryRecoveryTaskState = $recoveryTaskState
  }
  if (-not $startupGates.runtimePortsReady) {
    throw "Aglit AI runtime port verification failed: expected stable ports 49117/49118 owned by the verified supervisor Aglit AI.exe in session 1 at $exePath. owners=$($runtimePortOwners | ConvertTo-Json -Depth 5 -Compress) error=$runtimePortDiagnosticsError"
  }
  if (-not $startupGates.displayReady) {
    throw "Managed Windows display verification failed: required 1440x900. modes=$($displayModes | ConvertTo-Json -Depth 4 -Compress) error=$displayDiagnosticsError"
  }
  if (-not $startupGates.temporaryRecoveryTaskAbsent) {
    throw "Temporary recovery scheduled task still exists after install: Aglit AI Prod Interactive Recovery state=$recoveryTaskState"
  }
  if (-not $startupGates.durableStartupTaskRunning) {
    throw "Managed Windows startup task is not running after install: $scheduledTaskName exists=$startupTaskExists state=$startupTaskState lastTaskResult=$startupTaskLastTaskResult triggers=$startupTaskTriggerCount"
  }

  $appPrivacy = [ordered]@{
    policyKey = $privacyPolicyKey
  }
  $appPrivacyDiagnosticsError = $null
  try {
    $appPrivacy['letAppsAccessCamera'] = (Get-ItemProperty -Path $privacyPolicyKey -Name 'LetAppsAccessCamera' -ErrorAction Stop).LetAppsAccessCamera
    $appPrivacy['letAppsAccessMicrophone'] = (Get-ItemProperty -Path $privacyPolicyKey -Name 'LetAppsAccessMicrophone' -ErrorAction Stop).LetAppsAccessMicrophone
    $appPrivacy['webcamConsent'] = (Get-ItemProperty -Path 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\CapabilityAccessManager\ConsentStore\webcam' -Name 'Value' -ErrorAction Stop).Value
    $appPrivacy['webcamDesktopConsent'] = (Get-ItemProperty -Path 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\CapabilityAccessManager\ConsentStore\webcam\NonPackaged' -Name 'Value' -ErrorAction Stop).Value
    $appPrivacy['microphoneConsent'] = (Get-ItemProperty -Path 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\CapabilityAccessManager\ConsentStore\microphone' -Name 'Value' -ErrorAction Stop).Value
    $appPrivacy['microphoneDesktopConsent'] = (Get-ItemProperty -Path 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\CapabilityAccessManager\ConsentStore\microphone\NonPackaged' -Name 'Value' -ErrorAction Stop).Value
  } catch {
    $appPrivacyDiagnosticsError = $_.Exception.Message
  }

  $diagnosticsError = $null
  if ($processDiagnosticsError -or $appPrivacyDiagnosticsError -or $runtimePortDiagnosticsError) {
    $diagnosticsError = [ordered]@{
      processes = $processDiagnosticsError
      appPrivacy = $appPrivacyDiagnosticsError
      runtimePorts = $runtimePortDiagnosticsError
    }
  }
  $installStatus = 'health_not_ready'
  if ([bool]$health -and $startupGates.interactiveSessionReady -and $startupGates.runtimePortsReady -and $startupGates.nativeControlPrepared -and $startupGates.displayReady -and $startupGates.temporaryRecoveryTaskAbsent -and $startupGates.durableStartupTaskRunning) {
    $installStatus = 'ok'
  }
  $launchPid = $null
  if ($launchProcess) {
    $launchPid = $launchProcess.Id
  }

  $installResultJson = [ordered]@{
    status = $installStatus
    healthReady = [bool]$health
    appExe = $exePath
    appAsar = $destPath
    appAsarSize = $appAsarSize
    runtimeUserName = $runtimeUserName
    runtimeProfileRoot = $runtimeProfileRoot
    copyMethod = [string]$payload.copyMethod
    health = $health
    startupGates = $startupGates
    startupScheduledTask = $scheduledTaskName
    startupLogPath = $startupLogPath
    startupStdoutPath = $startupStdoutPath
    startupStderrPath = $startupStderrPath
    launchPid = $launchPid
    launchSessionId = $launchSessionId
    diagnosticsProcessesError = $processDiagnosticsError
    diagnosticsAppPrivacyError = $appPrivacyDiagnosticsError
  } | ConvertTo-Json -Depth 6 -Compress
  Set-Content -LiteralPath $resultPath -Value $installResultJson -Encoding UTF8
  'managed-install-result-written'
  } catch {
    $originalInstallError = $_
    $resourceRecovery = $null
    if ($resourcesPublished -and $freshInstall) {
      # A first installation has no baseline to restore. Keep the admitted
      # resources for recovery and the healthy app for visible browser setup.
      # Other failures quiesce this owned runtime without substituting emptiness.
      $resourceRecovery = [ordered]@{
        status = if ($browserSetupPending) { 'first-install-awaiting-browser-setup' } else { 'first-install-stopped' }
        readinessIncomplete = $true
        installedResources = $liveResourcesDir
      }
      if (-not $browserSetupPending) {
        try { Stop-ManagedAglitRuntime } catch {
          $resourceRecovery.status = 'first-install-stop-failed'
          $resourceRecovery.error = $_.Exception.Message
        }
      }
    } elseif ($resourcesPublished) {
      try {
        $resourceRecovery = Restore-ManagedWindowsPublishedResources -LiveResourcesDir $liveResourcesDir -PreviousResourcesDir $previousResourcesDir
      } catch {
        $resourceRecovery = [ordered]@{
          status = 'failed'
          error = $_.Exception.Message
          previousResources = $previousResourcesDir
          failedResources = "$liveResourcesDir.managed-failed"
        }
      }
    }
    $failureErrorMessage = 'unknown error'
    $failureErrorType = 'unknown'
    $failureScriptStackTrace = ''
    $failureLastCompletedStep = ''
    try {
      $failureErrorMessage = [string]$originalInstallError.Exception.Message
      if ($originalInstallError.ErrorDetails.Message) {
        try {
          $responseError = $originalInstallError.ErrorDetails.Message | ConvertFrom-Json -ErrorAction Stop
          if ($responseError.message) {
            $failureErrorMessage = [string]$responseError.message
          }
        } catch {}
      }
      $failureErrorType = [string]$originalInstallError.Exception.GetType().FullName
      $failureScriptStackTrace = [string]$originalInstallError.ScriptStackTrace
      if ($guestTimings.Count -gt 0) {
        $failureLastCompletedStep = [string]$guestTimings[$guestTimings.Count - 1].name
      }
    } catch {}
    $failureResultJson = [ordered]@{
      status = 'failed'
      healthReady = $false
      error = $failureErrorMessage
      errorType = $failureErrorType
      scriptStackTrace = $failureScriptStackTrace
      lastCompletedStep = $failureLastCompletedStep
      resourceRecovery = $resourceRecovery
      appExe = $exePath
      appAsar = $destPath
    } | ConvertTo-Json -Depth 6 -Compress
    try {
      Set-Content -LiteralPath $resultPath -Value $failureResultJson -Encoding UTF8
      'managed-install-result-written'
    } catch {}
    throw $originalInstallError
  } finally {
    if ($null -ne $resourcesInstallLock) { $resourcesInstallLock.Dispose() }
  }
  }

  $guestInstallScriptTemp = "$guestInstallPayloadTemp.installer.ps1"
  $hostGuestInstallScriptPath = Join-Path $env:TEMP ("aglit-managed-guest-install-{0}.ps1" -f ([Guid]::NewGuid().ToString('N')))
  try {
    Set-Content -LiteralPath $hostGuestInstallScriptPath -Value $guestInstallScriptBlock.ToString() -Encoding UTF8
    Copy-AppArtifactToGuest -VmName $VmName -Credential $cred -HostSource $hostGuestInstallScriptPath -GuestTempPath $guestInstallScriptTemp | Out-Null
    # Emit only the exact owned script path, never payload contents or credentials.
    Write-Host ("[guest-installer] script=" + $guestInstallScriptTemp)
    # Health and browser readiness have separate budgets. Reserve time for staging
    # and rollback as well, so remoting cannot interrupt an in-progress recovery.
    # Iris-class guests (12GB) take much longer than Eglit (32GB) to robocopy Electron
    # resources into an isolated generation stage. Do not SIGTERM that copy.
    # Runtime payload extraction on slower Hyper-V disks can legitimately exceed
    # 30 minutes. Preserve a full hour for staging, validation, and rollback; the
    # enclosing host runner has a larger budget and reaps only this installer tree.
    $guestInstallTimeoutSeconds = [Math]::Max(3600, [Math]::Max(10, $LaunchWaitSeconds) + (2 * $GuestHealthWaitSeconds) + 1200)
    $installInvokeOutput = Invoke-GuestCommandWithRetry -VmName $VmName -Credential $cred -ScriptBlock {
      param($scriptPath, $payloadPath)

      & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $scriptPath $payloadPath
      if ($LASTEXITCODE -ne 0) {
        throw "Managed Windows guest installer exited with code $LASTEXITCODE"
      }
    } -ArgumentList @($guestInstallScriptTemp, $guestInstallPayloadTemp) -MaxAttempts 1 -TimeoutSeconds $guestInstallTimeoutSeconds
  } finally {
    Remove-Item -LiteralPath $hostGuestInstallScriptPath -Force -ErrorAction SilentlyContinue
  }
} catch {
  $installInvokeError = $_
  Write-Warning "Managed Windows guest install command returned a remoting error; attempting to read guest result file. $($_.Exception.Message)"
}
Write-ManagedInstallTiming -Name 'guest-install-and-launch' -StartedAt $stepStartedAt

$result = ''
try {
  $result = Invoke-GuestCommandWithRetry -VmName $VmName -Credential $cred -ScriptBlock {
    param($resultPath)

    if (-not (Test-Path -LiteralPath $resultPath)) {
      throw "Managed Windows guest install result file not found: $resultPath"
    }

    Get-Content -LiteralPath $resultPath -Raw -Encoding UTF8
  } -ArgumentList @($guestInstallResultTemp) -MaxAttempts 2
} catch {
  if ($null -eq $installInvokeError) {
    throw
  }

  Write-Warning "Unable to read managed Windows guest result file after remoting error. $($_.Exception.Message)"
}

if ([string]::IsNullOrWhiteSpace([string]$result) -and $null -ne $installInvokeError) {
  throw $installInvokeError
}

$parsedResult = $null
$resultText = ((@($result) | ForEach-Object { [string]$_ }) -join '').Trim().Trim([char]0xFEFF)
try {
  $parsedResult = $resultText | ConvertFrom-Json
} catch {
  $jsonStart = $resultText.IndexOf('{')
  $jsonEnd = $resultText.LastIndexOf('}')
  if ($jsonStart -ge 0 -and $jsonEnd -gt $jsonStart) {
    try {
      $parsedResult = $resultText.Substring($jsonStart, $jsonEnd - $jsonStart + 1) | ConvertFrom-Json
    } catch {
      throw "Managed Windows guest install returned non-JSON output: $resultText"
    }
  } else {
    throw "Managed Windows guest install returned non-JSON output: $resultText"
  }
}

foreach ($timing in @($parsedResult.timings)) {
  if ($null -eq $timing -or [string]::IsNullOrWhiteSpace([string]$timing.name)) {
    continue
  }
  $details = if ([string]::IsNullOrWhiteSpace([string]$timing.details)) { '' } else { " details=$($timing.details)" }
  Write-Output "[timing] scope=windows-guest name=$($timing.name) elapsedMs=$($timing.elapsedMs) totalMs=$($timing.totalMs)$details"
}

$resultText
