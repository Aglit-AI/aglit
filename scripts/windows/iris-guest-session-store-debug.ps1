$cred = New-Object System.Management.Automation.PSCredential(
  'aglit',
  (ConvertTo-SecureString 'REDACTED_GUEST_PASSWORD' -AsPlainText -Force)
)

Invoke-Command -VMName 'Aglit-Windows-VM' -Credential $cred -ScriptBlock {
  $appDataDir = Join-Path $env:APPDATA 'Aglit AI'
  $sessionsDir = Join-Path $appDataDir 'sessions'

  $top = @()
  if (Test-Path $sessionsDir) {
    $top = @(
      Get-ChildItem -Force $sessionsDir -ErrorAction SilentlyContinue |
        Select-Object Name, FullName, Mode, Length, LastWriteTime
    )
  }

  $oauthMatches = @()
  if (Test-Path $sessionsDir) {
    $oauthMatches = @(
      Get-ChildItem -Force $sessionsDir -Recurse -ErrorAction SilentlyContinue |
        Where-Object { $_.Name -match 'oauth|session|user' } |
        Select-Object Name, FullName, Mode, Length, LastWriteTime
    )
  }

  [ordered]@{
    AppDataDir = $appDataDir
    SessionsDirExists = (Test-Path $sessionsDir)
    Top = $top
    OauthMatches = $oauthMatches
  } | ConvertTo-Json -Depth 6
}
