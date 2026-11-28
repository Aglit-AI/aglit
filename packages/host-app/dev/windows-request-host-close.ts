import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {customerWindowsPowerShell,customerWindowsPowerShellEnvironment} from '../../desktop-app/electron/customer-windows-native';

/** Development restart only. The original window performs its normal VM cleanup. */
export function requestDevelopmentHostClose(computerId:string|undefined):object {
 const source=String.raw`
$ErrorActionPreference='Stop';$r=[Console]::In.ReadToEnd()|ConvertFrom-Json
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
Add-Type -TypeDefinition @'
using System;using System.Runtime.InteropServices;
public static class AglitDevelopmentHostArguments {
 [DllImport("shell32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern IntPtr CommandLineToArgvW(string command,out int count);
 [DllImport("kernel32.dll")] static extern IntPtr LocalFree(IntPtr memory);
 delegate bool WindowVisitor(IntPtr window,IntPtr state);
 [DllImport("user32.dll")]static extern bool EnumWindows(WindowVisitor visit,IntPtr state);
 [DllImport("user32.dll")]static extern uint GetWindowThreadProcessId(IntPtr window,out uint process);
 [DllImport("user32.dll",CharSet=CharSet.Unicode)]static extern int GetClassName(IntPtr window,System.Text.StringBuilder name,int capacity);
 [DllImport("user32.dll",SetLastError=true)]static extern bool PostMessage(IntPtr window,uint message,IntPtr wparam,IntPtr lparam);
 // Close the already-admitted owner's hidden BrowserWindow without activating it.
 public static bool CloseHidden(uint process){bool closed=false;EnumWindows((window,state)=>{uint actual;GetWindowThreadProcessId(window,out actual);if(actual!=process)return true;var name=new System.Text.StringBuilder(256);GetClassName(window,name,name.Capacity);if(name.ToString()!="Chrome_WidgetWin_1")return true;closed=PostMessage(window,0x0010,IntPtr.Zero,IntPtr.Zero);return !closed;},IntPtr.Zero);return closed;}
 public static string[] Read(string command){int count;IntPtr at=CommandLineToArgvW(command,out count);if(at==IntPtr.Zero||count<1||count>40)throw new InvalidOperationException();try{string[] result=new string[count];for(int i=0;i<count;i++)result[i]=Marshal.PtrToStringUni(Marshal.ReadIntPtr(at,i*IntPtr.Size));return result;}finally{LocalFree(at);}}
}
'@
$closed=0
foreach($row in @(Get-CimInstance Win32_Process -Filter "Name='electron.exe'")){
 if($row.ProcessId -eq $r.current -or $row.ExecutablePath -cne $r.executable -or !$row.CommandLine){continue}
 $arguments=[AglitDevelopmentHostArguments]::Read($row.CommandLine)
 if($arguments.Count -ge 3 -and $arguments[1] -ceq $r.storeEntry -and '--background' -cin $arguments){
  $launchArgs=@($arguments|Where-Object{$_.StartsWith('--source-launch=',[StringComparison]::Ordinal)})
  if($launchArgs.Count -ne 1){throw 'Changed Host process preserved'}
  $file=$launchArgs[0].Substring('--source-launch='.Length);$folder=Split-Path -Parent $file
  if((Split-Path -Parent $folder) -cne $r.launches -or (Split-Path -Leaf $folder) -cnotmatch '^[a-f0-9-]{36}$' -or (Split-Path -Leaf $file) -cne 'launch.json' -or [IO.Path]::GetFullPath($file) -cne $file){throw 'Changed Host process preserved'}
  foreach($candidate in @($file,$folder,$r.launches)){
   $item=Get-Item -LiteralPath $candidate -Force
   if(($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $item.LinkType -eq 'HardLink'){throw 'Changed Host process preserved'}
   $acl=Get-Acl -LiteralPath $candidate
   if($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -notin @($sid,'S-1-5-32-544')){throw 'Foreign Host process preserved'}
   foreach($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -notin @($sid,'S-1-5-18','S-1-5-32-544')){throw 'Foreign Host process preserved'}}
  }
  if((Get-Item -LiteralPath $file).Length -gt 65536){throw 'Changed Host process preserved'}
  $launch=[IO.File]::ReadAllText($file)|ConvertFrom-Json
  if((@($launch.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'args,familyName,kind' -or $launch.kind -cne 'aglit-windows-store-source-launch-v1' -or $launch.args -isnot [array] -or $launch.args.Count -lt 2 -or $launch.args.Count -gt 40 -or @($launch.args|Where-Object{$_ -isnot [string] -or $_.Length -gt 4096}).Count){throw 'Changed Host process preserved'}
  $arguments=@($arguments[0])+$launch.args
 }
 if($arguments.Count -lt 3 -or $arguments[1] -cne $r.entry -or '--background' -cnotin $arguments){continue}
 $selected=@($arguments|Where-Object{$_.StartsWith('--aglit-mini-computer=',[StringComparison]::Ordinal)})
 if(($r.computer -and ($selected.Count -ne 1 -or $selected[0] -cne ('--aglit-mini-computer='+$r.computer))) -or (!$r.computer -and $selected.Count)){continue}
 $handle=$null
 try{
  try{$handle=[Diagnostics.Process]::GetProcessById($row.ProcessId);$null=$handle.Handle}catch [ArgumentException]{continue}
  if($handle.HasExited){continue}
  $current=Get-CimInstance Win32_Process -Filter ('ProcessId='+$row.ProcessId)
  if(!$current -or $current.CreationDate -ne $row.CreationDate -or $current.ExecutablePath -cne $r.executable -or $current.CommandLine -cne $row.CommandLine){throw 'Changed Host process preserved'}
  $owner=Invoke-CimMethod -InputObject $current -MethodName GetOwnerSid
  if($owner.ReturnValue -ne 0 -or $owner.Sid -cne $sid){throw 'Foreign Host process preserved'}
  if($handle.HasExited){continue};$requested=if($handle.MainWindowHandle -eq [IntPtr]::Zero){[AglitDevelopmentHostArguments]::CloseHidden([uint32]$row.ProcessId)}else{$handle.CloseMainWindow()};if(!$requested){throw 'Original Host close request unavailable'};$closed++
 }finally{if($handle){$handle.Dispose()}}
}
@{kind='aglit-development-host-close-request-v1';requested=$closed}|ConvertTo-Json -Compress
`;
 try{return JSON.parse(execFileSync(customerWindowsPowerShell(),['-NoLogo','-NoProfile','-NonInteractive','-WindowStyle','Hidden','-Command',source],{input:JSON.stringify({current:process.pid,executable:process.execPath,entry:path.join(__dirname,'main.cjs'),storeEntry:path.join(__dirname,'windows-store-entry.cjs'),launches:path.join(__dirname,'windows-store-development','launches'),computer:computerId??null}),encoding:'utf8',timeout:20000,maxBuffer:4096,windowsHide:true,env:customerWindowsPowerShellEnvironment(),stdio:['pipe','pipe','pipe']}));}catch(error){const detail=String((error as {stderr?:Buffer}).stderr??'');return{kind:'aglit-development-host-close-request-v1',preserved:true,reason:['Open Host window preserved','Changed Host process preserved','Foreign Host process preserved','Closed Host exit unconfirmed'].find(value=>detail.includes(value))??'native-retirement-unavailable'};}
}
