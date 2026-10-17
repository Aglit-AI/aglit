# Internal native file constructor. Never repairs or overwrites an existing file.
Add-Type -TypeDefinition @'
using System;using System.IO;using System.Text;using System.Runtime.InteropServices;using System.Security.AccessControl;using System.Security.Principal;using Microsoft.Win32.SafeHandles;
public static class AglitManagedEnrollmentFile {
 [StructLayout(LayoutKind.Sequential)]struct Information{public uint Attributes;public System.Runtime.InteropServices.ComTypes.FILETIME Creation;public System.Runtime.InteropServices.ComTypes.FILETIME Access;public System.Runtime.InteropServices.ComTypes.FILETIME Write;public uint Volume;public uint SizeHigh;public uint SizeLow;public uint Links;public uint IndexHigh;public uint IndexLow;}
 [DllImport("kernel32.dll",SetLastError=true)]static extern bool GetFileInformationByHandle(SafeFileHandle handle,out Information info);
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)]static extern uint GetFinalPathNameByHandle(SafeFileHandle handle,StringBuilder path,uint size,uint flags);
 public static void Assert(FileStream stream,string expectedPath,string sid,long length){
  Information info;if(!GetFileInformationByHandle(stream.SafeFileHandle,out info)||info.Links!=1||(info.Attributes&0x410)!=0||(((long)info.SizeHigh<<32)|info.SizeLow)!=length)throw new IOException("Original private file required");
  var path=new StringBuilder(4096);var count=GetFinalPathNameByHandle(stream.SafeFileHandle,path,4096,0);if(count==0||count>=4096||!String.Equals(path.ToString(),@"\\?\"+expectedPath,StringComparison.OrdinalIgnoreCase))throw new IOException("Canonical private file required");
  var acl=stream.GetAccessControl();if(!acl.AreAccessRulesProtected||acl.GetOwner(typeof(SecurityIdentifier)).Value!=sid)throw new IOException("Original file owner required");
  foreach(FileSystemAccessRule rule in acl.GetAccessRules(true,true,typeof(SecurityIdentifier))){if(rule.AccessControlType!=AccessControlType.Allow||(rule.IdentityReference.Value!=sid&&rule.IdentityReference.Value!="S-1-5-18"))throw new IOException("Private file access required");}
 }
}
'@
function New-AglitManagedEnrollmentFile([string]$Path,[string]$RuntimeSid){
 if(!$Path -or ![IO.Path]::IsPathRooted($Path) -or [IO.Path]::GetFullPath($Path) -ine $Path -or $RuntimeSid -cne [Security.Principal.WindowsIdentity]::GetCurrent().User.Value){throw 'Original native private file scope required'}
 $sid=New-Object Security.Principal.SecurityIdentifier($RuntimeSid);$security=New-Object Security.AccessControl.FileSecurity;$security.SetOwner($sid);$security.SetAccessRuleProtection($true,$false)
 foreach($who in @($sid,(New-Object Security.Principal.SecurityIdentifier('S-1-5-18')))){$security.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($who,'FullControl','Allow')))}
 $rights=[Security.AccessControl.FileSystemRights]::Read -bor [Security.AccessControl.FileSystemRights]::Write -bor [Security.AccessControl.FileSystemRights]::ReadPermissions
 $stream=[IO.FileStream]::new($Path,[IO.FileMode]::CreateNew,$rights,[IO.FileShare]::None,4096,[IO.FileOptions]::WriteThrough,$security)
 try{[AglitManagedEnrollmentFile]::Assert($stream,$Path,$RuntimeSid,0);return $stream}catch{$stream.Dispose();throw 'New private file admission failed; inspect the retained original file'}
}
function Write-AglitManagedEnrollmentFile([IO.FileStream]$Stream,[string]$Path,[string]$RuntimeSid,[byte[]]$Bytes){
 [AglitManagedEnrollmentFile]::Assert($Stream,$Path,$RuntimeSid,0)
 $Stream.Write($Bytes,0,$Bytes.Length);$Stream.Flush($true)
 [AglitManagedEnrollmentFile]::Assert($Stream,$Path,$RuntimeSid,$Bytes.Length)
 $hash=[Security.Cryptography.SHA256]::Create();try{$expected=[Convert]::ToBase64String($hash.ComputeHash($Bytes));$Stream.Position=0;$actual=[Convert]::ToBase64String($hash.ComputeHash($Stream));if($actual -cne $expected){throw 'Private file readback failed'}}finally{$hash.Dispose()}
 [AglitManagedEnrollmentFile]::Assert($Stream,$Path,$RuntimeSid,$Bytes.Length)
}
