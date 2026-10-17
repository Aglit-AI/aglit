param(
  [Parameter(Mandatory=$true)][string]$AppRoot,
  [Parameter(Mandatory=$true)][string]$SdkConfigPath,
  [Parameter(Mandatory=$true)][string[]]$RollbackAppPaths,
  [datetime]$ObservedBefore = (Get-Date),
  [System.IO.FileStream]$ResourcesInstallLock,
  [ValidateRange(1,8)][int]$MaxRemovals = 4,
  [string[]]$CandidatePaths = @(),
  [switch]$OrphanRenderersOnly,
  [switch]$DryRun
)
$ErrorActionPreference = 'Stop'
$deployRoot = Join-Path ([IO.Path]::GetFullPath($AppRoot)) '.aglit-deploys'
function Get-ManagedLiveProcess {
  param([int]$ProcessId)
  try { return Get-Process -Id $ProcessId -ErrorAction Stop }
  catch {
    if ($_.FullyQualifiedErrorId -like 'NoProcessFoundForGivenId,*') { return $null }
    throw
  }
}
function Remove-ManagedOrphanRenderers {
  param([string]$DeployRoot, [datetime]$Before, [switch]$DryRun)
  $ownedPattern = '^' + [regex]::Escape($DeployRoot.TrimEnd('\')) + '\\(?:controllers|generations)\\deploy-[0-9]{8}-[0-9]{6}-[a-f0-9]{8}\\Aglit AI\.exe$'
  foreach ($row in @(Get-CimInstance Win32_Process -Filter "Name='Aglit AI.exe'" -ErrorAction Stop)) {
    if ([string]$row.ExecutablePath -notmatch $ownedPattern -or
        [string]$row.CommandLine -notmatch '(?:^|\s)--type=renderer(?:\s|$)' -or
        $null -eq $row.CreationDate -or $row.CreationDate -ge $Before) { continue }
    try {
      $live = Get-ManagedLiveProcess -ProcessId $row.ProcessId
      if ($null -eq $live) { continue }
      if ($live.MainModule.FileName -ine [string]$row.ExecutablePath -or
          [Math]::Abs(($live.StartTime.ToUniversalTime() - $row.CreationDate.ToUniversalTime()).TotalMilliseconds) -gt 1) { continue }
      $parent = Get-ManagedLiveProcess -ProcessId $row.ParentProcessId
      if ($null -ne $parent -and $parent.StartTime.ToUniversalTime() -le $live.StartTime.ToUniversalTime()) { continue }
      # Parent is gone or its PID was reused. Never stop descendants or other roles.
      if (-not $DryRun) { $live.Kill() }
      [pscustomobject]@{pid=$row.ProcessId;status=$(if($DryRun){'orphan'}else{'stopped-orphan-renderer'})}
    } catch {
      [pscustomobject]@{pid=$row.ProcessId;status='preserved';reason=$_.Exception.Message}
    }
  }
}

if ($OrphanRenderersOnly) {
  if ($CandidatePaths.Count) { throw 'Candidate selection is invalid for orphan-only cleanup.' }
  @(Remove-ManagedOrphanRenderers -DeployRoot $deployRoot -Before $ObservedBefore -DryRun:$DryRun) | ConvertTo-Json -Depth 3 -Compress
  return
}
$lockPath = Join-Path ([IO.Path]::GetFullPath($AppRoot)) 'resources.managed-install.lock'
$ownedLock = $null
if ($ResourcesInstallLock) {
  if ($ResourcesInstallLock.Name -ine $lockPath -or -not $ResourcesInstallLock.CanWrite -or
      $ResourcesInstallLock.SafeFileHandle.IsClosed -or $ResourcesInstallLock.SafeFileHandle.IsInvalid) { throw 'Unknown installer lease.' }
} else {
  $ownedLock = [IO.File]::Open($lockPath, [IO.FileMode]::Open, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None)
}
try {
# Only immutable managed bundles are eligible. Never walk user data or backups.
$candidates = @()
foreach ($container in @('controllers', 'generations')) {
  $parent = Join-Path $deployRoot $container
  if (Test-Path -LiteralPath $parent) {
    if ((Get-Item -LiteralPath $parent).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Deployment container is a reparse point.' }
    $candidates += @(Get-ChildItem -LiteralPath $parent -Directory | Where-Object {
      ($_.Name -cmatch '^deploy-[0-9]{8}-[0-9]{6}-[a-f0-9]{8}$' -or
       ($container -ceq 'generations' -and $_.Name -cmatch '^idle-probe-recovery-[a-f0-9]{32}$')) -and
      $_.CreationTime -lt $ObservedBefore
    })
  }
}
if ((Get-Item -LiteralPath $deployRoot).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Deployment root is a reparse point.' }
$candidates += @(Get-ChildItem -LiteralPath $deployRoot -Directory | Where-Object { $_.Name -match '^deploy-[0-9]{8}-[0-9]{6}-[a-f0-9]{8}\.stage$' -and $_.CreationTime -lt $ObservedBefore })
$selected = @($CandidatePaths | ForEach-Object { [IO.Path]::GetFullPath($_) })
foreach ($selection in $selected) {
  if (@($candidates | Where-Object { $_.FullName -ieq $selection }).Count -ne 1) { throw 'Selected bundle is not an exact inventoried managed candidate.' }
}
if (-not @($RollbackAppPaths | Where-Object { -not [string]::IsNullOrWhiteSpace($_) }).Count) { throw 'Cleanup requires an explicit rollback baseline.' }

foreach ($rollback in $RollbackAppPaths) {
  if (-not (Test-Path -LiteralPath $rollback -PathType Leaf)) { throw 'Rollback baseline is missing; cleanup skipped.' }
}

function Get-ProtectedDeploymentPaths {
  $config = Get-Content -LiteralPath $SdkConfigPath -Raw | ConvertFrom-Json
  if ([string]::IsNullOrWhiteSpace([string]$config.token)) { throw 'Missing SDK authentication for cleanup.' }
  $status = Invoke-RestMethod -Uri 'http://127.0.0.1:49118/__aglit/deploy/status' -Headers @{'x-aglit-sdk-authorization'=[string]$config.token} -TimeoutSec 10
  $s = $status.supervisor
  if ($status.success -ne $true -or [string]::IsNullOrWhiteSpace([string]$s.activeGenerationId) -or
      [string]::IsNullOrWhiteSpace([string]$s.process.appPath) -or $null -eq $s.generations -or $null -eq $s.sessionPins) { throw 'Cannot prove deployment ownership; cleanup skipped.' }
  $active = $s.generations.PSObject.Properties[[string]$s.activeGenerationId]
  if ($null -eq $active -or $active.Value.lastHealth.ok -ne $true) { throw 'Active generation is not verified healthy; cleanup skipped.' }
  $paths = @($RollbackAppPaths) + @([string]$s.process.appPath)
  $pinned = @($s.sessionPins.PSObject.Properties | ForEach-Object { [string]$_.Value })
  foreach ($id in $pinned) {
    if (-not $s.generations.PSObject.Properties[$id]) { throw 'Unknown pinned generation; cleanup skipped.' }
  }
  # Terminal records remain in supervisor history. Retain live or pinned owners,
  # but do not mistake historical stopped/failed records for live dependencies.
  foreach ($g in $s.generations.PSObject.Properties) {
    if ([string]::IsNullOrWhiteSpace([string]$g.Value.appPath)) { throw 'Missing generation path; cleanup skipped.' }
    if ($g.Name -eq $s.activeGenerationId -or $g.Name -eq $s.rollbackGenerationId -or $g.Name -in $pinned -or $g.Value.status -notin @('stopped', 'failed')) {
      $paths += [string]$g.Value.appPath
    }
  }
  # Includes helper executables and Node signers using a bundle independently.
  $processes = @(Get-CimInstance Win32_Process -ErrorAction Stop)
  if (-not $processes.Count) { throw 'Process inventory unavailable; cleanup skipped.' }
  foreach ($p in $processes) {
    if ($p.Name -match '^(node|electron|Aglit AI|powershell|pwsh|cmd)\.exe$' -and
        (-not $p.ExecutablePath -or -not $p.CommandLine)) {
      # CIM can include a process that exited while the snapshot was captured.
      # A still-live inaccessible owner remains protection; PID reuse is unknown.
      if ($null -ne (Get-ManagedLiveProcess -ProcessId $p.ProcessId)) { throw 'Runtime process ownership unavailable; preserving bundles.' }
      continue
    }
    if ($p.ExecutablePath) {
      $paths += [string]$p.ExecutablePath
      # Windows can report an executable through 8.3 directory aliases. Compare
      # its expanded path too, or a live provider can look like an unused bundle.
      $paths += [Aglit.DeploymentTreeRemovalV7]::LongPath([string]$p.ExecutablePath)
    }
    if ($p.CommandLine) {
      $paths += [string]$p.CommandLine
      foreach ($argument in [regex]::Matches([string]$p.CommandLine, '"([^"\r\n]+)"|([^\s"]+)')) {
        $value = $argument.Value.Trim('"')
        if ($value -match '^(?:[A-Za-z]:\\|\\\\)') {
          $paths += [Aglit.DeploymentTreeRemovalV7]::LongPath($value)
        }
      }
    }
  }
  # Supervisor and rollback paths can use a mixture of long and 8.3 ancestors
  # too (for example TEMP under a shortened user profile). Keep literal and
  # expanded references; comparing only a fully short candidate misses mixtures.
  foreach ($reference in @($paths)) {
    if ($reference -match '^(?:[A-Za-z]:\\|\\\\)') {
      $paths += [Aglit.DeploymentTreeRemovalV7]::LongPath([string]$reference)
    }
  }
  return $paths
}

# Delete links themselves, never their targets. .NET avoids the per-file
# PowerShell overhead on large packaged node_modules trees.
if (-not ('Aglit.DeploymentTreeRemovalV7' -as [type])) {
  Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Collections.Generic;
using System.Diagnostics;
using Microsoft.Win32.SafeHandles;
namespace Aglit {
  public static class DeploymentTreeRemovalV7 {
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    private static extern uint GetLongPathName(string path, StringBuilder result, uint size);
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    private static extern uint GetShortPathName(string path, StringBuilder result, uint size);
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    private static extern SafeFileHandle CreateFile(string path, uint access, uint sharing,
      IntPtr security, uint creation, uint flags, IntPtr template);
    [DllImport("rstrtmgr.dll", CharSet=CharSet.Unicode)]
    private static extern uint RmStartSession(out uint handle, uint flags, StringBuilder key);
    [DllImport("rstrtmgr.dll", CharSet=CharSet.Unicode)]
    private static extern uint RmRegisterResources(uint handle, uint files, string[] paths,
      uint applications, IntPtr processes, uint services, string[] serviceNames);
    [DllImport("rstrtmgr.dll")]
    private static extern uint RmGetList(uint handle, out uint needed, ref uint count,
      IntPtr processes, out uint rebootReasons);
    [DllImport("rstrtmgr.dll")]
    private static extern uint RmEndSession(uint handle);
    private static void AssertNoMappedOwners(List<string> files, Stopwatch clock) {
      if (files.Count == 0) return;
      if (clock.ElapsedMilliseconds > 45000) throw new IOException("Mapping inventory budget exhausted; preserving bundle.");
      uint session;
      if (RmStartSession(out session, 0, new StringBuilder(33)) != 0)
        throw new IOException("Mapping inventory unavailable; preserving bundle.");
      try {
        // Register the bounded bundle as one component. Microsoft documents the
        // registry writes as expensive; separate sessions per 256 files made a
        // real 7,334-file bundle exceed the native inventory budget.
        // https://learn.microsoft.com/windows/win32/api/restartmanager/nf-restartmanager-rmregisterresources
        var paths = files.ToArray();
        if (RmRegisterResources(session, (uint)paths.Length, paths, 0, IntPtr.Zero, 0, null) != 0)
          throw new IOException("Mapping inventory incomplete; preserving bundle.");
        uint needed, count = 0, reasons;
        uint status = RmGetList(session, out needed, ref count, IntPtr.Zero, out reasons);
        if (status == 234 || needed > 0) throw new IOException("Mapped dependency has a live owner; preserving bundle.");
        if (status != 0) throw new IOException("Mapping inventory failed; preserving bundle.");
        if (clock.ElapsedMilliseconds > 45000) throw new IOException("Mapping inventory budget exhausted; preserving bundle.");
      } finally { RmEndSession(session); }
    }
    public static string LongPath(string path) {
      var result = new StringBuilder(32768);
      var length = GetLongPathName(path, result, (uint)result.Capacity);
      if (length > 0 && length < result.Capacity) return result.ToString();
      // Missing command arguments may be future output paths. Preserve their
      // literal references; locked-file validation still fails closed below.
      return path;
    }
    public static string ShortPath(string path) {
      var result = new StringBuilder(32768);
      var length = GetShortPathName(path, result, (uint)result.Capacity);
      if (length == 0 || length >= result.Capacity)
        throw new IOException("Cannot inventory deployment path aliases.");
      return result.ToString();
    }
    private static void AssertDeletable(FileSystemInfo entry) {
      // Request delete access without deleting anything. Open/mapped native
      // binaries and directory handles (including a shell's cwd) must stop the
      // entire collection before we remove its first surrounding file.
      using (var handle = CreateFile(entry.FullName, 0x10000, 0, IntPtr.Zero, 3,
          0x02000000 | 0x00200000, IntPtr.Zero)) {
        if (handle.IsInvalid)
          throw new IOException("Deployment has a locked or inaccessible dependency; preserving the bundle. Path: " + entry.FullName + "; Win32 error: " + Marshal.GetLastWin32Error());
      }
    }
    private static void ValidateDirectory(DirectoryInfo directory, List<string> files, Stopwatch clock) {
      AssertDeletable(directory);
      foreach (var entry in directory.EnumerateFileSystemInfos()) {
        if (files.Count > 100000 || clock.ElapsedMilliseconds > 45000)
          throw new IOException("File/directory inventory budget exhausted; preserving bundle.");
        AssertDeletable(entry);
        if ((entry.Attributes & FileAttributes.ReparsePoint) != 0) continue;
        var child = entry as DirectoryInfo;
        if (child != null) {
          var name = child.Name.ToLowerInvariant();
          if (name == ".git" || name.StartsWith(".codex") || name.StartsWith(".hermes") ||
              name.StartsWith(".grok") || name == "codex-home" || name == "codex-proxy-home" ||
              name == "grok-home")
            throw new IOException("Embedded provider data requires migration; preserving the bundle. Path: " + child.FullName);
          ValidateDirectory(child, files, clock);
        } else if (entry.Name.Equals("history.jsonl", StringComparison.OrdinalIgnoreCase) ||
            (entry.Name.StartsWith("rollout-", StringComparison.OrdinalIgnoreCase) && entry.Name.EndsWith(".jsonl", StringComparison.OrdinalIgnoreCase)) ||
            (entry.Name.StartsWith("state_", StringComparison.OrdinalIgnoreCase) && entry.Name.ToLowerInvariant().Contains(".sqlite"))) {
          throw new IOException("Embedded provider history requires migration; preserving the bundle.");
        } else { files.Add(LongPath(entry.FullName.Substring(4))); }
      }
    }
    public static void Validate(string path) {
      AppContext.SetSwitch("Switch.System.IO.UseLegacyPathHandling", false);
      AppContext.SetSwitch("Switch.System.IO.BlockLongPaths", false);
      var root = new DirectoryInfo(@"\\?\" + Path.GetFullPath(path));
      if ((root.Attributes & FileAttributes.ReparsePoint) != 0)
        throw new IOException("Bundle root is a reparse point; preserving it.");
      var files = new List<string>();
      var clock = Stopwatch.StartNew();
      ValidateDirectory(root, files, clock);
      AssertNoMappedOwners(files, clock);
    }
    public static void Remove(string path, Action recheckOwner) {
      Validate(path);
      recheckOwner();
      var root = new DirectoryInfo(@"\\?\" + Path.GetFullPath(path));
      RemoveDirectory(root);
    }
    private static void RemoveDirectory(DirectoryInfo directory) {
      foreach (var entry in directory.EnumerateFileSystemInfos()) {
        var child = entry as DirectoryInfo;
        if ((entry.Attributes & FileAttributes.ReparsePoint) != 0) {
          // Nonrecursive Directory.Delete removes a junction, not its contents.
          if (child != null) Directory.Delete(child.FullName, false);
          else File.Delete(entry.FullName);
        } else if (child != null) {
          RemoveDirectory(child);
        } else {
          if ((entry.Attributes & FileAttributes.ReadOnly) != 0)
            entry.Attributes &= ~FileAttributes.ReadOnly;
          entry.Delete();
        }
      }
      if ((directory.Attributes & FileAttributes.ReadOnly) != 0)
        directory.Attributes &= ~FileAttributes.ReadOnly;
      directory.Delete(false);
    }
  }
}
'@
}

$orphanResults = @(Remove-ManagedOrphanRenderers -DeployRoot $deployRoot -Before $ObservedBefore -DryRun:$DryRun)
$results = @(); $inspected = 0
foreach ($candidate in $candidates) {
  $path = $candidate.FullName
  if ($selected.Count -and $selected -inotcontains $path) {
    $results += [pscustomobject]@{path=$path;status='preserved';reason='outside-selected-batch'}
    continue
  }
  try {
    $aliases = @($path, [Aglit.DeploymentTreeRemovalV7]::ShortPath($path))
    $protected = @(Get-ProtectedDeploymentPaths)
    if (@($protected | Where-Object { $reference = $_; @($aliases | Where-Object { $reference.IndexOf($_ + '\', [StringComparison]::OrdinalIgnoreCase) -ge 0 -or $reference -ieq $_ }).Count }).Count) {
      $results += [pscustomobject]@{path=$path;status='retained'}
      continue
    }
    if ($candidate.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Bundle root is a reparse point; preserving it.' }
    if ($inspected -ge $MaxRemovals) {
      $results += [pscustomobject]@{path=$path;status='preserved';reason='inspection-budget'}
      continue
    }
    $inspected++
    # Delete probes also cover exact directory handles/cwds; Restart Manager
    # separately protects mapped images before the first surrounding deletion.
    [Aglit.DeploymentTreeRemovalV7]::Validate($path)
    # Refresh ownership immediately before removal.
    $protected = @(Get-ProtectedDeploymentPaths)
    if (@($protected | Where-Object { $reference = $_; @($aliases | Where-Object { $reference.IndexOf($_ + '\', [StringComparison]::OrdinalIgnoreCase) -ge 0 -or $reference -ieq $_ }).Count }).Count) { throw 'Bundle acquired an owner; preserving it.' }
    if ($DryRun) { $results += [pscustomobject]@{path=$path;status='eligible'}; continue }
    [Aglit.DeploymentTreeRemovalV7]::Remove($path, [Action]{
      $freshProtected = @(Get-ProtectedDeploymentPaths)
      if (@($freshProtected | Where-Object { $reference = $_; @($aliases | Where-Object { $reference.IndexOf($_ + '\', [StringComparison]::OrdinalIgnoreCase) -ge 0 -or $reference -ieq $_ }).Count }).Count) { throw 'Bundle acquired an owner during native inspection; preserving it.' }
    })
    if (Test-Path -LiteralPath $path) { throw 'Bundle removal was incomplete.' }
    $results += [pscustomobject]@{path=$path;status='removed'}
  } catch {
    $results += [pscustomobject]@{path=$path;status='preserved';reason=$_.Exception.Message}
  }
}
$results | ConvertTo-Json -Depth 3 -Compress

} finally { if ($ownedLock) { $ownedLock.Dispose() } }
