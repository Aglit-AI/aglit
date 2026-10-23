param(
  [Parameter(Mandatory=$true)][ValidateSet('inventory','validate','launcher','development-package','worktree','worktree-inventory')][string]$Action,
  [string]$Candidate,
  [int]$ProcessId
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
# Read-only native guard, following the managed Windows deployment collector.
# Command lines alone cannot reveal open/mapped files or a shell's exact cwd.
if (-not ('Aglit.DevGenerationInspectionV1' -as [type])) {
  Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
using Microsoft.Win32.SafeHandles;
namespace Aglit {
  public static class DevGenerationInspectionV1 {
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    private static extern uint GetLongPathName(string path, StringBuilder result, uint size);
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    private static extern uint GetShortPathName(string path, StringBuilder result, uint size);
    [StructLayout(LayoutKind.Sequential)]
    private struct NativeFileInfo {public uint Attributes;public System.Runtime.InteropServices.ComTypes.FILETIME Created,Accessed,Written;public uint Volume,SizeHigh,SizeLow,Links,IndexHigh,IndexLow;}
    [DllImport("kernel32.dll",SetLastError=true)]
    private static extern bool GetFileInformationByHandle(SafeFileHandle handle,out NativeFileInfo info);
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
    public static string LongPath(string path) {
      var buffer = new StringBuilder(32768);
      var length = GetLongPathName(path, buffer, (uint)buffer.Capacity);
      return length > 0 && length < buffer.Capacity ? buffer.ToString() : path;
    }
    private static void AssertAvailable(FileSystemInfo entry) {
      if ((entry.Attributes & FileAttributes.ReparsePoint) != 0)
        throw new IOException("Unexpected reparse point; preserving compiler generation.");
      // Request delete access with no sharing, without deleting/changing the file.
      // Check directories too: a live cwd must protect the entire generation.
      using (var handle = CreateFile(entry.FullName, 0x10000, 0, IntPtr.Zero, 3,
          0x02000000 | 0x00200000, IntPtr.Zero)) {
        if (handle.IsInvalid)
          throw new IOException("Locked or inaccessible compiler dependency; cleanup deferred.");
      }
    }
    private static string MappingPath(string file) {
      if(file.Length<260)return file;
      // Restart Manager rejects long paths with ERROR_WRITE_FAULT even when
      // CreateFile accepts the extended prefix. Use an existing native alias,
      // proving both its expanded name and kernel file identity; never skip it.
      var buffer=new StringBuilder(32768);
      uint length=GetShortPathName(@"\\?\"+file,buffer,(uint)buffer.Capacity);
      if(length==0||length>=buffer.Capacity)throw new IOException("Native mapping alias unavailable; cleanup deferred.");
      string shortPath=buffer.ToString();if(shortPath.StartsWith(@"\\?\"))shortPath=shortPath.Substring(4);
      if(shortPath.Length>=260||!String.Equals(LongPath(shortPath),file,StringComparison.OrdinalIgnoreCase))
        throw new IOException("Native mapping alias differs; cleanup deferred.");
      using(var original=CreateFile(@"\\?\"+file,0x80,7,IntPtr.Zero,3,0x00200000,IntPtr.Zero))
      using(var alias=CreateFile(shortPath,0x80,7,IntPtr.Zero,3,0x00200000,IntPtr.Zero)){
        NativeFileInfo left,right;
        if(original.IsInvalid||alias.IsInvalid||!GetFileInformationByHandle(original,out left)||!GetFileInformationByHandle(alias,out right)||
          (left.Attributes&0x410)!=0||(right.Attributes&0x410)!=0||left.Volume!=right.Volume||left.IndexHigh!=right.IndexHigh||left.IndexLow!=right.IndexLow)
          throw new IOException("Native mapping alias identity changed; cleanup deferred.");
      }
      return shortPath;
    }
    private static void AssertNoMappedOwners(List<string> files) {
      // Delete-access probes alone do not reliably detect a loaded executable.
      // Restart Manager's read-only resource registration/list also protects
      // loaded images/modules. Never invoke its shutdown/restart operations.
      for (int offset = 0; offset < files.Count; offset += 256) {
        uint session;
        if (RmStartSession(out session, 0, new StringBuilder(33)) != 0)
          throw new IOException("Mapping inventory unavailable; cleanup deferred.");
        try {
          var batch = files.GetRange(offset, Math.Min(256, files.Count - offset)).ToArray();
          for(int index=0;index<batch.Length;index++)batch[index]=MappingPath(batch[index]);
          uint registration=RmRegisterResources(session, (uint)batch.Length, batch, 0, IntPtr.Zero, 0, null);
          if (registration != 0)
            throw new IOException("Mapping inventory incomplete ("+registration+"); cleanup deferred.");
          uint needed, count = 0, reasons;
          uint status = RmGetList(session, out needed, ref count, IntPtr.Zero, out reasons);
          if (status == 234 || needed > 0)
            throw new IOException("Mapped compiler dependency has a live owner; preserving generation.");
          if (status != 0)
            throw new IOException("Mapping inventory failed; cleanup deferred.");
        } finally { RmEndSession(session); }
      }
    }
    private static void Walk(DirectoryInfo dir, ref int count, List<string> files) {
      AssertAvailable(dir);
      foreach (var entry in dir.EnumerateFileSystemInfos()) {
        if (++count > 100000) throw new IOException("Compiler inventory budget exhausted; cleanup deferred.");
        AssertAvailable(entry);
        var name = entry.Name.ToLowerInvariant();
        if (name.StartsWith(".codex") || name.StartsWith(".hermes") ||
            name == "agents" || name == "sessions" || name == "history.jsonl" ||
            (name.StartsWith("state_") && name.Contains(".sqlite")) ||
            (name.StartsWith("rollout-") && name.EndsWith(".jsonl")))
          throw new IOException("Embedded runtime data; preserving compiler generation.");
        var child = entry as DirectoryInfo;
        if (child != null) Walk(child, ref count, files);
        else files.Add(LongPath(entry.FullName.Substring(4)));
      }
    }
    private static void WalkWorktree(DirectoryInfo dir, ref int count, List<string> files) {
      AssertAvailable(dir);
      foreach (var entry in dir.EnumerateFileSystemInfos()) {
        if (++count > 100000) throw new IOException("Worktree native inventory budget exhausted.");
        AssertAvailable(entry);
        var child = entry as DirectoryInfo;
        if (child != null) WalkWorktree(child, ref count, files);
        else files.Add(LongPath(entry.FullName.Substring(4)));
      }
    }
    public static void ValidateWorktree(string candidate) {
      AppContext.SetSwitch("Switch.System.IO.UseLegacyPathHandling", false);
      AppContext.SetSwitch("Switch.System.IO.BlockLongPaths", false);
      string full=Path.GetFullPath(candidate);
      var marker=new FileInfo(Path.Combine(full,".git"));
      if(!marker.Exists || (marker.Attributes & FileAttributes.ReparsePoint)!=0)
        throw new IOException("Original registered worktree marker required.");
      var dir=new DirectoryInfo(@"\\?\"+full); int count=0;var files=new List<string>();
      WalkWorktree(dir,ref count,files);AssertNoMappedOwners(files);
    }
    public static void Validate(string candidate) {
      AppContext.SetSwitch("Switch.System.IO.UseLegacyPathHandling", false);
      AppContext.SetSwitch("Switch.System.IO.BlockLongPaths", false);
      var dir = new DirectoryInfo(@"\\?\" + Path.GetFullPath(candidate));
      Guid id;
      if (!Guid.TryParseExact(dir.Name, "D", out id))
        throw new IOException("Candidate is not a compiler generation.");
      int count = 0;
      var files = new List<string>();
      Walk(dir, ref count, files);
      AssertNoMappedOwners(files);
    }
    public static void ValidateDevelopmentPackage(string candidate) {
      AppContext.SetSwitch("Switch.System.IO.UseLegacyPathHandling", false);
      AppContext.SetSwitch("Switch.System.IO.BlockLongPaths", false);
      string full=Path.GetFullPath(candidate);
      if(!System.Text.RegularExpressions.Regex.IsMatch(full,@"\\packages\\desktop-app\\\.cache\\guest-(?:native-(?:custody|verifier)|hyperv-(?:broker-package|package)|chat-fix)-[0-9]{13}\\win-unpacked$"))
        throw new IOException("Original development package required.");
      var dir=new DirectoryInfo(@"\\?\"+full);
      int count=0;var files=new List<string>();
      Walk(dir,ref count,files);
      AssertNoMappedOwners(files);
    }
  }
}
'@
}
$references = @()
if ($Action -eq 'launcher') {
  if ($ProcessId -le 0) { throw 'Exact launcher PID is required.' }
  $rows = @(Get-CimInstance Win32_Process -Filter "ProcessId = $ProcessId" -ErrorAction Stop)
  if ($rows.Count -gt 1) { throw 'Ambiguous launcher process.' }
  $launcher = $null
  if ($rows.Count -eq 1) {
    $row = $rows[0]
    if (-not $row.CreationDate -or -not $row.ExecutablePath -or -not $row.CommandLine) {
      throw 'Launcher process ownership unavailable; cleanup deferred.'
    }
    $launcher = [pscustomobject]@{
      pid=[int]$row.ProcessId
      executablePath=[string]$row.ExecutablePath
      commandLine=[string]$row.CommandLine
      createdAt=$row.CreationDate.ToUniversalTime().ToString('o')
    }
  }
  [pscustomobject]@{complete=$true;references=@();launcher=$launcher} | ConvertTo-Json -Depth 3 -Compress
  exit 0
} elseif ($Action -in @('inventory','worktree-inventory')) {
  $rows = @(Get-CimInstance Win32_Process -ErrorAction Stop)
  if (-not $rows.Count) { throw 'Process inventory unavailable; cleanup deferred.' }
  foreach ($row in $rows) {
    # An inaccessible relevant runtime is unknown; never assume it is idle.
    if ($row.Name -match '^(node|electron|Aglit AI)\.exe$' -and
        ([string]::IsNullOrWhiteSpace([string]$row.ExecutablePath) -or
         [string]::IsNullOrWhiteSpace([string]$row.CommandLine))) {
      # A terminated process can remain in CIM briefly with empty metadata.
      # Hold its kernel occurrence while deciding; live inaccessible owners deny.
      $held=$null
      try{
        try{$held=[Diagnostics.Process]::GetProcessById($row.ProcessId);$null=$held.Handle}catch [ArgumentException]{continue}
        if($held.HasExited){continue}
        $current=Get-CimInstance Win32_Process -Filter ('ProcessId='+$row.ProcessId) -ErrorAction Stop
        if($held.HasExited){continue}
        if(!$current -or $current.CreationDate -ne $row.CreationDate){throw 'Runtime process changed; cleanup deferred.'}
        if([string]::IsNullOrWhiteSpace([string]$current.ExecutablePath) -or [string]::IsNullOrWhiteSpace([string]$current.CommandLine)){
          throw ('Runtime process ownership unavailable: '+$row.Name+' PID '+$row.ProcessId+'; cleanup deferred.')
        }
        $row=$current
      }finally{if($held){$held.Dispose()}}
    }
    if ($row.ExecutablePath) {
      $references += [string]$row.ExecutablePath
      $references += [Aglit.DevGenerationInspectionV1]::LongPath([string]$row.ExecutablePath)
    }
    if ($row.CommandLine) {
      $references += [string]$row.CommandLine
      foreach ($argument in [regex]::Matches([string]$row.CommandLine, '"([^"\r\n]+)"|([^\s"]+)')) {
        $value = $argument.Value.Trim('"')
        if ($value -match '^(?:[A-Za-z]:[\\/]|\\\\)') {
          $references += [Aglit.DevGenerationInspectionV1]::LongPath($value)
        }
      }
    }
  }
  if($Action -eq 'worktree-inventory') {
    foreach($service in @(Get-CimInstance Win32_Service -ErrorAction Stop)) {if($service.PathName){$references += [string]$service.PathName}}
    foreach($task in @(Get-ScheduledTask -ErrorAction Stop)) {foreach($entry in $task.Actions){foreach($field in @('Execute','Arguments','WorkingDirectory')){if($entry.$field){$references += [string]$entry.$field}}}}
  }
} else {
  if ([string]::IsNullOrWhiteSpace($Candidate)) { throw 'Candidate is required.' }
  if($Action -eq 'worktree'){[Aglit.DevGenerationInspectionV1]::ValidateWorktree($Candidate)}elseif($Action -eq 'development-package'){[Aglit.DevGenerationInspectionV1]::ValidateDevelopmentPackage($Candidate)}else{[Aglit.DevGenerationInspectionV1]::Validate($Candidate)}
}
# Only the Node collector consumes inventory strings. Never log command lines in proof.
[pscustomobject]@{complete=$true;references=@($references)} | ConvertTo-Json -Depth 3 -Compress
