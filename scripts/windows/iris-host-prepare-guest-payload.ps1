$vmName = 'Aglit-Windows-VM'
$stageRoot = 'C:\Users\aglit\win-unpacked-stage'
$zipPath = 'C:\Users\aglit\aglit-iris-openai.zip'

if (-not (Test-Path $stageRoot)) {
  throw "Stage root not found: $stageRoot"
}

$guestService = Get-VMIntegrationService -VMName $vmName -Name 'Guest Service Interface' -ErrorAction Stop
if (-not $guestService.Enabled) {
  Enable-VMIntegrationService -VMName $vmName -Name 'Guest Service Interface'
}

if (Test-Path $zipPath) {
  Remove-Item -Force $zipPath
}

Compress-Archive -Path (Join-Path $stageRoot '*') -DestinationPath $zipPath -Force

[ordered]@{
  GuestServiceEnabled = (Get-VMIntegrationService -VMName $vmName -Name 'Guest Service Interface').Enabled
  ZipExists = (Test-Path $zipPath)
  ZipSize = if (Test-Path $zipPath) { (Get-Item $zipPath).Length } else { 0 }
} | ConvertTo-Json
