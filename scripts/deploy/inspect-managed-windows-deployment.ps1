param([Parameter(Mandatory=$true)][string]$Candidate, [switch]$ProgramArchiveOnly)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
try {
  Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Collections.Generic;
using System.Diagnostics;
using Microsoft.Win32.SafeHandles;
namespace Aglit {
  public static class ManagedDeploymentNativeProbeV1 {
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
      if (clock.ElapsedMilliseconds > 300000) throw new IOException("Mapping inventory budget exhausted; preserving bundle.");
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
        if (clock.ElapsedMilliseconds > 300000) throw new IOException("Mapping inventory budget exhausted; preserving bundle.");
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
        if (files.Count > 100000 || clock.ElapsedMilliseconds > 300000)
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
    public static void ValidateProgramArchive(string path) {
      AppContext.SetSwitch("Switch.System.IO.UseLegacyPathHandling", false);
      AppContext.SetSwitch("Switch.System.IO.BlockLongPaths", false);
      var file = new FileInfo(@"\\?\" + Path.GetFullPath(path));
      if (!file.Name.Equals("app.asar", StringComparison.OrdinalIgnoreCase) ||
          file.Directory == null || !file.Directory.Name.Equals("resources", StringComparison.OrdinalIgnoreCase) ||
          (file.Attributes & (FileAttributes.Directory | FileAttributes.ReparsePoint | FileAttributes.Encrypted)) != 0 ||
          file.Length < 33554432 || file.Length > 1073741824)
        throw new IOException("Ordinary bounded program archive required.");
      // Only this file's storage representation changes. Do not reinterpret a
      // component probe as permission to remove the surrounding bundle/data.
      AssertDeletable(file.Directory);
      AssertDeletable(file);
      AssertNoMappedOwners(new List<string> { LongPath(file.FullName.Substring(4)) }, Stopwatch.StartNew());
    }
  }
}
'@
  if ($ProgramArchiveOnly) { [Aglit.ManagedDeploymentNativeProbeV1]::ValidateProgramArchive($Candidate) }
  else { [Aglit.ManagedDeploymentNativeProbeV1]::Validate($Candidate) }
  [ordered]@{complete=$true;scope=$(if($ProgramArchiveOnly){'program-archive'}else{'bundle'})} | ConvertTo-Json -Compress
} catch {
  # Fixed native failures contain only code-owned descriptions and scoped paths.
  $message = [string]$_.Exception.Message
  if ($message.Length -gt 2048) { $message = 'Native bundle inventory failed.' }
  [ordered]@{complete=$false;reason=$message} | ConvertTo-Json -Compress
  exit 1
}
