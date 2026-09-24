param(
  [Parameter(Mandatory=$true)][string]$AppRoot,
  [Parameter(Mandatory=$true)][string]$SdkConfigPath,
  [Parameter(Mandatory=$true)][string[]]$RollbackAppPaths,
  [datetime]$ObservedBefore = (Get-Date),
  [switch]$DryRun
)
$ErrorActionPreference = 'Stop'
$deployRoot = Join-Path ([IO.Path]::GetFullPath($AppRoot)) '.aglit-deploys'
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
    if ($g.Name -eq $s.activeGenerationId -or $g.Name -in $pinned -or $g.Value.status -notin @('stopped', 'failed')) {
      $paths += [string]$g.Value.appPath
    }
  }
  # Includes helper executables and Node signers using a bundle independently.
  $processes = @(Get-CimInstance Win32_Process -ErrorAction Stop)
  if (-not $processes.Count) { throw 'Process inventory unavailable; cleanup skipped.' }
  foreach ($p in $processes) {
    if ($p.ExecutablePath) { $paths += [string]$p.ExecutablePath }
    if ($p.CommandLine) { $paths += [string]$p.CommandLine }
  }
  return $paths
}

# Delete links themselves, never their targets. .NET avoids the per-file
# PowerShell overhead on large packaged node_modules trees.
if (-not ('Aglit.DeploymentTreeRemoval' -as [type])) {
  Add-Type -TypeDefinition @'
using System;
using System.IO;
namespace Aglit {
  public static class DeploymentTreeRemoval {
    public static void Remove(string path) {
      AppContext.SetSwitch("Switch.System.IO.UseLegacyPathHandling", false);
      AppContext.SetSwitch("Switch.System.IO.BlockLongPaths", false);
      var root = new DirectoryInfo(@"\\?\" + Path.GetFullPath(path));
      if ((root.Attributes & FileAttributes.ReparsePoint) != 0)
        throw new IOException("Bundle root is a reparse point; preserving it.");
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
    $protected = @(Get-ProtectedDeploymentPaths)
    if (@($protected | Where-Object { $_.IndexOf($path + '\', [StringComparison]::OrdinalIgnoreCase) -ge 0 -or $_ -ieq $path }).Count) {
      $results += [pscustomobject]@{path=$path;status='retained'}
      continue
    }
    if ($candidate.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Bundle root is a reparse point; preserving it.' }
    # Refresh ownership immediately before removal.
    $protected = @(Get-ProtectedDeploymentPaths)
    if (@($protected | Where-Object { $_.IndexOf($path + '\', [StringComparison]::OrdinalIgnoreCase) -ge 0 -or $_ -ieq $path }).Count) { throw 'Bundle acquired an owner; preserving it.' }
    if ($DryRun) { $results += [pscustomobject]@{path=$path;status='eligible'}; continue }
    [Aglit.DeploymentTreeRemoval]::Remove($path)
    if (Test-Path -LiteralPath $path) { throw 'Bundle removal was incomplete.' }
    $results += [pscustomobject]@{path=$path;status='removed'}
  } catch {
    $results += [pscustomobject]@{path=$path;status='preserved';reason=$_.Exception.Message}
  }
}
$results | ConvertTo-Json -Depth 3 -Compress
