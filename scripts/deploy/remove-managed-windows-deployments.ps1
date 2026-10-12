param(
  [Parameter(Mandatory=$true)][string]$AppRoot,
  [Parameter(Mandatory=$true)][string]$SdkConfigPath,
  [Parameter(Mandatory=$true)][string[]]$RollbackAppPaths,
  [datetime]$ObservedBefore = (Get-Date),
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

$orphanResults = @(Remove-ManagedOrphanRenderers -DeployRoot $deployRoot -Before $ObservedBefore -DryRun:$DryRun)
if ($OrphanRenderersOnly) { $orphanResults | ConvertTo-Json -Depth 3 -Compress; return }
# Only immutable managed bundles are eligible. Never walk user data or backups.
$candidates = @()
foreach ($container in @('controllers', 'generations')) {
  $parent = Join-Path $deployRoot $container
  if (Test-Path -LiteralPath $parent) {
    if ((Get-Item -LiteralPath $parent).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Deployment container is a reparse point.' }
    $candidates += @(Get-ChildItem -LiteralPath $parent -Directory | Where-Object { $_.Name -match '^deploy-[0-9]{8}-[0-9]{6}-[a-f0-9]{8}$' -and $_.CreationTime -lt $ObservedBefore })
  }
}
if ((Get-Item -LiteralPath $deployRoot).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Deployment root is a reparse point.' }
$candidates += @(Get-ChildItem -LiteralPath $deployRoot -Directory | Where-Object { $_.Name -match '^deploy-[0-9]{8}-[0-9]{6}-[a-f0-9]{8}\.stage$' -and $_.CreationTime -lt $ObservedBefore })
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
    if ($p.ExecutablePath) {
      $paths += [string]$p.ExecutablePath
      # Windows can report an executable through 8.3 directory aliases. Compare
      # its expanded path too, or a live provider can look like an unused bundle.
      $paths += [Aglit.DeploymentTreeRemovalV2]::LongPath([string]$p.ExecutablePath)
    }
    if ($p.CommandLine) {
      $paths += [string]$p.CommandLine
      foreach ($argument in [regex]::Matches([string]$p.CommandLine, '"([^"\r\n]+)"|([^\s"]+)')) {
        $value = $argument.Value.Trim('"')
        if ($value -match '^(?:[A-Za-z]:\\|\\\\)') {
          $paths += [Aglit.DeploymentTreeRemovalV2]::LongPath($value)
        }
      }
    }
  }
  # Supervisor and rollback paths can use a mixture of long and 8.3 ancestors
  # too (for example TEMP under a shortened user profile). Keep literal and
  # expanded references; comparing only a fully short candidate misses mixtures.
  foreach ($reference in @($paths)) {
    if ($reference -match '^(?:[A-Za-z]:\\|\\\\)') {
      $paths += [Aglit.DeploymentTreeRemovalV2]::LongPath([string]$reference)
    }
  }
  return $paths
}

# Delete links themselves, never their targets. .NET avoids the per-file
# PowerShell overhead on large packaged node_modules trees.
if (-not ('Aglit.DeploymentTreeRemovalV2' -as [type])) {
  Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using Microsoft.Win32.SafeHandles;
namespace Aglit {
  public static class DeploymentTreeRemovalV2 {
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    private static extern uint GetLongPathName(string path, StringBuilder result, uint size);
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    private static extern uint GetShortPathName(string path, StringBuilder result, uint size);
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    private static extern SafeFileHandle CreateFile(string path, uint access, uint sharing,
      IntPtr security, uint creation, uint flags, IntPtr template);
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
    private static void ValidateDirectory(DirectoryInfo directory) {
      AssertDeletable(directory);
      foreach (var entry in directory.EnumerateFileSystemInfos()) {
        AssertDeletable(entry);
        if ((entry.Attributes & FileAttributes.ReparsePoint) != 0) continue;
        var child = entry as DirectoryInfo;
        if (child != null) {
          if (child.Name == ".codex" || child.Name == ".codex-home" ||
              child.Name == "codex-home" || child.Name == "codex-proxy-home")
            throw new IOException("Embedded provider data requires migration; preserving the bundle.");
          ValidateDirectory(child);
        } else if (entry.Name == "history.jsonl" ||
            (entry.Name.StartsWith("rollout-") && entry.Name.EndsWith(".jsonl")) ||
            (entry.Name.StartsWith("state_") && entry.Name.EndsWith(".sqlite"))) {
          throw new IOException("Embedded provider history requires migration; preserving the bundle.");
        }
      }
    }
    public static void Remove(string path) {
      AppContext.SetSwitch("Switch.System.IO.UseLegacyPathHandling", false);
      AppContext.SetSwitch("Switch.System.IO.BlockLongPaths", false);
      var root = new DirectoryInfo(@"\\?\" + Path.GetFullPath(path));
      if ((root.Attributes & FileAttributes.ReparsePoint) != 0)
        throw new IOException("Bundle root is a reparse point; preserving it.");
      ValidateDirectory(root);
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

$results = @()
foreach ($candidate in $candidates) {
  $path = $candidate.FullName
  try {
    $aliases = @($path, [Aglit.DeploymentTreeRemovalV2]::ShortPath($path))
    $protected = @(Get-ProtectedDeploymentPaths)
    if (@($protected | Where-Object { $reference = $_; @($aliases | Where-Object { $reference.IndexOf($_ + '\', [StringComparison]::OrdinalIgnoreCase) -ge 0 -or $reference -ieq $_ }).Count }).Count) {
      $results += [pscustomobject]@{path=$path;status='retained'}
      continue
    }
    if ($candidate.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Bundle root is a reparse point; preserving it.' }
    # Refresh ownership immediately before removal.
    $protected = @(Get-ProtectedDeploymentPaths)
    if (@($protected | Where-Object { $reference = $_; @($aliases | Where-Object { $reference.IndexOf($_ + '\', [StringComparison]::OrdinalIgnoreCase) -ge 0 -or $reference -ieq $_ }).Count }).Count) { throw 'Bundle acquired an owner; preserving it.' }
    if ($DryRun) { $results += [pscustomobject]@{path=$path;status='eligible'}; continue }
    [Aglit.DeploymentTreeRemovalV2]::Remove($path)
    if (Test-Path -LiteralPath $path) { throw 'Bundle removal was incomplete.' }
    $results += [pscustomobject]@{path=$path;status='removed'}
  } catch {
    $results += [pscustomobject]@{path=$path;status='preserved';reason=$_.Exception.Message}
  }
}
$results | ConvertTo-Json -Depth 3 -Compress
