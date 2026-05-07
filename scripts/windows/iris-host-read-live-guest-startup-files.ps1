$ErrorActionPreference = 'Stop'

$vmName = 'Aglit-Windows-VM'
$cred = New-Object System.Management.Automation.PSCredential(
  'aglit',
  (ConvertTo-SecureString 'REDACTED_GUEST_PASSWORD' -AsPlainText -Force)
)

Invoke-Command -VMName $vmName -Credential $cred -ScriptBlock {
  function Get-FileState {
    param([string]$Path, [int]$Lines = 80)
    if (-not (Test-Path -LiteralPath $Path)) {
      return [ordered]@{ path = $Path; exists = $false }
    }
    $item = Get-Item -LiteralPath $Path
    return [ordered]@{
      path = $Path
      exists = $true
      length = $item.Length
      lastWriteTimeUtc = $item.LastWriteTimeUtc.ToString('o')
      tail = @(Get-Content -LiteralPath $Path -Tail $Lines -ErrorAction SilentlyContinue)
    }
  }

  $root = 'C:\Users\User'
  $appData = Join-Path $root 'AppData\Roaming\Aglit AI'

  [ordered]@{
    bootstrapLog = Get-FileState -Path (Join-Path $appData 'bootstrap.log') -Lines 80
    startupProfile = Get-FileState -Path (Join-Path $appData 'logs\startup-profile.jsonl') -Lines 120
    mainLog = Get-FileState -Path (Join-Path $appData 'logs\main.log') -Lines 40
    apiLog = Get-FileState -Path (Join-Path $appData 'logs\api.log') -Lines 40
    startupStdout = Get-FileState -Path (Join-Path $root 'aglit-startup-stdout.log') -Lines 40
    startupStderr = Get-FileState -Path (Join-Path $root 'aglit-startup-stderr.log') -Lines 20
    installStdout = Get-FileState -Path (Join-Path $root 'aglit-install-launch-stdout.log') -Lines 40
    installStderr = Get-FileState -Path (Join-Path $root 'aglit-install-launch-stderr.log') -Lines 20
  } | ConvertTo-Json -Depth 8
}
