param(
  [Parameter(Mandatory=$true)][string]$AppRoot,
  [Parameter(Mandatory=$true)][string]$SdkConfigPath,
  [datetime]$ObservedBefore = (Get-Date),
  [ValidateRange(1,8)][int]$MaxRemovals = 4,
  [System.IO.FileStream]$ResourcesInstallLock,
  [switch]$DryRun
)
$ErrorActionPreference = 'Stop'
# Archives are install inputs, never a serving generation or rollback bundle.
# Keep payloads/results/logs, unknown files, and every unfinished/owned attempt.
$expectedAppRoot = Join-Path $env:USERPROFILE 'Apps\Aglit AI Prod'
if ([IO.Path]::GetFullPath($AppRoot).TrimEnd('\') -ine $expectedAppRoot) { throw 'Unknown staging owner.' }
$staging = Join-Path $env:LOCALAPPDATA 'Aglit AI\ManagedStaging'
$expectedSdk = Join-Path $env:APPDATA 'Aglit AI\ipc\sdk-ipc.json'
if ([IO.Path]::GetFullPath($SdkConfigPath) -ine $expectedSdk) { throw 'Unknown runtime state owner.' }
foreach ($path in @($AppRoot, (Join-Path $AppRoot 'resources'), $staging)) {
  for ($p = $path; $p; $p = [IO.Path]::GetDirectoryName($p)) {
    if ((Get-Item -LiteralPath $p -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Aliased staging owner.' }
  }
}
$lockPath = Join-Path $AppRoot 'resources.managed-install.lock'
$ownedLock = $null
if ($ResourcesInstallLock) {
  if ($ResourcesInstallLock.Name -ine $lockPath -or -not $ResourcesInstallLock.CanWrite -or
      $ResourcesInstallLock.SafeFileHandle.IsClosed -or $ResourcesInstallLock.SafeFileHandle.IsInvalid) { throw 'Unknown installer lease.' }
} else {
  # Existing installer mutex only; never create a replacement lease.
  $ownedLock = [IO.File]::Open($lockPath, [IO.FileMode]::Open, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None)
}
try {
if (-not ('Aglit.ManagedStagingArchiveV1' -as [type])) {
  Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;
namespace Aglit {
  public static class ManagedStagingArchiveV1 {
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    private static extern SafeFileHandle CreateFile(string path, uint access, uint sharing,
      IntPtr security, uint creation, uint flags, IntPtr template);
    [DllImport("kernel32.dll", SetLastError=true)]
    private static extern bool SetFileInformationByHandle(SafeFileHandle handle, int information,
      byte[] data, uint length);
    public static SafeFileHandle Open(string path) {
      var info = new FileInfo(path);
      if ((info.Attributes & (FileAttributes.ReparsePoint | FileAttributes.Directory)) != 0)
        throw new IOException("Not a regular staging archive.");
      var handle = CreateFile(path, 0x10000, 0, IntPtr.Zero, 3, 0x00200000, IntPtr.Zero);
      if (handle.IsInvalid) { handle.Dispose(); throw new IOException("Staging archive has an open owner or is inaccessible."); }
      return handle;
    }
    public static void Retire(SafeFileHandle handle) {
      // FILE_DISPOSITION_INFO acts on the held identity, never a reopened pathname.
      if (!SetFileInformationByHandle(handle, 4, new byte[] {1}, 1))
        throw new IOException("Native staging archive retirement failed.");
    }
  }
}
'@
}
function Get-StagingReferences {
  $config = Get-Content -LiteralPath $SdkConfigPath -Raw | ConvertFrom-Json
  if ([string]::IsNullOrWhiteSpace([string]$config.token)) { throw 'Missing local runtime credential.' }
  $status = Invoke-RestMethod -Uri 'http://127.0.0.1:49118/__aglit/deploy/status' -Headers @{'x-aglit-sdk-authorization'=[string]$config.token} -TimeoutSec 10
  $s = $status.supervisor
  if ($status.success -ne $true -or -not $s.activeGenerationId -or -not $s.process.appPath -or
      $null -eq $s.generations -or $null -eq $s.sessionPins) { throw 'Runtime ownership unavailable.' }
  $active = $s.generations.PSObject.Properties[[string]$s.activeGenerationId]
  if ($null -eq $active -or $active.Value.lastHealth.ok -ne $true) { throw 'Serving runtime is not healthy.' }
  foreach ($pin in @($s.sessionPins.PSObject.Properties)) {
    if (-not $s.generations.PSObject.Properties[[string]$pin.Value]) { throw 'Unknown generation pin.' }
  }
  $references = @([string]$s.process.appPath)
  foreach ($g in @($s.generations.PSObject.Properties)) {
    if (-not $g.Value.appPath) { throw 'Unknown generation path.' }
    $references += [string]$g.Value.appPath
  }
  $processes = @(Get-CimInstance Win32_Process -ErrorAction Stop)
  if (-not $processes.Count) { throw 'Process inventory unavailable.' }
  foreach ($p in $processes) {
    if ($p.Name -match '^(node|electron|Aglit AI|powershell|pwsh|cmd|tar|7z)\.exe$' -and
        (-not $p.ExecutablePath -or -not $p.CommandLine)) { throw 'Relevant process ownership unavailable.' }
    $references += [string]$p.ExecutablePath
    $references += [string]$p.CommandLine
  }
  return $references
}
  $before = [IO.DriveInfo]::new([IO.Path]::GetPathRoot($AppRoot)).AvailableFreeSpace
  $results = @(); $removed = 0
  $budget = [Diagnostics.Stopwatch]::StartNew()
  $null = @(Get-StagingReferences)
  foreach ($file in @(Get-ChildItem -LiteralPath $staging -File -Force | Sort-Object LastWriteTimeUtc)) {
    if ($file.Name -cnotmatch '^managed-(?:runtime|resources|fast)-[a-f0-9]{32}\.tar(?:\.gz)?$') { continue }
    $reason = $null; $handle = $null
    try {
      if ($removed -ge $MaxRemovals -or $budget.Elapsed.TotalSeconds -ge 45) { $reason = 'batch-budget' }
      elseif ($file.LastWriteTime -ge $ObservedBefore) { $reason = 'new-install-input' }
      else {
        $resultPath = $file.FullName + '.install-result.json'
        if (-not (Test-Path -LiteralPath $resultPath -PathType Leaf)) { $reason = 'missing-completion-result' }
        else {
          $resultFile = Get-Item -LiteralPath $resultPath -Force
          if ($resultFile.Attributes -band [IO.FileAttributes]::ReparsePoint -or $resultFile.Length -gt 1048576) { throw 'Unknown completion result.' }
          $result = Get-Content -LiteralPath $resultPath -Raw | ConvertFrom-Json
          if ([string]$result.status -cnotin @('ok','failed')) { $reason = 'unfinished-install' }
        }
      }
      if (-not $reason) {
        $references = @(Get-StagingReferences)
        if (@($references | Where-Object { $_.IndexOf($file.FullName,[StringComparison]::OrdinalIgnoreCase) -ge 0 }).Count) { $reason = 'live-install-reference' }
      }
      if (-not $reason) {
        $handle = [Aglit.ManagedStagingArchiveV1]::Open($file.FullName)
        # Re-read live selections while holding the archive's exclusive identity.
        $references = @(Get-StagingReferences)
        if (@($references | Where-Object { $_.IndexOf($file.FullName,[StringComparison]::OrdinalIgnoreCase) -ge 0 }).Count) { $reason = 'live-install-reference-recheck' }
        elseif (-not $DryRun) { [Aglit.ManagedStagingArchiveV1]::Retire($handle); $removed++ }
      }
      $results += [ordered]@{name=$file.Name;bytes=$file.Length;action=$(if($reason){'keep'}elseif($DryRun){'eligible'}else{'removed'});reason=$reason}
    } catch { $results += [ordered]@{name=$file.Name;action='keep';reason='native-or-owner-check-failed'} }
    finally { if ($handle) { $handle.Dispose() } }
  }
  [ordered]@{kind='managed-windows-staging-retention-v1';beforeFreeBytes=$before;afterFreeBytes=([IO.DriveInfo]::new([IO.Path]::GetPathRoot($AppRoot)).AvailableFreeSpace);removed=$removed;results=$results} | ConvertTo-Json -Depth 5 -Compress
} finally { if ($ownedLock) { $ownedLock.Dispose() } }
