$ErrorActionPreference = 'Stop'

$vmName = 'Aglit-Windows-VM'
$cred = New-Object System.Management.Automation.PSCredential(
  'aglit',
  (ConvertTo-SecureString 'REDACTED_GUEST_PASSWORD' -AsPlainText -Force)
)

Invoke-Command -VMName $vmName -Credential $cred -ScriptBlock {
  $candidateRoots = @(
    'C:\Users\aglit.WINDEV2407EVAL',
    'C:\Users\aglit',
    'C:\Users\User'
  )

  $resourcesCandidates = foreach ($root in $candidateRoots) {
    Join-Path $root 'Apps\Aglit AI Prod\resources'
  }

  $userDataCandidates = foreach ($root in $candidateRoots) {
    Join-Path $root 'AppData\Roaming\Aglit AI'
  }

  $startupCandidates = foreach ($root in $candidateRoots) {
    Join-Path $root 'AppData\Roaming\Microsoft\Windows\Start Menu\Programs\Startup'
  }

  function Get-TextTail {
    param([string]$Path, [int]$Lines = 20)
    if (-not $Path -or -not (Test-Path -LiteralPath $Path)) {
      return $null
    }
    return [string](Get-Content -LiteralPath $Path -Tail $Lines)
  }

  $resourceStates = @(
    foreach ($path in $resourcesCandidates) {
      [ordered]@{
        path = $path
        exists = Test-Path -LiteralPath $path
        entries = if (Test-Path -LiteralPath $path) {
          @(Get-ChildItem -LiteralPath $path -Force | Select-Object Name, Mode, Length)
        } else {
          @()
        }
      }
    }
  )
  $userDataStates = @(
    foreach ($path in $userDataCandidates) {
      $settingsPath = Join-Path $path 'system-settings.json'
      [ordered]@{
        path = $path
        exists = Test-Path -LiteralPath $path
        systemSettings = if (Test-Path -LiteralPath $settingsPath) {
          [string](Get-Content -LiteralPath $settingsPath -Raw)
        } else {
          $null
        }
      }
    }
  )
  $startupStates = @(
    foreach ($path in $startupCandidates) {
      [ordered]@{
        path = $path
        exists = Test-Path -LiteralPath $path
        entries = if (Test-Path -LiteralPath $path) {
          @(Get-ChildItem -LiteralPath $path -Force | Select-Object Name, Mode, Length)
        } else {
          @()
        }
      }
    }
  )
  $appProcesses = @(
    Get-Process -ErrorAction SilentlyContinue |
      Where-Object { $_.ProcessName -like 'Aglit*' -or $_.ProcessName -like 'cloudflared*' } |
      Select-Object ProcessName, Id, Path
  )

  $remoteUserAccess = $null
  $remoteUserAccessError = $null
  try {
    $remoteUserAccess = Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:49117/system/remote-user-access' -TimeoutSec 5 |
      Select-Object -ExpandProperty Content
  } catch {
    $remoteUserAccessError = $_.Exception.Message
  }

  [ordered]@{
    resources = $resourceStates
    userData = $userDataStates
    startup = $startupStates
    startupStdoutTails = @(
      foreach ($root in $candidateRoots) {
        [ordered]@{
          profileRoot = $root
          tail = Get-TextTail -Path (Join-Path $root 'aglit-startup-stdout.log')
        }
      }
    )
    startupStderrTails = @(
      foreach ($root in $candidateRoots) {
        [ordered]@{
          profileRoot = $root
          tail = Get-TextTail -Path (Join-Path $root 'aglit-startup-stderr.log')
        }
      }
    )
    processes = $appProcesses
    remoteUserAccess = $remoteUserAccess
    remoteUserAccessError = $remoteUserAccessError
  } | ConvertTo-Json -Depth 8
}
