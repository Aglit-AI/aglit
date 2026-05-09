param(
  [string]$VmName = 'Aglit-Windows-VM',
  [string]$GuestUser = 'aglit',
  [string]$GuestPassword = 'REDACTED_GUEST_PASSWORD',
  [string]$HostPackageRoot = 'C:\Users\aglit\aglit-workspace-packages'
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
  $guestScopeRoot = Invoke-Command -Session $session -ScriptBlock {
    $scopeRoot = 'C:\Users\User\Apps\Aglit AI Prod\resources\app.asar.unpacked\node_modules\@aglit-ai'
    New-Item -ItemType Directory -Path $scopeRoot -Force | Out-Null
    $scopeRoot
  }

  foreach ($packageName in @('sdk', 'types')) {
    $sourceDir = Join-Path $HostPackageRoot $packageName
    if (-not (Test-Path -LiteralPath $sourceDir)) {
      throw "Host workspace package source is missing: $sourceDir"
    }
    $targetDir = Join-Path $guestScopeRoot $packageName
    Invoke-Command -Session $session -ArgumentList $targetDir -ScriptBlock {
      param($Path)
      if (Test-Path -LiteralPath $Path) {
        Remove-Item -LiteralPath $Path -Recurse -Force
      }
    }
    Copy-Item -LiteralPath $sourceDir -Destination $targetDir -ToSession $session -Recurse -Force
  }

  Invoke-Command -Session $session -ScriptBlock {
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
