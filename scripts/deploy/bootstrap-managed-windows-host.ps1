param(
  [Parameter(Mandatory = $true)][string]$HostUser,
  [string]$WifiProfileName = '',
  [Parameter(Mandatory = $true)][string]$ManagedDeviceId,
  [Parameter(Mandatory = $true)][string]$ManagedDeviceName,
  [Parameter(Mandatory = $true)][string]$ManagedDevicePrivateKeyBase64,
  [Parameter(Mandatory = $true)][string]$ManagedModelProviderConfigurationBase64,
  [Parameter(Mandatory = $true)][string]$ManagedModelProviderScriptBase64,
  [Parameter(Mandatory = $true)][string]$GithubCliInstallerScriptBase64,
  [Parameter(Mandatory = $true)][string]$HostHardeningScriptBase64
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
if ($env:USERNAME -ine $HostUser) {
  throw 'Bootstrap must run as the registered Windows runtime account.'
}
. ([ScriptBlock]::Create([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($ManagedModelProviderScriptBase64))))
$modelPreset = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($ManagedModelProviderConfigurationBase64)) | ConvertFrom-Json
Assert-ManagedModelProviderPreset -DeviceId $ManagedDeviceId -Preset $modelPreset
$keyBytes = [Convert]::FromBase64String($ManagedDevicePrivateKeyBase64)
$keyPem = [Text.Encoding]::UTF8.GetString($keyBytes)
if ($keyPem -notmatch '-----BEGIN (RSA )?PRIVATE KEY-----') {
  throw 'Managed identity is not a PEM private key.'
}
$userData = Join-Path $env:APPDATA 'Aglit AI'
$keyPath = Join-Path $userData 'app-rsa-key.pem'
if (Test-Path -LiteralPath $keyPath) {
  $existing = (Get-Content -LiteralPath $keyPath -Raw).Replace("`r`n", "`n").Trim()
  if ($existing -cne $keyPem.Replace("`r`n", "`n").Trim()) {
    throw 'Existing runtime identity differs from the registered identity; it was preserved.'
  }
}

$hardening = [ScriptBlock]::Create([Text.Encoding]::UTF8.GetString(
  [Convert]::FromBase64String($HostHardeningScriptBase64)))
$hostParams = @{ HostUser = $HostUser }
if (-not [string]::IsNullOrWhiteSpace($WifiProfileName)) {
  $hostParams.WifiProfileName = $WifiProfileName
}
& $hardening @hostParams

$githubCliInstaller = [ScriptBlock]::Create([Text.Encoding]::UTF8.GetString(
  [Convert]::FromBase64String($GithubCliInstallerScriptBase64)))
& $githubCliInstaller

# Preserve an existing browser and its profiles. Only install the signed vendor MSI.
$chromePaths = @(
  (Join-Path $env:ProgramFiles 'Google\Chrome\Application\chrome.exe'),
  (Join-Path ${env:ProgramFiles(x86)} 'Google\Chrome\Application\chrome.exe'),
  (Join-Path $env:LOCALAPPDATA 'Google\Chrome\Application\chrome.exe')
)
$chrome = $chromePaths | Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } | Select-Object -First 1
$restartNeeded = $false
if (-not $chrome) {
  $installer = Join-Path $env:TEMP ('aglit-chrome-' + [guid]::NewGuid().ToString('N') + '.msi')
  try {
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
    Invoke-WebRequest -Uri 'https://dl.google.com/dl/chrome/install/googlechromestandaloneenterprise64.msi' -OutFile $installer -UseBasicParsing -TimeoutSec 300
    $signature = Get-AuthenticodeSignature -LiteralPath $installer
    if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notmatch 'Google (LLC|Inc)') {
      throw 'Chrome installer signature is invalid; installation refused.'
    }
    $process = Start-Process -FilePath 'msiexec.exe' -ArgumentList @('/i', ('"' + $installer + '"'), '/qn', '/norestart') -Wait -PassThru
    if ($process.ExitCode -notin @(0, 3010)) { throw "Chrome installation failed: $($process.ExitCode)" }
    $restartNeeded = $process.ExitCode -eq 3010
    $chrome = $chromePaths | Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } | Select-Object -First 1
    if (-not $chrome) { throw 'Chrome installation produced no executable.' }
  } finally {
    Remove-Item -LiteralPath $installer -Force -ErrorAction SilentlyContinue
  }
}

New-Item -ItemType Directory -Path $userData -Force | Out-Null
if (-not (Test-Path -LiteralPath $keyPath)) { [IO.File]::WriteAllBytes($keyPath, $keyBytes) }
Set-ManagedModelProviderProfile -ProfilePath $userData -DeviceId $ManagedDeviceId -Preset $modelPreset -DeviceName $ManagedDeviceName

foreach ($name in @('sshd', 'Tailscale')) {
  $service = Get-Service -Name $name -ErrorAction Stop
  if ($service.Status -ne 'Running' -or $service.StartType -ne 'Automatic') {
    throw "$name is not running with automatic startup."
  }
}
if ((Get-ScheduledTask -TaskName 'Aglit Keep Awake' -ErrorAction Stop).State -ne 'Running') {
  throw 'Host keep-awake task is not running.'
}
if (-not [string]::IsNullOrWhiteSpace($WifiProfileName)) {
  $wifi = netsh wlan show profile name="$WifiProfileName"
  if ($LASTEXITCODE -ne 0 -or ($wifi -join "`n") -notmatch 'Connect automatically') {
    throw 'The selected Wi-Fi profile did not verify automatic reconnect.'
  }
}
[ordered]@{
  status = 'host-prepared'
  runtimeTarget = 'host'
  host = $env:COMPUTERNAME
  managedDeviceId = $ManagedDeviceId
  chromePath = $chrome
  identityPath = $keyPath
  restartNeeded = $restartNeeded
  appInstallRequired = $true
  bootstrapComplete = $false
  nextAction = 'Install the complete managed Windows app, then pass authenticated gateway, public tunnel, canonical team/workspace, and Chrome extension readiness. Host preparation alone does not make the computer available in Console.'
} | ConvertTo-Json -Compress
