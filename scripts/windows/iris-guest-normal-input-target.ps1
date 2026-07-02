$ErrorActionPreference = 'Stop'

function Write-JsonLine {
  param([Parameter(Mandatory = $true)] [object] $Value)
  $Value | ConvertTo-Json -Compress -Depth 4
}

$before = Get-Process |
  Where-Object {
    $_.ProcessName -in @('WerFault', 'notepad', 'chrome', 'cmd', 'powershell') -or
    $_.MainWindowTitle -match 'Application Error|Notepad|cmd.exe|PowerShell'
  } |
  Select-Object Id, ProcessName, MainWindowTitle

Get-Process -Name WerFault -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
Get-Process -Name chrome -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
Start-Sleep -Milliseconds 500
Get-Process -Name WerFault -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue

$notepad = Start-Process -FilePath "$env:WINDIR\System32\notepad.exe" -PassThru
Start-Sleep -Milliseconds 900
Get-Process -Name WerFault -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue

$after = Get-Process |
  Where-Object {
    $_.Id -eq $notepad.Id -or
    $_.ProcessName -in @('WerFault', 'notepad', 'chrome', 'cmd', 'powershell') -or
    $_.MainWindowTitle -match 'Application Error|Notepad|cmd.exe|PowerShell'
  } |
  Select-Object Id, ProcessName, MainWindowTitle

Write-JsonLine ([ordered]@{
  ok = $true
  action = 'prepared-normal-notepad-target'
  before = $before
  notepadPid = $notepad.Id
  after = $after
})
