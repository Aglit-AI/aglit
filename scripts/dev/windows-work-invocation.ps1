$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
try {
  $text = [Environment]::GetEnvironmentVariable('AGLIT_WORK_INVOCATION_REQUEST', 'Process')
  if (!$text -or $text.Length -gt 16384) { throw 'Bounded request required' }
  $request = $text | ConvertFrom-Json
  if (($request.PSObject.Properties.Name | Sort-Object) -join ',' -cne 'base,lockPath,lockRoot,pid' -or
      $request.pid -isnot [int] -or $request.pid -lt 2) { throw 'Closed request required' }
  foreach ($value in @($request.base, $request.lockRoot, $request.lockPath)) {
    if ($value -isnot [string] -or $value.Length -gt 4096 -or $value -notmatch '^[A-Za-z]:\\' -or
        $value -match '[\x00-\x1f\x7f]' -or [IO.Path]::GetFullPath($value) -ine $value) { throw 'Canonical path required' }
  }
  if ([IO.Path]::GetDirectoryName($request.lockRoot) -ine $request.base -or
      [IO.Path]::GetFileName($request.lockRoot) -cnotmatch '^aglit-work-invocation-[a-f0-9]{6}$' -or
      $request.lockPath -ine (Join-Path $request.lockRoot 'aglit-low-resource--1-0.lock')) { throw 'Exact fresh work scope required' }
  $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
  $self = Get-CimInstance Win32_Process -Filter ('ProcessId=' + $PID)
  $parent = Get-CimInstance Win32_Process -Filter ('ProcessId=' + $request.pid)
  if ($sid -notmatch '^S-1-5-21-(\d+-){3}\d+$' -or $self.ParentProcessId -ne $request.pid -or
      !$parent -or (Invoke-CimMethod -InputObject $parent -MethodName GetOwnerSid).Sid -cne $sid) { throw 'Original native user and parent required' }
  Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.Text;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;
public static class AglitPrivateWorkDirectories {
 [StructLayout(LayoutKind.Sequential)] struct Attributes { public uint Length; public IntPtr Descriptor; [MarshalAs(UnmanagedType.Bool)] public bool Inherit; }
 [StructLayout(LayoutKind.Sequential)] struct Info { public uint Attributes; public System.Runtime.InteropServices.ComTypes.FILETIME Created,Accessed,Written; public uint Volume,HighSize,LowSize,Links,HighIndex,LowIndex; }
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern SafeFileHandle CreateFile(string path,uint access,uint share,IntPtr security,uint create,uint flags,IntPtr template);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("kernel32.dll",EntryPoint="CreateDirectoryW",CharSet=CharSet.Unicode,SetLastError=true)] static extern bool CreateDirectory(string path,ref Attributes attributes);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("kernel32.dll",SetLastError=true)] static extern bool GetFileInformationByHandle(SafeFileHandle handle,out Info info);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern uint GetFinalPathNameByHandle(SafeFileHandle handle,StringBuilder path,uint length,uint flags);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("advapi32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern bool ConvertStringSecurityDescriptorToSecurityDescriptor(string text,uint revision,out IntPtr descriptor,out uint length);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("kernel32.dll")] static extern IntPtr LocalFree(IntPtr memory);
 static Info Inspect(SafeFileHandle handle,string path) {
  Info info;var name=new StringBuilder(32768);uint length=GetFinalPathNameByHandle(handle,name,32768,0);
  if(handle.IsInvalid||!GetFileInformationByHandle(handle,out info)||info.Links!=1||(info.Attributes&0x400)!=0||(info.Attributes&0x10)==0||length==0||length>=32768||!String.Equals(name.ToString(),@"\\?\"+path,StringComparison.OrdinalIgnoreCase))throw new InvalidOperationException();
  return info;
 }
 static void Private(string path,string sid) {
  var acl=Directory.GetAccessControl(path,AccessControlSections.Owner|AccessControlSections.Access);
  var rules=acl.GetAccessRules(true,true,typeof(SecurityIdentifier));bool user=false,system=false;
  if(acl.GetOwner(typeof(SecurityIdentifier)).Value!=sid||!acl.AreAccessRulesProtected||rules.Count!=2)throw new InvalidOperationException();
  foreach(FileSystemAccessRule rule in rules) {
   string who=rule.IdentityReference.Value;
   if(rule.IsInherited||rule.AccessControlType!=AccessControlType.Allow||rule.FileSystemRights!=FileSystemRights.FullControl||rule.InheritanceFlags!=(InheritanceFlags.ContainerInherit|InheritanceFlags.ObjectInherit)||rule.PropagationFlags!=PropagationFlags.None||(who!=sid&&who!="S-1-5-18"))throw new InvalidOperationException();
   if(who==sid)user=true;else system=true;
  }
  if(!user||!system)throw new InvalidOperationException();
 }
 public static void Create(string parent,string root,string child,string sid) {
  // Hold the shared parent against rename/deletion. It need not be private:
  // neither its DACL nor any existing object is changed or admitted as input.
  using(var held=CreateFile(parent,0x20080,3,IntPtr.Zero,3,0x2200000,IntPtr.Zero)) {
   Info before=Inspect(held,parent);IntPtr descriptor;uint length;
   if(!ConvertStringSecurityDescriptorToSecurityDescriptor("O:"+sid+"D:P(A;OICI;FA;;;"+sid+")(A;OICI;FA;;;SY)",1,out descriptor,out length))throw new InvalidOperationException();
   try {
    var attributes=new Attributes{Length=(uint)Marshal.SizeOf(typeof(Attributes)),Descriptor=descriptor,Inherit=false};
    if(!CreateDirectory(root,ref attributes))throw new InvalidOperationException();
    using(var rootHandle=CreateFile(root,0x20080,3,IntPtr.Zero,3,0x2200000,IntPtr.Zero)) {
     Inspect(rootHandle,root);Private(root,sid);
     if(!CreateDirectory(child,ref attributes))throw new InvalidOperationException();
     using(var childHandle=CreateFile(child,0x20080,3,IntPtr.Zero,3,0x2200000,IntPtr.Zero)) {Inspect(childHandle,child);Private(child,sid);}
     Inspect(rootHandle,root);Private(root,sid);
    }
    Info after=Inspect(held,parent);if(before.Volume!=after.Volume||before.HighIndex!=after.HighIndex||before.LowIndex!=after.LowIndex)throw new InvalidOperationException();
   } finally { LocalFree(descriptor); }
  }
 }
}
'@
  [AglitPrivateWorkDirectories]::Create($request.base, $request.lockRoot, $request.lockPath, $sid)
  Write-Output 'private-work-directories-created'
} catch {
  [Console]::Error.Write('Private Windows work directory creation failed; preserve partial output.')
  exit 1
}
