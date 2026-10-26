$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'
$r=[Console]::In.ReadToEnd()|ConvertFrom-Json
if((@($r.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'file,pid'){throw 'Closed source context lookup required'}
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value;$acl=Get-Acl -LiteralPath $r.file
if($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -notin @($sid,'S-1-5-32-544')){throw 'Original source launch owner required'}
foreach($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -notin @($sid,'S-1-5-18','S-1-5-32-544')){throw 'Private source launch required'}}
Add-Type -TypeDefinition @'
using System;using System.Text;using System.Runtime.InteropServices;
public static class AglitSourceIdentity {
 [DllImport("kernel32.dll")]static extern IntPtr OpenProcess(uint access,bool inherit,uint pid);
 [DllImport("kernel32.dll")]static extern bool CloseHandle(IntPtr handle);
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode)]static extern int GetPackageFullName(IntPtr process,ref uint size,StringBuilder name);
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode)]static extern int GetPackageFamilyName(IntPtr process,ref uint size,StringBuilder name);
 [DllImport("advapi32.dll")]static extern bool OpenProcessToken(IntPtr process,uint access,out IntPtr token);
 [DllImport("advapi32.dll")]static extern bool GetTokenInformation(IntPtr token,int type,out int value,uint size,out uint count);
 public static string[] Read(uint pid){
  var process=OpenProcess(0x1000,false,pid);if(process==IntPtr.Zero)throw new Exception("Original source process unavailable");
  try{
   uint size=0;if(GetPackageFullName(process,ref size,null)!=122)throw new Exception("Source process has no Windows package identity");
   var full=new StringBuilder((int)size);if(GetPackageFullName(process,ref size,full)!=0)throw new Exception("Source identity unavailable");
   size=0;if(GetPackageFamilyName(process,ref size,null)!=122)throw new Exception("Source family unavailable");
   var family=new StringBuilder((int)size);if(GetPackageFamilyName(process,ref size,family)!=0)throw new Exception("Source family unavailable");
   IntPtr token;if(!OpenProcessToken(process,8,out token))throw new Exception("Source token unavailable");
   try{int elevated,container;uint count;if(!GetTokenInformation(token,20,out elevated,4,out count)||!GetTokenInformation(token,29,out container,4,out count))throw new Exception("Source token unavailable");return new[]{full.ToString(),family.ToString(),elevated.ToString(),container.ToString()};}
   finally{CloseHandle(token);}
  }finally{CloseHandle(process);}
 }
}
'@
$v=[AglitSourceIdentity]::Read([uint32]$r.pid)
@{fullName=$v[0];familyName=$v[1];elevated=($v[2] -eq '1');appContainer=($v[3] -eq '1')}|ConvertTo-Json -Compress
