'use strict';
// Native Windows ACL operations for this adapter's private transport only.
// No credentials, remote permissions, machine policy or account changes.
const {execFileSync}=require('node:child_process');
const path=require('node:path');
function windowsCall(operation,target) {
  if(process.platform!=='win32' || !['protect-directory','verify-directory','protect-pipe','verify-pipe','verify-file','browser-parent'].includes(operation))
    throw Error('Unsupported Windows browser transport operation');
  const script=String.raw`
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
$operation=$env:AGLIT_BROWSER_ACL_OPERATION
$target=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:AGLIT_BROWSER_ACL_TARGET))
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
if($operation -eq 'browser-parent'){
  $pidValue=[int]$target
  for($depth=0;$depth -lt 5;$depth++){
    $p=Get-CimInstance Win32_Process -Filter ("ProcessId="+$pidValue)
    if(!$p){throw 'Original browser process unavailable'}
    if($p.Name -ieq 'chrome.exe'){
      $ownerSid=Invoke-CimMethod -InputObject $p -MethodName GetOwnerSid
      if($ownerSid.Sid -ne $sid){throw 'Original browser OS user changed'}
      $exe=$p.ExecutablePath
      $signature=Get-AuthenticodeSignature -LiteralPath $exe
      if($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notmatch 'O=Google (LLC|Inc)'){throw 'Verified Google Chrome required'}
      [Console]::Write((@{pid=[int]$p.ProcessId;appId=$exe;appName='Google Chrome'}|ConvertTo-Json -Compress));exit 0
    }
    if($p.Name -notin @('cmd.exe','node.exe','sh.exe')){throw 'Original Chrome native host parent required'}
    $pidValue=[int]$p.ParentProcessId
  }
  throw 'Original Chrome parent unavailable'
}
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class AglitBrowserAcl {
 [DllImport("advapi32.dll",CharSet=CharSet.Unicode,SetLastError=true)]
 public static extern bool ConvertStringSecurityDescriptorToSecurityDescriptor(string s,uint revision,out IntPtr descriptor,out uint size);
 [DllImport("advapi32.dll",CharSet=CharSet.Unicode,SetLastError=true)]
 public static extern uint SetNamedSecurityInfo(string name,int type,uint info,IntPtr owner,IntPtr group,IntPtr dacl,IntPtr sacl);
 [DllImport("advapi32.dll",CharSet=CharSet.Unicode,SetLastError=true)]
 public static extern uint GetNamedSecurityInfo(string name,int type,uint info,out IntPtr owner,out IntPtr group,out IntPtr dacl,out IntPtr sacl,out IntPtr descriptor);
 [DllImport("advapi32.dll",SetLastError=true)]
 public static extern bool GetSecurityDescriptorDacl(IntPtr descriptor,out bool present,out IntPtr dacl,out bool defaulted);
 [DllImport("advapi32.dll",SetLastError=true)]
 public static extern uint GetSecurityDescriptorLength(IntPtr descriptor);
 [DllImport("kernel32.dll")]public static extern IntPtr LocalFree(IntPtr memory);
}
'@
$isPipe=$operation.EndsWith('-pipe')
if($isPipe -and $target -notmatch '^\\\\\.\\pipe\\aglit-browser-[a-f0-9]{32}$'){throw 'Exact owned browser pipe required'}
if(!$isPipe){
 $item=Get-Item -LiteralPath $target -Force
 if(($operation -eq 'verify-file' -and $item.PSIsContainer) -or ($operation -ne 'verify-file' -and !$item.PSIsContainer) -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Original private browser directory required'}
}
if($operation.StartsWith('protect-')){
 $sddl=if($isPipe){"D:P(A;;GA;;;SY)(A;;GA;;;$sid)"}else{"D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;$sid)"}
 $descriptor=[IntPtr]::Zero;$size=[uint32]0
 if(![AglitBrowserAcl]::ConvertStringSecurityDescriptorToSecurityDescriptor($sddl,1,[ref]$descriptor,[ref]$size)){throw 'Private transport ACL construction failed'}
 try{
  $present=$false;$defaulted=$false;$dacl=[IntPtr]::Zero
  if(![AglitBrowserAcl]::GetSecurityDescriptorDacl($descriptor,[ref]$present,[ref]$dacl,[ref]$defaulted)-or !$present){throw 'Private transport DACL unavailable'}
  $status=[AglitBrowserAcl]::SetNamedSecurityInfo($target,1,[uint32]2147483652,[IntPtr]::Zero,[IntPtr]::Zero,$dacl,[IntPtr]::Zero)
  if($status -ne 0){throw 'Private transport ACL application failed'}
 }finally{[void][AglitBrowserAcl]::LocalFree($descriptor)}
}
$owner=[IntPtr]::Zero;$group=[IntPtr]::Zero;$dacl=[IntPtr]::Zero;$sacl=[IntPtr]::Zero;$descriptor=[IntPtr]::Zero
$status=[AglitBrowserAcl]::GetNamedSecurityInfo($target,1,4,[ref]$owner,[ref]$group,[ref]$dacl,[ref]$sacl,[ref]$descriptor)
if($status -ne 0){throw 'Private transport ACL readback failed'}
try{
 $size=[AglitBrowserAcl]::GetSecurityDescriptorLength($descriptor)
 $bytes=[byte[]]::new($size);[Runtime.InteropServices.Marshal]::Copy($descriptor,$bytes,0,$size)
 $security=[Security.AccessControl.RawSecurityDescriptor]::new($bytes,0)
 if(!$security.DiscretionaryAcl -or $security.DiscretionaryAcl.Count -ne 2){throw 'Private transport DACL mismatch'}
 foreach($ace in $security.DiscretionaryAcl){
  if($ace.AceType -ne [Security.AccessControl.AceType]::AccessAllowed -or $ace.SecurityIdentifier.Value -notin @($sid,'S-1-5-18')){throw 'Unexpected native transport access'}
 }
 [Console]::Write('private-browser-transport')
}finally{[void][AglitBrowserAcl]::LocalFree($descriptor)}
`;
  const env={...process.env,AGLIT_BROWSER_ACL_OPERATION:operation,
    AGLIT_BROWSER_ACL_TARGET:Buffer.from(String(target),'utf8').toString('base64')};
  delete env.PSModulePath;
  let result;
  try { result=execFileSync(path.join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe'),
    ['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],
    {env,encoding:'utf8',timeout:10000,maxBuffer:16384,windowsHide:true,stdio:['ignore','pipe','pipe']});
  } catch {
    // Child-process errors include the encoded script and raw native diagnostics.
    // Keep the public failure bounded without weakening any verification.
    throw Error(operation==='browser-parent'
      ? 'Original signed Google Chrome process could not be verified.'
      : 'Private browser transport verification failed ('+operation+').');
  }
  if(operation==='browser-parent')return JSON.parse(result);
  if(result!=='private-browser-transport')throw Error('Private native browser transport verification failed');
}
module.exports={windowsCall};
