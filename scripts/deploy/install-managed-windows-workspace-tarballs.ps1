param(
  [string]$VmName = 'Aglit-Windows-VM',
  [string]$GuestUser = 'aglit',
  [string]$GuestPassword = 'REDACTED_GUEST_PASSWORD',
  [string]$HostTarRoot = 'C:\Users\aglit\aglit-workspace-tars'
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
$session = New-PSSession -VMName $VmName -Credential $cred

try {
  $sdkTar = Get-ChildItem -LiteralPath $HostTarRoot -Filter 'aglit-ai-sdk-*.tgz' | Sort-Object LastWriteTime -Descending | Select-Object -First 1
  $typesTar = Get-ChildItem -LiteralPath $HostTarRoot -Filter 'aglit-ai-types-*.tgz' | Sort-Object LastWriteTime -Descending | Select-Object -First 1
  if (-not $sdkTar -or -not $typesTar) {
    throw "Missing sdk/types tarballs under $HostTarRoot"
  }

  $guestTempRoot = Invoke-Command -Session $session -ScriptBlock {
    $tempRoot = 'C:\Users\User\AppData\Local\Temp\aglit-workspace-tars'
    New-Item -ItemType Directory -Path $tempRoot -Force | Out-Null
    $tempRoot
  }

  $guestSdkTar = Join-Path $guestTempRoot $sdkTar.Name
  $guestTypesTar = Join-Path $guestTempRoot $typesTar.Name
  Copy-Item -LiteralPath $sdkTar.FullName -Destination $guestSdkTar -ToSession $session -Force
  Copy-Item -LiteralPath $typesTar.FullName -Destination $guestTypesTar -ToSession $session -Force

  Invoke-Command -Session $session -ArgumentList $guestSdkTar, $guestTypesTar -ScriptBlock {
    param($SdkTar, $TypesTar)
    $appUnpackedRoot = 'C:\Users\User\Apps\Aglit AI Prod\resources\app.asar.unpacked'
    $npmCmd = (Get-Command npm.cmd -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Source -First 1)
    if ([string]::IsNullOrWhiteSpace($npmCmd)) {
      throw 'npm.cmd is required to install workspace tarballs.'
    }

    Push-Location $appUnpackedRoot
    try {
      & $npmCmd install --no-package-lock $TypesTar $SdkTar
      if ($LASTEXITCODE -ne 0) {
        throw "npm install failed with exit code $LASTEXITCODE"
      }
    } finally {
      Pop-Location
    }

    [ordered]@{
      sdkPackageJson = Test-Path -LiteralPath 'C:\Users\User\Apps\Aglit AI Prod\resources\app.asar.unpacked\node_modules\@aglit-ai\sdk\package.json'
      typesPackageJson = Test-Path -LiteralPath 'C:\Users\User\Apps\Aglit AI Prod\resources\app.asar.unpacked\node_modules\@aglit-ai\types\package.json'
    }
  } | ConvertTo-Json -Depth 3
} finally {
  if ($session) {
    Remove-PSSession -Session $session -ErrorAction SilentlyContinue
  }
}
