import {customerWindowsPrivateFilePrelude} from './customer-windows-private-file';

/** Original guest, read-only native browser chrome inspection. No page text,
 * browser permission changes, input, navigation, or window activation. */
export const customerWindowsNativeTabDiagnostic=customerWindowsPrivateFilePrelude+String.raw`
$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'
$r=[Console]::In.ReadToEnd()|ConvertFrom-Json
if((@($r.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'owner'){throw 'Closed native tab inspection required'}
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
if($sid -cne $r.owner.guestSid -or (Get-CimInstance Win32_ComputerSystemProduct).UUID.ToLowerInvariant() -cne $r.owner.guestHardwareId){throw 'Original enrolled guest required'}
$profile=Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Aglit Customer Guest\profile'
$markerFile=Join-Path $profile 'native-local-owner.json';[AglitPrivateGuestFile]::Verify($markerFile,$sid,$false)
$marker=Get-Content -LiteralPath $markerFile -Raw|ConvertFrom-Json
foreach($key in @('kind','installationId','hostBinding','vmId','guestSid','guestHardwareId','enrollmentRevision')){if($marker.$key -cne $r.owner.$key){throw 'Original native tab enrollment required'}}
$nonce=[guid]::NewGuid().ToString();$folder=Join-Path $profile ('native-tab-inspection-'+$nonce)
[void][IO.Directory]::CreateDirectory($folder)
$acl=New-Object Security.AccessControl.DirectorySecurity;$identity=[Security.Principal.SecurityIdentifier]::new($sid)
$acl.SetOwner($identity);$acl.SetAccessRuleProtection($true,$false)
foreach($who in @($identity,[Security.Principal.SecurityIdentifier]::new('S-1-5-18'))){$acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($who,'FullControl','ContainerInherit,ObjectInherit','None','Allow'))}
Set-Acl -LiteralPath $folder -AclObject $acl
$script=Join-Path $folder 'inspect.ps1';$result=Join-Path $folder 'result.json'
$worker=@'
$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'
$stage='original-identity'
function Stage([string]$value){$script:stage=$value;[IO.File]::WriteAllText((Join-Path $PSScriptRoot 'progress.json'),(@{phase=$value}|ConvertTo-Json -Compress))}
try{
Stage 'original-identity'
$r=Get-Content -LiteralPath (Join-Path $PSScriptRoot 'owner.json') -Raw|ConvertFrom-Json
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
if($sid -cne $r.guestSid -or (Get-CimInstance Win32_ComputerSystemProduct).UUID.ToLowerInvariant() -cne $r.guestHardwareId -or [Diagnostics.Process]::GetCurrentProcess().SessionId -le 0){throw 'Original interactive guest required'}
Stage 'native-framework'
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes,WindowsBase
Add-Type -ReferencedAssemblies @('System.dll','System.Core.dll',[System.Windows.Automation.AutomationElement].Assembly.Location,[System.Windows.Automation.ControlType].Assembly.Location,[System.Windows.Rect].Assembly.Location) -TypeDefinition @"
using System;using System.Collections.Generic;using System.Runtime.InteropServices;using System.Windows.Automation;
public sealed class NativeTabInfo{public int position,size;public string automationId,className;public bool selected,selectionPattern,invokePattern,offscreen;}
public sealed class NativeChromeInfo{public long windowId;public uint pid;public int left,top,width,height;public bool visible;public List<NativeTabInfo> tabs=new List<NativeTabInfo>();}
public static class NativeChromeTabs{
 delegate bool Visitor(IntPtr window,IntPtr state);
 [StructLayout(LayoutKind.Sequential)]struct Rect{public int left,top,right,bottom;}
 [DllImport("user32.dll")]static extern bool EnumWindows(Visitor visit,IntPtr state);
 [DllImport("user32.dll")]static extern bool IsWindowVisible(IntPtr window);
 [DllImport("user32.dll")]static extern uint GetWindowThreadProcessId(IntPtr window,out uint pid);
 [DllImport("user32.dll")]static extern bool GetWindowRect(IntPtr window,out Rect rect);
 [DllImport("user32.dll",CharSet=CharSet.Unicode)]static extern int GetClassName(IntPtr window,System.Text.StringBuilder name,int count);
 static void Read(AutomationElement node,List<NativeTabInfo> tabs,int depth,ref int budget){
  if(node==null||depth>12||--budget<0||tabs.Count>=256)return;
  var current=node.Current;
  if(current.ControlType==ControlType.Document||current.ClassName=="Chrome_RenderWidgetHostHWND")return;
  if(current.ControlType==ControlType.TabItem){
   object selection,invoke;bool hasSelection=node.TryGetCurrentPattern(SelectionItemPattern.Pattern,out selection);
   bool hasInvoke=node.TryGetCurrentPattern(InvokePattern.Pattern,out invoke);
   var positionProperty=AutomationProperty.LookupById(30152);var sizeProperty=AutomationProperty.LookupById(30153);
   var position=positionProperty==null?null:node.GetCurrentPropertyValue(positionProperty,true);
   var size=sizeProperty==null?null:node.GetCurrentPropertyValue(sizeProperty,true);
   tabs.Add(new NativeTabInfo{position=position is int?(int)position:0,size=size is int?(int)size:0,automationId=current.AutomationId,className=current.ClassName,selected=hasSelection&&((SelectionItemPattern)selection).Current.IsSelected,selectionPattern=hasSelection,invokePattern=hasInvoke,offscreen=current.IsOffscreen});
   return;
  }
  var walker=TreeWalker.ControlViewWalker;
  for(var child=walker.GetFirstChild(node);child!=null&&budget>0;child=walker.GetNextSibling(child))Read(child,tabs,depth+1,ref budget);
 }
 public static uint[] WindowProcesses(){
  var pids=new HashSet<uint>();EnumWindows((window,state)=>{var name=new System.Text.StringBuilder(256);GetClassName(window,name,name.Capacity);uint pid;GetWindowThreadProcessId(window,out pid);if(name.ToString()=="Chrome_WidgetWin_1")pids.Add(pid);return true;},IntPtr.Zero);return new List<uint>(pids).ToArray();
 }
 public static List<NativeChromeInfo> Inspect(uint[] pids){
  var allowed=new HashSet<uint>(pids);var result=new List<NativeChromeInfo>();
  EnumWindows((window,state)=>{uint pid;GetWindowThreadProcessId(window,out pid);if(!allowed.Contains(pid)||result.Count>=16)return true;var name=new System.Text.StringBuilder(256);GetClassName(window,name,name.Capacity);if(name.ToString()!="Chrome_WidgetWin_1")return true;
   Rect rect;if(!GetWindowRect(window,out rect))return true;
   var value=new NativeChromeInfo{windowId=window.ToInt64(),pid=pid,left=rect.left,top=rect.top,width=rect.right-rect.left,height=rect.bottom-rect.top,visible=IsWindowVisible(window)};
   int budget=1024;try{Read(AutomationElement.FromHandle(window),value.tabs,0,ref budget);}catch{}
   result.Add(value);return true;},IntPtr.Zero);return result;
 }
}
"@
Stage 'chrome-publisher'
$chrome=Join-Path $env:ProgramFiles 'Google\Chrome\Application\chrome.exe';$signature=Get-AuthenticodeSignature -LiteralPath $chrome
if($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notmatch '(^|,\s*)O=Google LLC(,|$)'){throw 'Verified original Chrome required'}
Stage 'original-window-owner'
$windowPids=[NativeChromeTabs]::WindowProcesses()
$pids=@(Get-CimInstance Win32_Process -Filter "Name='chrome.exe'"|Where-Object{[uint32]$_.ProcessId -in $windowPids -and $_.ExecutablePath -ieq $chrome -and $_.SessionId -eq [Diagnostics.Process]::GetCurrentProcess().SessionId}|ForEach-Object{if((Invoke-CimMethod -InputObject $_ -MethodName GetOwnerSid).Sid -ceq $sid){[uint32]$_.ProcessId}})
Stage 'native-tabs'
$value=@{kind='aglit-native-tab-inspection-v1';windows=[NativeChromeTabs]::Inspect([uint32[]]$pids);pageContentRead=$false;inputSent=$false}
[IO.File]::WriteAllText((Join-Path $PSScriptRoot 'result.json'),($value|ConvertTo-Json -Compress -Depth 6))
}catch{
 [IO.File]::WriteAllText((Join-Path $PSScriptRoot 'result.json'),(@{kind='aglit-native-tab-inspection-v1';unavailable=$true;phase=$stage;nativeClass=$_.Exception.GetType().Name;pageContentRead=$false;inputSent=$false}|ConvertTo-Json -Compress))
}
'@
[IO.File]::WriteAllText($script,$worker,[Text.UTF8Encoding]::new($true))
[IO.File]::WriteAllText((Join-Path $folder 'owner.json'),($r.owner|ConvertTo-Json -Compress))
$name='Aglit Native Tab Inspection '+$nonce;$powershell=Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$arguments='-NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy RemoteSigned -STA -File "'+$script+'"'
if(Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue){throw 'Existing native inspection preserved'}
$registered=$false
try{
 $action=New-ScheduledTaskAction -Execute $powershell -Argument $arguments
 $principal=New-ScheduledTaskPrincipal -UserId $sid -LogonType Interactive -RunLevel Limited
 $settings=New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::FromSeconds(45))
 Register-ScheduledTask -TaskName $name -Action $action -Principal $principal -Settings $settings|Out-Null;$registered=$true
 Start-ScheduledTask -TaskName $name
 $deadline=[DateTime]::UtcNow.AddSeconds(40)
 while(!(Test-Path -LiteralPath $result -PathType Leaf)){
  if([DateTime]::UtcNow -gt $deadline){
   $phase='task-start';$progress=Join-Path $folder 'progress.json'
   if(Test-Path -LiteralPath $progress -PathType Leaf){[AglitPrivateGuestFile]::Verify($progress,$sid,$true);if((Get-Item -LiteralPath $progress).Length -gt 256){throw 'Bounded native phase required'};$observed=Get-Content -LiteralPath $progress -Raw|ConvertFrom-Json;if($observed.phase -cin @('original-identity','native-framework','chrome-publisher','original-window-owner','native-tabs')){$phase=$observed.phase}}
   $info=Get-ScheduledTaskInfo -TaskName $name
   [Console]::Write((@{kind='aglit-native-tab-inspection-v1';unavailable=$true;timedOut=$true;phase=$phase;taskResult=$info.LastTaskResult;pageContentRead=$false;inputSent=$false}|ConvertTo-Json -Compress));return
  };Start-Sleep -Milliseconds 200
 }
 [AglitPrivateGuestFile]::Verify($result,$sid,$true)
 if((Get-Item -LiteralPath $result).Length -gt 131072){throw 'Bounded native tab observation required'}
 [Console]::Write([IO.File]::ReadAllText($result))
}finally{
 if($registered){
  $task=Get-ScheduledTask -TaskName $name
  $taskSid=if($task.Principal.UserId -cmatch '^S-1-'){$task.Principal.UserId}else{[Security.Principal.NTAccount]::new($task.Principal.UserId).Translate([Security.Principal.SecurityIdentifier]).Value}
  if(@($task.Actions).Count -ne 1 -or $task.Actions[0].Execute -ine $powershell -or $task.Actions[0].Arguments -cne $arguments -or $task.Principal.RunLevel -ne 'Limited' -or $taskSid -cne $sid){throw 'Changed native inspection task preserved'}
  if($task.State -eq 'Running'){Stop-ScheduledTask -TaskName $name}
  Unregister-ScheduledTask -TaskName $name -Confirm:$false
 }
}
`;
