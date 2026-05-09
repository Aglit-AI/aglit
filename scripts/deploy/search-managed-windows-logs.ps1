param(
  [string]$VmName = 'Aglit-Windows-VM',
  [string]$GuestUser = 'aglit',
  [string]$GuestPassword = 'REDACTED_GUEST_PASSWORD',
  [string[]]$Patterns = @('UserRemoteAccess', 'RemoteAccess', 'cloudflared', 'tunnel', 'worker mode')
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

$result = Invoke-Command -VMName $VmName -Credential $cred -ArgumentList (, $Patterns) -ScriptBlock {
  param($Patterns)

  $logPaths = @(
    'C:\Users\User\aglit-startup-stdout.log',
    'C:\Users\User\aglit-startup-stderr.log',
    'C:\Users\User\AppData\Roaming\Aglit AI\logs\main.log'
  )

  $output = [ordered]@{}
  foreach ($logPath in $logPaths) {
    if (-not (Test-Path -LiteralPath $logPath)) {
      $output[$logPath] = @('__MISSING__')
      continue
    }

    $matches = New-Object System.Collections.Generic.List[string]
    foreach ($pattern in $Patterns) {
      try {
        Select-String -Path $logPath -Pattern $pattern -SimpleMatch -ErrorAction Stop |
          Select-Object -Last 40 |
          ForEach-Object { $matches.Add([string]$_.Line) | Out-Null }
      } catch {
      }
    }
    $output[$logPath] = @($matches | Select-Object -Last 120)
  }

  $output | ConvertTo-Json -Depth 5
}

$result
