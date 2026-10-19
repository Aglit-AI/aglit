param(
  [Parameter(Mandatory=$true)][string]$AppRoot,
  [Parameter(Mandatory=$true)][string]$SdkConfigPath,
  [Parameter(Mandatory=$true)][string[]]$RollbackAppPaths,
  [datetime]$ObservedBefore = (Get-Date),
  [System.IO.FileStream]$ResourcesInstallLock,
  [ValidateRange(1,8)][int]$MaxRemovals = 4,
  [string[]]$CandidatePaths = @(),
  [ValidateRange(10,300)][int]$NativeTimeoutSeconds = 180,
  [string]$NativeInspectionScript,
  [switch]$ProgramCompressionOnly,
  [switch]$OrphanRenderersOnly,
  [switch]$DryRun
)
$ErrorActionPreference = 'Stop'
$deployRoot = Join-Path ([IO.Path]::GetFullPath($AppRoot)) '.aglit-deploys'
if ($ProgramCompressionOnly -and ($OrphanRenderersOnly -or -not $CandidatePaths.Count -or $CandidatePaths.Count -gt 8 -or
    [IO.Path]::GetFullPath($AppRoot).TrimEnd('\') -ine (Join-Path $env:USERPROFILE 'Apps\Aglit AI Prod'))) {
  throw 'Program compression requires an exact selected managed bundle and cannot remove it.'
}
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
# Deletion retains its producer-name admission. Explicit program compression also
# accepts a selected legacy generation, preserving its entire bundle and data.
$selected = @($CandidatePaths | ForEach-Object { [IO.Path]::GetFullPath($_) })
$candidates = @()
foreach ($container in @('controllers', 'generations')) {
  $parent = Join-Path $deployRoot $container
  if (Test-Path -LiteralPath $parent) {
    if ((Get-Item -LiteralPath $parent).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Deployment container is a reparse point.' }
    $candidates += @(Get-ChildItem -LiteralPath $parent -Directory | Where-Object {
      ($_.Name -cmatch '^deploy-[0-9]{8}-[0-9]{6}-[a-f0-9]{8}$' -or
       ($container -ceq 'generations' -and $_.Name -cmatch '^idle-probe-recovery-[a-f0-9]{32}$') -or
       ($ProgramCompressionOnly -and $container -ceq 'generations' -and
        $_.Name -cmatch '^[a-z][a-z0-9-]{0,127}$' -and $selected -icontains $_.FullName)) -and
      $_.CreationTime -lt $ObservedBefore
    })
  }
}
if ((Get-Item -LiteralPath $deployRoot).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Deployment root is a reparse point.' }
$candidates += @(Get-ChildItem -LiteralPath $deployRoot -Directory | Where-Object { $_.Name -match '^deploy-[0-9]{8}-[0-9]{6}-[a-f0-9]{8}\.stage$' -and $_.CreationTime -lt $ObservedBefore })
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
      $paths += [Aglit.DeploymentTreeRemovalV8]::LongPath([string]$p.ExecutablePath)
    }
    if ($p.CommandLine) {
      $paths += [string]$p.CommandLine
      foreach ($argument in [regex]::Matches([string]$p.CommandLine, '"([^"\r\n]+)"|([^\s"]+)')) {
        $value = $argument.Value.Trim('"')
        if ($value -match '^(?:[A-Za-z]:\\|\\\\)') {
          $paths += [Aglit.DeploymentTreeRemovalV8]::LongPath($value)
        }
      }
    }
  }
  # Disabled/paused managed launchers still select a future immutable bundle.
  $tasks = @(Get-ScheduledTask -ErrorAction Stop)
  if (-not $tasks.Count) { throw 'Scheduled launcher inventory unavailable; preserving bundles.' }
  foreach ($task in $tasks) {
    foreach ($action in @($task.Actions)) {
      $paths += @([string]$action.Execute, [string]$action.Arguments, [string]$action.WorkingDirectory)
    }
  }
  $roaming = Split-Path -Parent (Split-Path -Parent (Split-Path -Parent $SdkConfigPath))
  $launcher = Join-Path $roaming 'Microsoft\Windows\Start Menu\Programs\Startup\Start Aglit AI Prod.ps1'
  if (Test-Path -LiteralPath $launcher -PathType Leaf) {
    $launcherFile = Get-Item -LiteralPath $launcher -Force
    if ($launcherFile.Attributes -band [IO.FileAttributes]::ReparsePoint -or $launcherFile.Length -gt 131072) { throw 'Unknown persisted launcher; preserving bundles.' }
    $tokens = $null; $errors = $null
    $ast = [Management.Automation.Language.Parser]::ParseInput([IO.File]::ReadAllText($launcher),[ref]$tokens,[ref]$errors)
    if ($errors.Count) { throw 'Invalid persisted launcher; preserving bundles.' }
    $literals = @($ast.FindAll({param($node)
      $node -is [Management.Automation.Language.StringConstantExpressionAst] -or
      ($node -is [Management.Automation.Language.ExpandableStringExpressionAst] -and $node.NestedExpressions.Count -eq 0)
    },$true) | ForEach-Object { [string]$_.Value } | Where-Object {
      $_ -match '^(?:[A-Za-z]:[\\/]|\\\\)' -and $_.IndexOfAny([IO.Path]::GetInvalidPathChars()) -lt 0
    })
    $appPaths = @($literals | ForEach-Object { [Aglit.DeploymentTreeRemovalV8]::LongPath($_) } | Where-Object { [IO.Path]::GetFileName($_) -ieq 'Aglit AI.exe' })
    if (-not $appPaths.Count) { throw 'Persisted app selection is unknown; preserving bundles.' }
    $paths += $literals
    $paths += $appPaths
  } elseif (@($tasks | Where-Object { $_.TaskName -eq 'Aglit AI Prod Startup' }).Count) {
    throw 'Managed startup selection is missing; preserving bundles.'
  }
  foreach ($reference in @($paths)) {
    foreach ($argument in [regex]::Matches($reference, '"([^"\r\n]+)"|([^\s"]+)')) {
      $value = $argument.Value.Trim('"')
      if ($value -match '^(?:[A-Za-z]:\\|\\\\)') { $paths += [Aglit.DeploymentTreeRemovalV8]::LongPath($value) }
    }
  }
  # Supervisor and rollback paths can use a mixture of long and 8.3 ancestors
  # too (for example TEMP under a shortened user profile). Keep literal and
  # expanded references; comparing only a fully short candidate misses mixtures.
  foreach ($reference in @($paths)) {
    if ($reference -match '^(?:[A-Za-z]:\\|\\\\)') {
      $paths += [Aglit.DeploymentTreeRemovalV8]::LongPath([string]$reference)
    }
  }
  $script:ManagedRetentionSelection = [ordered]@{activeGenerationId=[string]$s.activeGenerationId;rollbackGenerationId=[string]$s.rollbackGenerationId;controllerPath=[string]$s.process.appPath;controllerPid=$s.process.pid}
  return $paths
}

# Delete links themselves, never their targets. .NET avoids the per-file
# PowerShell overhead on large packaged node_modules trees.
if (-not ('Aglit.DeploymentTreeRemovalV8' -as [type])) {
  Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Collections.Generic;
using System.Diagnostics;
using Microsoft.Win32.SafeHandles;
namespace Aglit {
  public static class DeploymentTreeRemovalV8 {
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    private static extern uint GetLongPathName(string path, StringBuilder result, uint size);
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    private static extern uint GetShortPathName(string path, StringBuilder result, uint size);
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    private static extern SafeFileHandle CreateFile(string path, uint access, uint sharing,
      IntPtr security, uint creation, uint flags, IntPtr template);
    [DllImport("kernel32.dll", SetLastError=true)]
    private static extern bool GetExitCodeProcess(IntPtr process, out uint code);
    public static uint ExitCode(IntPtr process) {
      uint code;
      if (!GetExitCodeProcess(process, out code) || code == 259)
        throw new IOException("Owned native process exit is unknown.");
      return code;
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
      // Mapping inspection runs in the separate owned watchdog process.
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


function Invoke-ManagedNativeInspection {
  param([string]$Path, [switch]$ProgramArchiveOnly)
  $source = $NativeInspectionScript
  if ([string]::IsNullOrWhiteSpace($source)) {
    if (-not $PSScriptRoot) { throw 'Missing shipped native inspection helper.' }
    $source = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'inspect-managed-windows-deployment.ps1'))
  }
  if ([Text.Encoding]::UTF8.GetByteCount($source) -gt 131072) { throw 'Invalid native inspection source.' }
  $sha = [Security.Cryptography.SHA256]::Create()
  try { $digest = ([BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($source)))).Replace('-','').ToLowerInvariant() }
  finally { $sha.Dispose() }
  $tools = Join-Path $env:LOCALAPPDATA 'Aglit AI\Maintenance\deployment-native-inspection'
  [IO.Directory]::CreateDirectory($tools) | Out-Null
  for ($parent = $tools; $parent; $parent = [IO.Path]::GetDirectoryName($parent)) {
    if ((Get-Item -LiteralPath $parent -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Aliased native helper directory.' }
  }
  $helper = Join-Path $tools ($digest + '.ps1')
  if (-not (Test-Path -LiteralPath $helper)) {
    $stream = [IO.File]::Open($helper, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
    try { $bytes = [Text.Encoding]::UTF8.GetBytes($source); $stream.Write($bytes,0,$bytes.Length); $stream.Flush($true) }
    finally { $stream.Dispose() }
  }
  if ((Get-Item -LiteralPath $helper -Force).Attributes -band [IO.FileAttributes]::ReparsePoint -or
      (Get-FileHash -LiteralPath $helper -Algorithm SHA256).Hash -ine $digest) { throw 'Native helper changed.' }
  $script:ManagedNativeSourceSha256 = $digest
  $nonce = [Guid]::NewGuid().ToString('N')
  $stdout = Join-Path $tools ($nonce + '.out'); $stderr = Join-Path $tools ($nonce + '.err')
  $probe = $null; $exited = $false
  try {
    $arguments = @('-NoLogo','-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',('"'+$helper+'"'),'-Candidate',('"'+$Path+'"'))
    if ($ProgramArchiveOnly) { $arguments += '-ProgramArchiveOnly' }
    $probe = Start-Process -FilePath (Join-Path $PSHOME 'powershell.exe') -ArgumentList $arguments -PassThru -WindowStyle Hidden -RedirectStandardOutput $stdout -RedirectStandardError $stderr
    $handle = $probe.Handle
    $birth = $probe.StartTime.ToUniversalTime()
    if (-not $probe.WaitForExit($NativeTimeoutSeconds * 1000)) {
      # The only child is this exact reviewed read-only probe and its compiler.
      # Recheck its birth before terminating its owned tree, never another app.
      $live = Get-Process -Id $probe.Id -ErrorAction SilentlyContinue
      if ($live -and $live.StartTime.ToUniversalTime() -eq $birth) {
        & taskkill.exe /PID $probe.Id /T /F 2>$null | Out-Null
      }
      $exited = $probe.WaitForExit(5000)
      if (-not $exited) { throw 'Owned native probe did not exit; bundle preserved.' }
      throw 'Native inspection timed out; bundle preserved.'
    }
    $exited = $true
    $probe.WaitForExit()
    if ((Get-Item -LiteralPath $stdout).Length -gt 8192 -or (Get-Item -LiteralPath $stderr).Length -ne 0) { throw 'Invalid native inspection output.' }
    $answer = [IO.File]::ReadAllText($stdout) | ConvertFrom-Json
    $exitCode = [Aglit.DeploymentTreeRemovalV8]::ExitCode($handle)
    if ($exitCode -ne 0 -or $answer.complete -ne $true -or
        ($ProgramArchiveOnly -and $answer.scope -cne 'program-archive') -or
        (-not $ProgramArchiveOnly -and $answer.scope -eq 'program-archive')) {
      $reason = [string]$answer.reason
      if ($reason.Length -gt 2048) { $reason = 'Native inspection failed.' }
      throw ('Native inspection deferred: exit=' + $exitCode + '; complete=' + $answer.complete + '; ' + $reason)
    }
  } finally {
    if ($probe) { $probe.Dispose() }
    if ($exited) { foreach ($file in @($stdout,$stderr)) { if (Test-Path -LiteralPath $file) { [IO.File]::Delete($file) } } }
  }
}


function Write-ManagedRetentionEvidence {
  param([string]$Path, $Value)
  $bytes = [Text.Encoding]::UTF8.GetBytes(($Value | ConvertTo-Json -Depth 6 -Compress))
  $stream = [IO.File]::Open($Path, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
  try { $stream.Write($bytes,0,$bytes.Length); $stream.Flush($true) }
  finally { $stream.Dispose() }
}

function Get-ManagedProgramIdentity {
  param([string]$Path)
  $file = Get-Item -LiteralPath $Path -Force -ErrorAction Stop
  if ($file.PSIsContainer -or $file.Length -lt 33554432 -or $file.Length -gt 1073741824 -or
      ($file.Attributes -band ([IO.FileAttributes]::ReparsePoint -bor [IO.FileAttributes]::Encrypted))) {
    throw 'Ordinary bounded retained program archive required.'
  }
  $idOutput = @(& "$env:WINDIR\System32\fsutil.exe" file queryfileid $Path 2>&1)
  if ($LASTEXITCODE -ne 0) { throw 'Native program identity unavailable.' }
  $ids = [regex]::Matches(($idOutput -join "`n"), '0x[0-9a-fA-F]+')
  if ($ids.Count -ne 1) { throw 'Unambiguous native program identity required.' }
  $links = @(& "$env:WINDIR\System32\fsutil.exe" hardlink list $Path 2>&1 | Where-Object { [string]$_ -match '\S' })
  if ($LASTEXITCODE -ne 0 -or $links.Count -ne 1) { throw 'Shared or unknown program file is protected.' }
  return [ordered]@{fileId=$ids[0].Value.ToLowerInvariant();bytes=$file.Length;lastWriteUtc=$file.LastWriteTimeUtc.ToString('o');attributes=[int]$file.Attributes}
}

function Compress-ManagedRetainedProgram {
  param([string]$Path, [string[]]$Aliases)
  $resources = Join-Path $Path 'resources'
  $program = Join-Path $resources 'app.asar'
  if ([IO.DriveInfo]::new([IO.Path]::GetPathRoot($program)).DriveFormat -cne 'NTFS') { throw 'Native NTFS required.' }
  foreach ($parent in @($resources, $Path)) {
    if ((Get-Item -LiteralPath $parent -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Aliased retained program is protected.' }
  }
  $identity = Get-ManagedProgramIdentity -Path $program
  if ($identity.attributes -band [int][IO.FileAttributes]::Compressed) {
    return [pscustomobject]@{path=$Path;program=$program;status='already-compressed'}
  }
  # Inspect only this program component. Provider homes remain at their original
  # paths, and this mode never enters the bundle-removal branch below.
  Invoke-ManagedNativeInspection -Path $program -ProgramArchiveOnly
  $stream = [IO.File]::Open($program, [IO.FileMode]::Open, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None)
  $stream.Dispose()
  $beforeHash = (Get-FileHash -LiteralPath $program -Algorithm SHA256).Hash
  $fresh = Get-ManagedProgramIdentity -Path $program
  if (($fresh | ConvertTo-Json -Compress) -cne ($identity | ConvertTo-Json -Compress)) { throw 'Program changed during admission.' }
  $protected = @(Get-ProtectedDeploymentPaths)
  if (@($protected | Where-Object { $reference = $_; @($Aliases | Where-Object { $reference.IndexOf($_ + '\', [StringComparison]::OrdinalIgnoreCase) -ge 0 -or $reference -ieq $_ }).Count }).Count) { throw 'Retained program acquired an owner.' }
  if ($DryRun) { return [pscustomobject]@{path=$Path;program=$program;status='eligible-for-program-compression';identity=$identity;sha256=$beforeHash} }
  $proofRoot = Join-Path $env:LOCALAPPDATA 'Aglit AI\Maintenance\retained-program-compression'
  [IO.Directory]::CreateDirectory($proofRoot) | Out-Null
  for ($parent = $proofRoot; $parent; $parent = [IO.Path]::GetDirectoryName($parent)) {
    if ((Get-Item -LiteralPath $parent -Force).Attributes -band [IO.FileAttributes]::ReparsePoint -or
        (Test-Path -LiteralPath (Join-Path $parent '.git'))) { throw 'Unaliased outside-Git program evidence required.' }
  }
  $sha = [Security.Cryptography.SHA256]::Create()
  try { $key = ([BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($program.ToLowerInvariant())))).Replace('-','').ToLowerInvariant() }
  finally { $sha.Dispose() }
  $intent = Join-Path $proofRoot ($key + '.json')
  if (Test-Path -LiteralPath $intent) { throw 'Original program compression intent needs reconciliation; do not replay.' }
  $beforeFree = [IO.DriveInfo]::new([IO.Path]::GetPathRoot($program)).AvailableFreeSpace
  Write-ManagedRetentionEvidence -Path $intent -Value ([ordered]@{kind='managed-windows-program-compression-intent-v1';program=$program;identity=$identity;sha256=$beforeHash;at=[DateTime]::UtcNow.ToString('o');selection=$script:ManagedRetentionSelection;beforeFreeBytes=$beforeFree;nativeSourceSha256=$script:ManagedNativeSourceSha256})
  $stdout = $intent + '.out'; $stderr = $intent + '.err'
  $child = $null; $exited = $false
  try {
    # Classic NTFS compression keeps an ordinary file. /EXE WOF compression can
    # add reparse points, which changes the existing native retention contract.
    $child = Start-Process -FilePath (Join-Path $env:WINDIR 'System32\compact.exe') -ArgumentList @('/C','/Q',('"'+$program+'"')) -PassThru -WindowStyle Hidden -RedirectStandardOutput $stdout -RedirectStandardError $stderr
    $handle = $child.Handle; $birth = $child.StartTime.ToUniversalTime()
    if (-not $child.WaitForExit(180000)) {
      $live = Get-Process -Id $child.Id -ErrorAction SilentlyContinue
      if ($live -and $live.StartTime.ToUniversalTime() -eq $birth) { $live.Kill() }
      $exited = $child.WaitForExit(5000)
      throw 'Owned program compression timed out; preserve the original intent.'
    }
    $exited = $true; $child.WaitForExit()
    $code = [Aglit.DeploymentTreeRemovalV8]::ExitCode($handle)
    if ($code -ne 0 -or (Get-Item -LiteralPath $stderr).Length -ne 0 -or (Get-Item -LiteralPath $stdout).Length -gt 16384) { throw 'Program compression outcome needs inspection.' }
    $after = Get-ManagedProgramIdentity -Path $program
    if ($after.fileId -cne $identity.fileId -or $after.bytes -ne $identity.bytes -or
        $after.lastWriteUtc -cne $identity.lastWriteUtc -or
        $after.attributes -ne ($identity.attributes -bor [int][IO.FileAttributes]::Compressed) -or
        (Get-FileHash -LiteralPath $program -Algorithm SHA256).Hash -cne $beforeHash) {
      throw 'Program identity/content verification failed; preserve the original intent.'
    }
    $afterFree = [IO.DriveInfo]::new([IO.Path]::GetPathRoot($program)).AvailableFreeSpace
    $receipt = $intent + '.receipt.json'
    Write-ManagedRetentionEvidence -Path $receipt -Value ([ordered]@{kind='managed-windows-program-compression-completed-v1';program=$program;identity=$after;sha256=$beforeHash;at=[DateTime]::UtcNow.ToString('o');beforeFreeBytes=$beforeFree;afterFreeBytes=$afterFree;intentSha256=(Get-FileHash -LiteralPath $intent -Algorithm SHA256).Hash.ToLowerInvariant()})
    return [pscustomobject]@{path=$Path;program=$program;status='program-compressed';beforeFreeBytes=$beforeFree;afterFreeBytes=$afterFree;receipt=$receipt}
  } catch {
    return [pscustomobject]@{path=$Path;program=$program;status='compression-unconfirmed';reason=$_.Exception.Message;intent=$intent}
  } finally {
    if ($child) { $child.Dispose() }
    # Keep the bounded native output with its original intent, including failure.
  }
}

$orphanResults = if ($ProgramCompressionOnly) { @() } else { @(Remove-ManagedOrphanRenderers -DeployRoot $deployRoot -Before $ObservedBefore -DryRun:$DryRun) }
$results = @(); $inspected = 0
foreach ($candidate in $candidates) {
  $path = $candidate.FullName
  $intentPath = $null
  if ($selected.Count -and $selected -inotcontains $path) {
    $results += [pscustomobject]@{path=$path;status='preserved';reason='outside-selected-batch'}
    continue
  }
  try {
    $aliases = @($path, [Aglit.DeploymentTreeRemovalV8]::ShortPath($path))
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
    if ($ProgramCompressionOnly) {
      $results += Compress-ManagedRetainedProgram -Path $path -Aliases $aliases
      continue
    }
    # Delete probes also cover exact directory handles/cwds; Restart Manager
    # separately protects mapped images before the first surrounding deletion.
    Invoke-ManagedNativeInspection -Path $path
    [Aglit.DeploymentTreeRemovalV8]::Validate($path)
    # Refresh ownership immediately before removal.
    $protected = @(Get-ProtectedDeploymentPaths)
    if (@($protected | Where-Object { $reference = $_; @($aliases | Where-Object { $reference.IndexOf($_ + '\', [StringComparison]::OrdinalIgnoreCase) -ge 0 -or $reference -ieq $_ }).Count }).Count) { throw 'Bundle acquired an owner; preserving it.' }
    if ($DryRun) { $results += [pscustomobject]@{path=$path;status='eligible'}; continue }
    $proofRoot = Join-Path $env:LOCALAPPDATA 'Aglit AI\Maintenance\deployment-retention'
    [IO.Directory]::CreateDirectory($proofRoot) | Out-Null
    for ($parent = $proofRoot; $parent; $parent = [IO.Path]::GetDirectoryName($parent)) {
      if ((Get-Item -LiteralPath $parent -Force).Attributes -band [IO.FileAttributes]::ReparsePoint -or
          (Test-Path -LiteralPath (Join-Path $parent '.git'))) { throw 'Retention evidence needs an unaliased outside-Git directory.' }
    }
    $beforeFree = [IO.DriveInfo]::new([IO.Path]::GetPathRoot($AppRoot)).AvailableFreeSpace
    $intentPath = Join-Path $proofRoot ('remove-' + [Guid]::NewGuid().ToString('N') + '.json')
    Write-ManagedRetentionEvidence -Path $intentPath -Value ([ordered]@{kind='managed-windows-bundle-removal-intent-v1';path=$path;at=[DateTime]::UtcNow.ToString('o');pid=$PID;beforeFreeBytes=$beforeFree;nativeSourceSha256=$script:ManagedNativeSourceSha256;selection=$script:ManagedRetentionSelection})
    [Aglit.DeploymentTreeRemovalV8]::Remove($path, [Action]{
      $freshProtected = @(Get-ProtectedDeploymentPaths)
      if (@($freshProtected | Where-Object { $reference = $_; @($aliases | Where-Object { $reference.IndexOf($_ + '\', [StringComparison]::OrdinalIgnoreCase) -ge 0 -or $reference -ieq $_ }).Count }).Count) { throw 'Bundle acquired an owner during native inspection; preserving it.' }
    })
    if (Test-Path -LiteralPath $path) { throw 'Bundle removal was incomplete.' }
    $afterFree = [IO.DriveInfo]::new([IO.Path]::GetPathRoot($AppRoot)).AvailableFreeSpace
    $receiptPath = $intentPath + '.receipt.json'
    Write-ManagedRetentionEvidence -Path $receiptPath -Value ([ordered]@{kind='managed-windows-bundle-removal-completed-v1';intentSha256=(Get-FileHash -LiteralPath $intentPath -Algorithm SHA256).Hash.ToLowerInvariant();path=$path;at=[DateTime]::UtcNow.ToString('o');beforeFreeBytes=$beforeFree;afterFreeBytes=$afterFree})
    $results += [pscustomobject]@{path=$path;status='removed';beforeFreeBytes=$beforeFree;afterFreeBytes=$afterFree;receipt=$receiptPath}
  } catch {
    $results += [pscustomobject]@{path=$path;status=$(if($intentPath){'removal-incomplete'}else{'preserved'});reason=$_.Exception.Message;intent=$intentPath}
  }
}
$results | ConvertTo-Json -Depth 3 -Compress

} finally { if ($ownedLock) { $ownedLock.Dispose() } }
