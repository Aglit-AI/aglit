$ErrorActionPreference = 'Stop'

$vmName = 'Aglit-Windows-VM'
$hostSource = 'C:\Users\aglit\app.asar.new'
$guestDest = 'C:\Users\aglit.WINDEV2407EVAL\Apps\Aglit AI Prod\resources\app.asar'
$guestTemp = "C:\Users\aglit.WINDEV2407EVAL\AppData\Local\Temp\app-$([guid]::NewGuid().ToString('N')).asar.new"
$guestAppExe = 'C:\Users\aglit.WINDEV2407EVAL\Apps\Aglit AI Prod\Aglit AI.exe'

if (-not (Test-Path $hostSource)) {
  throw "Host source not found: $hostSource"
}

$guestService = Get-VMIntegrationService -VMName $vmName -Name 'Guest Service Interface' -ErrorAction Stop
if (-not $guestService.Enabled) {
  Enable-VMIntegrationService -VMName $vmName -Name 'Guest Service Interface'
}

$cred = New-Object System.Management.Automation.PSCredential(
  'aglit',
  (ConvertTo-SecureString 'REDACTED_GUEST_PASSWORD' -AsPlainText -Force)
)

Invoke-Command -VMName $vmName -Credential $cred -ScriptBlock {
  param($tempPath)
  $tempDir = Split-Path -Parent $tempPath
  if (-not (Test-Path $tempDir)) {
    New-Item -ItemType Directory -Path $tempDir -Force | Out-Null
  }
  Get-Process -Name 'Aglit AI' -ErrorAction SilentlyContinue | Stop-Process -Force
  Get-Process -Name 'cloudflared' -ErrorAction SilentlyContinue | Stop-Process -Force
} -ArgumentList $guestTemp | Out-Null

Copy-VMFile -Name $vmName -SourcePath $hostSource -DestinationPath $guestTemp -CreateFullPath -FileSource Host -Force

Invoke-Command -VMName $vmName -Credential $cred -ScriptBlock {
  param($exePath, $tempPath, $destPath)
  $deadline = (Get-Date).AddSeconds(20)
  while ((Get-Process -Name 'Aglit AI' -ErrorAction SilentlyContinue) -and (Get-Date) -lt $deadline) {
    Start-Sleep -Milliseconds 500
  }
  Move-Item -Path $tempPath -Destination $destPath -Force
  Start-Process -FilePath $exePath
  Start-Sleep -Seconds 8
  [ordered]@{
    Processes = @(
      Get-Process -ErrorAction SilentlyContinue |
        Where-Object { $_.ProcessName -like 'Aglit*' -or $_.ProcessName -like 'cloudflared*' } |
        Select-Object ProcessName, Id, Path
    )
    AppAsarSize = (Get-Item $destPath).Length
  } | ConvertTo-Json -Depth 6
} -ArgumentList $guestAppExe, $guestTemp, $guestDest
