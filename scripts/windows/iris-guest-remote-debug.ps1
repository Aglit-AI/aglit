$cred = New-Object System.Management.Automation.PSCredential(
  'aglit',
  (ConvertTo-SecureString 'REDACTED_GUEST_PASSWORD' -AsPlainText -Force)
)

Invoke-Command -VMName 'Aglit-Windows-VM' -Credential $cred -ScriptBlock {
  $appDataDir = Join-Path $env:APPDATA 'Aglit AI'
  $logDir = Join-Path $appDataDir 'logs'
  $mainLog = Join-Path $logDir 'main.log'
  $remoteAccessDir = Join-Path $appDataDir 'remote-access'
  $mappingsFile = Join-Path $remoteAccessDir 'mappings.json'

  $logTail = @()
  if (Test-Path $mainLog) {
    $logTail = @(
      Select-String -Path $mainLog -Pattern 'remote-access|remote access|cloudflared|cloudflare|tunnel|anywhere access|49118|49117' -CaseSensitive:$false |
        Select-Object -Last 120 |
        ForEach-Object { $_.Line }
    )
  }

  [ordered]@{
    User = (whoami)
    CloudflaredProcesses = @(
      Get-Process -ErrorAction SilentlyContinue |
        Where-Object { $_.ProcessName -like 'cloudflared*' } |
        Select-Object ProcessName, Id, Path
    )
    RemoteAccessDirExists = (Test-Path $remoteAccessDir)
    MappingsFileExists = (Test-Path $mappingsFile)
    MappingsFileContent = if (Test-Path $mappingsFile) { [string](Get-Content $mappingsFile -Raw) } else { $null }
    MatchingLogLines = $logTail
  } | ConvertTo-Json -Depth 6
}
