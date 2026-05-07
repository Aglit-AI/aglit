$ErrorActionPreference = 'Stop'

$vmName = 'Aglit-Windows-VM'
$cred = New-Object System.Management.Automation.PSCredential(
  'aglit',
  (ConvertTo-SecureString 'REDACTED_GUEST_PASSWORD' -AsPlainText -Force)
)

Invoke-Command -VMName $vmName -Credential $cred -ScriptBlock {
  $processes = @(
    Get-CimInstance Win32_Process -ErrorAction SilentlyContinue |
      Where-Object { $_.Name -like 'Aglit*' -or $_.CommandLine -like '*Aglit AI*' } |
      ForEach-Object {
        $proc = Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue
        [ordered]@{
          name = $_.Name
          processId = $_.ProcessId
          parentProcessId = $_.ParentProcessId
          executablePath = $_.ExecutablePath
          commandLine = $_.CommandLine
          creationDate = $_.CreationDate
          cpu = if ($proc) { $proc.CPU } else { $null }
          responding = if ($proc) { $proc.Responding } else { $null }
          mainWindowTitle = if ($proc) { $proc.MainWindowTitle } else { $null }
          threads = if ($proc) { $proc.Threads.Count } else { $null }
          handles = if ($proc) { $proc.HandleCount } else { $null }
        }
      }
  )

  $events = @()
  foreach ($logName in @('Application', 'System')) {
    try {
      $events += Get-WinEvent -FilterHashtable @{
        LogName = $logName
        StartTime = (Get-Date).AddMinutes(-30)
      } -ErrorAction SilentlyContinue |
        Where-Object {
          $_.ProviderName -like '*Application Error*' -or
          $_.ProviderName -like '*Windows Error Reporting*' -or
          $_.Message -like '*Aglit AI*' -or
          $_.Message -like '*app.asar*' -or
          $_.Message -like '*electron*'
        } |
        Select-Object -First 30 TimeCreated, ProviderName, Id, LevelDisplayName, Message
    } catch {}
  }

  $resources = 'C:\Users\User\Apps\Aglit AI Prod\resources'
  $packageJsonBytes = $null
  try {
    $asar = Join-Path $resources 'app.asar'
    $bytes = [System.IO.File]::ReadAllBytes($asar)
    $needle = [System.Text.Encoding]::UTF8.GetBytes('"main": "electron-bootstrap.js"')
    $found = $false
    for ($i = 0; $i -le $bytes.Length - $needle.Length; $i++) {
      $match = $true
      for ($j = 0; $j -lt $needle.Length; $j++) {
        if ($bytes[$i + $j] -ne $needle[$j]) {
          $match = $false
          break
        }
      }
      if ($match) {
        $found = $true
        break
      }
    }
    $packageJsonBytes = [ordered]@{ bootstrapMainStringFound = $found }
  } catch {
    $packageJsonBytes = [ordered]@{ error = $_.Exception.Message }
  }

  [ordered]@{
    nowUtc = [DateTime]::UtcNow.ToString('o')
    processes = $processes
    recentEvents = $events
    asarProbe = $packageJsonBytes
  } | ConvertTo-Json -Depth 8
}
