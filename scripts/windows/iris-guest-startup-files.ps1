$password = ConvertTo-SecureString 'REDACTED_GUEST_PASSWORD' -AsPlainText -Force
$credentialCandidates = @('User', 'aglit')
$scriptBlock = {
  $runtimeUser = (Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon').DefaultUserName
  $usersRoot = 'C:\Users'
  $runtimeProfileRoot = Get-ChildItem -Path $usersRoot -Directory -ErrorAction SilentlyContinue |
    Where-Object { $_.Name -ieq $runtimeUser -or $_.Name -like "$runtimeUser.*" } |
    Sort-Object Name |
    Select-Object -First 1 -ExpandProperty FullName
  $startupDir = Join-Path $runtimeProfileRoot 'AppData\Roaming\Microsoft\Windows\Start Menu\Programs\Startup'
  $startupCmd = Join-Path $startupDir 'Start Aglit AI Prod.cmd'
  $startupPs1 = Join-Path $startupDir 'Start Aglit AI Prod.ps1'
  [ordered]@{
    RuntimeUser = $runtimeUser
    RuntimeProfileRoot = $runtimeProfileRoot
    StartupCmdExists = (Test-Path -LiteralPath $startupCmd)
    StartupCmd = if (Test-Path -LiteralPath $startupCmd) { [string](Get-Content -LiteralPath $startupCmd -Raw) } else { $null }
    StartupPs1Exists = (Test-Path -LiteralPath $startupPs1)
    StartupPs1 = if (Test-Path -LiteralPath $startupPs1) { [string](Get-Content -LiteralPath $startupPs1 -Raw) } else { $null }
  } | ConvertTo-Json -Depth 4
}

$lastError = $null
foreach ($userName in $credentialCandidates) {
  try {
    $cred = New-Object System.Management.Automation.PSCredential($userName, $password)
    Invoke-Command -VMName 'Aglit-Windows-VM' -Credential $cred -ScriptBlock $scriptBlock
    return
  } catch {
    $lastError = $_
  }
}
throw $lastError
