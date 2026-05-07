$ErrorActionPreference = 'Stop'

$vmName = 'Aglit-Windows-VM'
$cred = New-Object System.Management.Automation.PSCredential(
  'aglit',
  (ConvertTo-SecureString 'REDACTED_GUEST_PASSWORD' -AsPlainText -Force)
)

Invoke-Command -VMName $vmName -Credential $cred -ScriptBlock {
  function Get-TextTail {
    param([string]$Path, [int]$Lines = 120)
    if (-not $Path -or -not (Test-Path -LiteralPath $Path)) {
      return $null
    }
    return @(Get-Content -LiteralPath $Path -Tail $Lines -ErrorAction SilentlyContinue)
  }

  function Get-FileState {
    param([string]$Path, [int]$Lines = 120)
    if (-not (Test-Path -LiteralPath $Path)) {
      return [ordered]@{
        path = $Path
        exists = $false
      }
    }
    $item = Get-Item -LiteralPath $Path
    return [ordered]@{
      path = $Path
      exists = $true
      length = $item.Length
      lastWriteTimeUtc = $item.LastWriteTimeUtc.ToString('o')
      tail = Get-TextTail -Path $Path -Lines $Lines
    }
  }

  $root = 'C:\Users\User'
  $appData = Join-Path $root 'AppData\Roaming\Aglit AI'
  $ports = @(49117, 49118, 49120, 49217, 49218, 49219, 49220, 49221)

  $connections = @(
    foreach ($port in $ports) {
      Get-NetTCPConnection -LocalPort $port -ErrorAction SilentlyContinue |
        Select-Object LocalAddress, LocalPort, State, OwningProcess
    }
  )

  $processes = @(
    Get-CimInstance Win32_Process -ErrorAction SilentlyContinue |
      Where-Object { $_.Name -like 'Aglit*' -or $_.CommandLine -like '*Aglit AI*' } |
      Select-Object Name, ProcessId, ExecutablePath, CommandLine, CreationDate
  )

  [ordered]@{
    processes = $processes
    connections = $connections
    bootstrapLog = Get-FileState -Path (Join-Path $appData 'bootstrap.log') -Lines 80
    startupProfile = Get-FileState -Path (Join-Path $appData 'logs\startup-profile.jsonl') -Lines 120
    mainLog = Get-FileState -Path (Join-Path $appData 'logs\main.log') -Lines 40
    apiLog = Get-FileState -Path (Join-Path $appData 'logs\api.log') -Lines 40
    startupStdout = Get-FileState -Path (Join-Path $root 'aglit-startup-stdout.log') -Lines 40
    startupStderr = Get-FileState -Path (Join-Path $root 'aglit-startup-stderr.log') -Lines 20
  } | ConvertTo-Json -Depth 8
}
