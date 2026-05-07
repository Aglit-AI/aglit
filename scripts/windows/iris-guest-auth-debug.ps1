$cred = New-Object System.Management.Automation.PSCredential(
  'aglit',
  (ConvertTo-SecureString 'REDACTED_GUEST_PASSWORD' -AsPlainText -Force)
)

Invoke-Command -VMName 'Aglit-Windows-VM' -Credential $cred -ScriptBlock {
  $runtimeProfileRoot = 'C:\Users\User'
  $runtimeAppData = Join-Path $runtimeProfileRoot 'AppData\Roaming'
  $appDataDir = Join-Path $runtimeAppData 'Aglit AI'
  $securityDir = Join-Path $appDataDir 'security'
  $sessionsDir = Join-Path $appDataDir 'sessions'
  $usersDir = Join-Path $appDataDir 'users'

  $oauthFiles = @()
  if (Test-Path $sessionsDir) {
    $oauthFiles = @(
      Get-ChildItem $sessionsDir -File -ErrorAction SilentlyContinue |
        Select-Object Name, FullName, Length, LastWriteTime
    )
  }

  $userFiles = @()
  if (Test-Path $usersDir) {
    $userFiles = @(
      Get-ChildItem $usersDir -File -Recurse -ErrorAction SilentlyContinue |
        Select-Object Name, FullName, Length, LastWriteTime
    )
  }

  $interestingFiles = @(
    (Join-Path $sessionsDir 'oauth-storage.json'),
    (Join-Path $securityDir 'master-password-state.json'),
    (Join-Path $usersDir 'google_100000000000000000001.json'),
    (Join-Path $usersDir 'default-user.json')
  )

  $contents = [ordered]@{}
  foreach ($file in $interestingFiles) {
    if (Test-Path $file) {
      $contents[$file] = [string](Get-Content $file -Raw)
    }
  }

  [ordered]@{
    User = (whoami)
    ProcessRuntimeProfileRoot = $runtimeProfileRoot
    AppDataDir = $appDataDir
    SessionsDirExists = (Test-Path $sessionsDir)
    UsersDirExists = (Test-Path $usersDir)
    OAuthFiles = $oauthFiles
    UserFiles = $userFiles
    FileContents = $contents
  } | ConvertTo-Json -Depth 6
}
