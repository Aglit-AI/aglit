/** Fixed Desktop installer transport. Source bytes and their directory chain
 * stay leased through elevation; neither a tool request nor a receipt can
 * substitute executable code after the admitted hash has been checked. */
export const windowsSystemPromptInstallPrelude = String.raw`
if(-not ('AglitPromptSourceLease' -as [type])){
 Add-Type -TypeDefinition @'
using System;using System.IO;using System.Collections.Generic;using System.Runtime.InteropServices;using Microsoft.Win32.SafeHandles;
public sealed class AglitPromptSourceLease:IDisposable {
 readonly List<SafeFileHandle> handles=new List<SafeFileHandle>();public readonly FileStream Source;
 [DllImport("kernel32.dll",EntryPoint="CreateFileW",CharSet=CharSet.Unicode,SetLastError=true)]static extern SafeFileHandle Open(string path,uint access,uint share,IntPtr security,uint creation,uint flags,IntPtr template);
 [StructLayout(LayoutKind.Sequential)]struct Attributes{public uint flags,tag;}
 [DllImport("kernel32.dll",SetLastError=true)]static extern bool GetFileInformationByHandleEx(SafeFileHandle handle,int kind,out Attributes attributes,int size);
 static void Plain(SafeFileHandle handle){Attributes info;if(handle.IsInvalid||!GetFileInformationByHandleEx(handle,9,out info,8)||(info.flags&0x400)!=0)throw new IOException("Canonical native installer source required");}
 public AglitPromptSourceLease(string file){try{
  var chain=new List<string>();for(string at=Path.GetDirectoryName(file);!String.IsNullOrEmpty(at);at=Path.GetDirectoryName(at))chain.Add(at);chain.Reverse();
  foreach(string at in chain){var handle=Open(at,0x20080,1,IntPtr.Zero,3,0x02200000,IntPtr.Zero);handles.Add(handle);Plain(handle);}
  var source=Open(file,0x80000000,1,IntPtr.Zero,3,0x00200000,IntPtr.Zero);handles.Add(source);Plain(source);Source=new FileStream(source,FileAccess.Read);
 }catch{Dispose();throw;}}
 public void Dispose(){if(Source!=null)Source.Dispose();foreach(var handle in handles)handle.Dispose();handles.Clear();}
}
'@
}
function Invoke-AglitPromptRuntimeInstall([string]$Executable,[string]$Profile,[string]$Sha256){
 if($Sha256 -cnotmatch '^[a-f0-9]{64}$'){throw 'Admitted native installer hash required'}
 $lease=[AglitPromptSourceLease]::new($Executable)
 try{
  $hash=[Security.Cryptography.SHA256]::Create();try{$actual=([BitConverter]::ToString($hash.ComputeHash($lease.Source))).Replace('-','').ToLowerInvariant()}finally{$hash.Dispose()}
  if($actual -cne $Sha256){throw 'Native installer source changed'}
  $info=[Diagnostics.ProcessStartInfo]::new();$info.FileName=$Executable;$info.Arguments='--install-runtime "'+$Profile+'" '+$Sha256;$info.UseShellExecute=$true;$info.WindowStyle='Hidden'
  if(!([Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent())).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)){$info.Verb='runas'}
  $child=[Diagnostics.Process]::Start($info);$child.WaitForExit();return [int]$child.ExitCode
 }finally{$lease.Dispose()}
}
`;
