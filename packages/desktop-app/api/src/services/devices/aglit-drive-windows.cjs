'use strict';
const functions = String.raw`$ErrorActionPreference = 'Stop'
$driveLabel = if ($env:AGLIT_DRIVE_LABEL) { $env:AGLIT_DRIVE_LABEL } else { 'Aglit Drive' }
[Console]::OutputEncoding = New-Object Text.UTF8Encoding($false)
Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class AglitDriveNative {
 [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
 public static extern uint QueryDosDevice(string name, StringBuilder target, int size);
}
'@
function Get-AglitDriveTarget([string]$letter) {
 $buffer = New-Object Text.StringBuilder 32768
 if ([AglitDriveNative]::QueryDosDevice($letter + ':', $buffer, $buffer.Capacity) -eq 0) { return $null }
 return $buffer.ToString()
}
function Select-AglitDrive([string]$root, [scriptblock]$query, [scriptblock]$label) {
 $letters = @('S','A','G','V','W','X','Y','Z')
 foreach ($letter in $letters) {
  $target = & $query $letter
  if ($target -and $target.TrimEnd('\') -ieq ('\??\' + $root.TrimEnd('\'))) { return $letter }
 }
 foreach ($letter in $letters) {
  $existingLabel = & $label $letter
  if (-not (& $query $letter) -and (-not $existingLabel -or $existingLabel -eq $driveLabel)) { return $letter }
 }
 return $null
}
function Set-AglitShortcut([string]$file, [string]$target, [string]$arguments) {
 $shell = New-Object -ComObject WScript.Shell
 if (Test-Path -LiteralPath $file) {
  $existing = $shell.CreateShortcut($file)
  if ($existing.Description -eq $driveLabel -and $existing.TargetPath -ieq (Join-Path $target 'folder-sync') -and $existing.Arguments -eq '' -and $arguments -eq '') {
   $existing.TargetPath = $target; $existing.Save(); return 'updated'
  }
  if ($existing.TargetPath -ine $target -or $existing.Arguments -cne $arguments) { return 'collision' }
  return 'unchanged'
 }
 $temporary = Join-Path ([IO.Path]::GetDirectoryName($file)) ('.aglit-drive-' + [guid]::NewGuid().ToString() + '.lnk')
 try {
  $link = $shell.CreateShortcut($temporary)
  $link.TargetPath = $target; $link.Arguments = $arguments
  $link.Description = $driveLabel; $link.WindowStyle = 7
  $link.Save()
  try { [IO.File]::Move($temporary, $file) } catch {
   if (-not (Test-Path -LiteralPath $file)) { throw }
   $existing = $shell.CreateShortcut($file)
   if ($existing.TargetPath -ine $target -or $existing.Arguments -cne $arguments) { return 'collision' }
   return 'unchanged'
  }
  return 'created'
 } finally { if (Test-Path -LiteralPath $temporary -PathType Leaf) { [IO.File]::Delete($temporary) } }
}
function Set-AglitStartupShortcut([string]$file, [string]$target, [string]$arguments, [string]$root) {
 if (Test-Path -LiteralPath $file -PathType Leaf) {
  $link = (New-Object -ComObject WScript.Shell).CreateShortcut($file)
  if ($link.Description -eq $driveLabel -and $link.TargetPath -ieq $target -and
      $link.Arguments -match '^[SAGVWXYZ]: "([^"]+)"$' -and ($matches[1] -ieq $root -or $matches[1] -ieq (Join-Path $root 'folder-sync'))) {
   if ($link.Arguments -cne $arguments) { $link.Arguments = $arguments; $link.Save(); return 'updated' }
  }
 }
 return Set-AglitShortcut $file $target $arguments
}
`;
const script = functions + String.raw`
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
if ($sid -in @('S-1-5-18','S-1-5-19','S-1-5-20')) {
 @{status='skipped';reason='service-account'} | ConvertTo-Json -Compress; exit 0
}
$root = [IO.Path]::GetFullPath($env:AGLIT_DRIVE_ROOT).TrimEnd('\')
if (-not (Test-Path -LiteralPath $root -PathType Container)) { throw 'Aglit Drive folder unavailable' }
$lettersKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\DriveIcons'
$query = {param($letter) Get-AglitDriveTarget $letter}
$label = {param($letter)
 $key = Join-Path $lettersKey ($letter + '\DefaultLabel')
 if (Test-Path -LiteralPath $key) { (Get-Item -LiteralPath $key).GetValue('') }
}
$subst = Join-Path $env:SystemRoot 'System32\subst.exe'
# Retarget only our signed-in user's exact old mapping and owned startup link.
$startup = [Environment]::GetFolderPath('Startup')
$startupFile = if ($startup) { Join-Path $startup ($driveLabel + '.lnk') }
if ($startupFile -and (Test-Path -LiteralPath $startupFile -PathType Leaf)) {
 $owned = (New-Object -ComObject WScript.Shell).CreateShortcut($startupFile)
 $legacy = Join-Path $root 'folder-sync'
 if ($owned.Description -eq $driveLabel -and $owned.TargetPath -ieq $subst -and $owned.Arguments -match '^([SAGVWXYZ]): "([^"]+)"$' -and $matches[2] -ieq $legacy) {
  $oldLetter = $matches[1]
  $oldTarget = Get-AglitDriveTarget $oldLetter
  if ($oldTarget -and $oldTarget.TrimEnd('\') -ieq ('\??\' + $legacy) -and (& $label $oldLetter) -eq $driveLabel) {
   & $subst ($oldLetter + ':') /D | Out-Null
   if ($LASTEXITCODE -ne 0) { throw 'Cannot replace old Aglit Drive mapping' }
   & $subst ($oldLetter + ':') $root | Out-Null
   if ($LASTEXITCODE -ne 0) { & $subst ($oldLetter + ':') $legacy | Out-Null; throw 'Cannot install flat Aglit Drive mapping' }
  }
 }
}
$letter = Select-AglitDrive $root $query $label
$desktop = [Environment]::GetFolderPath('Desktop')
$desktopStatus = if ($desktop -and (Test-Path -LiteralPath $desktop -PathType Container)) {
 Set-AglitShortcut (Join-Path $desktop ($driveLabel + '.lnk')) $root ''
} else { 'unavailable' }
if (-not $letter) {
 @{status='partial';reason='no-free-drive-letter';shortcut=$desktopStatus;root=$root} | ConvertTo-Json -Compress; exit 0
}
$target = Get-AglitDriveTarget $letter
if (-not $target) {
 & $subst ($letter + ':') $root | Out-Null
 if ($LASTEXITCODE -ne 0) { throw 'Aglit Drive letter became unavailable' }
}
if ((Get-AglitDriveTarget $letter).TrimEnd('\') -ine ('\??\' + $root)) { throw 'Aglit Drive mapping changed' }
$labelKey = Join-Path $lettersKey ($letter + '\DefaultLabel')
$priorLabel = if (Test-Path -LiteralPath $labelKey) { (Get-Item -LiteralPath $labelKey).GetValue('') }
if (-not $priorLabel -or $priorLabel -eq $driveLabel) {
 New-Item -Path $labelKey -Force | Out-Null
 Set-Item -LiteralPath $labelKey -Value $driveLabel
}
$startup = [Environment]::GetFolderPath('Startup')
$startupStatus = if ($startup -and (Test-Path -LiteralPath $startup -PathType Container)) {
 Set-AglitStartupShortcut (Join-Path $startup ($driveLabel + '.lnk')) $subst (($letter + ': "') + $root + '"') $root
} else { 'unavailable' }
# Retire only our exact previous manual prototype, never an unrelated Run value.
$runKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
$old = (Get-ItemProperty -LiteralPath $runKey -Name AglitDriveFolder -ErrorAction SilentlyContinue).AglitDriveFolder
$oldCode = '$p=Join-Path $env:USERPROFILE ''aglit-ai\folder-sync''; if ((Test-Path -LiteralPath $p -PathType Container) -and -not (Test-Path -LiteralPath ''S:\'')) { & (Join-Path $env:SystemRoot ''System32\subst.exe'') ''S:'' $p }'
$oldCommand = '"{0}" -NoProfile -NonInteractive -WindowStyle Hidden -Command "{1}"' -f (Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'),$oldCode
if ($driveLabel -eq 'Aglit Drive' -and $startupStatus -in @('created','unchanged','updated') -and $old -ceq $oldCommand) {
 Remove-ItemProperty -LiteralPath $runKey -Name AglitDriveFolder
}
$status = if ($desktopStatus -eq 'collision' -or $startupStatus -in @('collision','unavailable')) { 'partial' } else { 'ready' }
@{status=$status;drive=($letter+':\');root=$root;shortcut=$desktopStatus;startup=$startupStatus} | ConvertTo-Json -Compress
`;
module.exports = {functions,script};
