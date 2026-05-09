param(
  [string]$VmName = 'Aglit-Windows-VM',
  [string]$GuestUser = 'aglit',
  [string]$GuestPassword = 'REDACTED_GUEST_PASSWORD'
)

$ErrorActionPreference = 'Stop'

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
      return $cred
    } catch {
      continue
    }
  }

  throw "Unable to establish PowerShell Direct access to $VmName with any known guest user."
}

$cred = Resolve-GuestCredential -VmName $VmName -PreferredUser $GuestUser -Password $GuestPassword

Invoke-Command -VMName $VmName -Credential $cred -ScriptBlock {
  $appUnpackedRoot = 'C:\Users\User\Apps\Aglit AI Prod\resources\app.asar.unpacked'
  $runtimeRoot = Join-Path $appUnpackedRoot 'dist-electron\runtime'
  $nodeModulesRoot = Join-Path $appUnpackedRoot 'node_modules'
  $runtimeNodeModulesRoot = Join-Path $runtimeRoot 'node_modules'
  $cloudflaredPackageJson = Join-Path $nodeModulesRoot 'cloudflared\package.json'
  $mcpSdkPackageJson = Join-Path $nodeModulesRoot '@modelcontextprotocol\sdk\package.json'
  $sdkPackageJson = Join-Path $nodeModulesRoot '@aglit-ai\sdk\package.json'
  $typesPackageJson = Join-Path $nodeModulesRoot '@aglit-ai\types\package.json'
  $npmCmd = (Get-Command npm.cmd -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Source -First 1)

  if ([string]::IsNullOrWhiteSpace($npmCmd)) {
    throw 'npm.cmd is required to repair the managed Windows runtime.'
  }
  if (-not (Test-Path -LiteralPath $appUnpackedRoot)) {
    throw "Managed Windows unpacked app root is missing: $appUnpackedRoot"
  }

  $runtimeScope = Join-Path $runtimeNodeModulesRoot '@aglit-ai'
  if (Test-Path -LiteralPath $runtimeScope) {
    $targetScope = Join-Path $nodeModulesRoot '@aglit-ai'
    New-Item -ItemType Directory -Path $targetScope -Force | Out-Null
    Get-ChildItem -LiteralPath $runtimeScope -Force -ErrorAction SilentlyContinue | ForEach-Object {
      Copy-Item -LiteralPath $_.FullName -Destination (Join-Path $targetScope $_.Name) -Recurse -Force
    }
  }

  Push-Location $appUnpackedRoot
  try {
    $npmPrefix = & $npmCmd prefix
    $npmRoot = & $npmCmd root
    $packages = @(
      '@modelcontextprotocol/sdk@1.29.0',
      'ajv',
      'ajv-formats',
      'better-sqlite3@12.9.0',
      'cloudflared@0.7.1',
      'debug',
      'detect-libc',
      'electron',
      'long@5.3.2',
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
    & $npmCmd install --no-package-lock @packages
    if ($LASTEXITCODE -ne 0) {
      throw "npm install failed with exit code $LASTEXITCODE"
    }

    $requiredPackages = @(
      'ws',
      'long',
      'better-sqlite3',
      'cloudflared',
      '@modelcontextprotocol/sdk',
      '@aglit-ai/sdk',
      '@aglit-ai/types'
    )
    $missingPackages = @(
      $requiredPackages | Where-Object {
        $packagePath = Join-Path (Join-Path $nodeModulesRoot ($_ -replace '/', '\')) 'package.json'
        -not (Test-Path -LiteralPath $packagePath)
      }
    )
    if ($missingPackages.Count -gt 0) {
      $explicitInstalls = @()
      foreach ($missing in $missingPackages) {
        switch ($missing) {
          'ws' { $explicitInstalls += 'ws@8.18.3' }
          'long' { $explicitInstalls += 'long@5.3.2' }
          'better-sqlite3' { $explicitInstalls += 'better-sqlite3@12.9.0' }
          'cloudflared' { $explicitInstalls += 'cloudflared@0.7.1' }
          '@modelcontextprotocol/sdk' { $explicitInstalls += '@modelcontextprotocol/sdk@1.29.0' }
        }
      }
      if ($explicitInstalls.Count -gt 0) {
        & $npmCmd install --no-package-lock @explicitInstalls
        if ($LASTEXITCODE -ne 0) {
          throw "explicit npm install failed with exit code $LASTEXITCODE for: $($explicitInstalls -join ', ')"
        }
      }
    }
  } finally {
    Pop-Location
  }

  $requiredPackageStatus = [ordered]@{}
  foreach ($requiredPackage in @(
    'ws',
    'long',
    'better-sqlite3',
    'cloudflared',
    '@modelcontextprotocol/sdk',
    '@aglit-ai/sdk',
    '@aglit-ai/types'
  )) {
    $packageRoot = Join-Path $nodeModulesRoot ($requiredPackage -replace '/', '\')
    $requiredPackageStatus[$requiredPackage] = Test-Path -LiteralPath (Join-Path $packageRoot 'package.json')
  }

  [ordered]@{
    appUnpackedRoot = $appUnpackedRoot
    runtimeRoot = $runtimeRoot
    npmPrefix = $npmPrefix
    npmRoot = $npmRoot
    cloudflaredPackageJson = Test-Path -LiteralPath $cloudflaredPackageJson
    mcpSdkPackageJson = Test-Path -LiteralPath $mcpSdkPackageJson
    sdkPackageJson = Test-Path -LiteralPath $sdkPackageJson
    typesPackageJson = Test-Path -LiteralPath $typesPackageJson
    requiredPackageStatus = $requiredPackageStatus
    nodeModulesEntries = if (Test-Path -LiteralPath $nodeModulesRoot) {
      @(Get-ChildItem -LiteralPath $nodeModulesRoot -Force -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Name)
    } else {
      @()
    }
    cloudflaredBin = @(
      'C:\Users\User\Apps\Aglit AI Prod\resources\app.asar.unpacked\resources\bin\cloudflared.exe',
      'C:\Users\User\Apps\Aglit AI Prod\resources\app.asar.unpacked\bin\cloudflared.exe',
      (Join-Path $nodeModulesRoot 'cloudflared\bin\cloudflared.exe'),
      (Join-Path $nodeModulesRoot 'cloudflared\bin\cloudflared')
    ) | ForEach-Object {
      [ordered]@{
        path = $_
        exists = Test-Path -LiteralPath $_
      }
    }
  } | ConvertTo-Json -Depth 5
}
