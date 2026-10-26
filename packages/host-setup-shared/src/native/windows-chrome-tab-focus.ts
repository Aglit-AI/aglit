/** Browser chrome only. No page text, input synthesis, navigation, extension
 * installation, arbitrary executable or browser permission changes. */
export const windowsChromeTabFocusProgram=String.raw`
$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'
$focusRequest=[Console]::In.ReadToEnd()|ConvertFrom-Json
if($focusRequest.operation -cnotin @('locate','select') -or (@($focusRequest.PSObject.Properties.Name|Sort-Object)-join ',') -cne $(if($focusRequest.operation -ceq 'locate'){'operation,plan'}else{'nativeWindow,operation,plan'})){throw 'Closed native Chrome focus request required'}
if($focusRequest.operation -ceq 'select'){
 $w=$focusRequest.nativeWindow
 if((@($w.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'id,pid' -or ($w.id -isnot [int] -and $w.id -isnot [long]) -or $w.id -lt 1 -or $w.id -gt 9007199254740991 -or ($w.pid -isnot [int] -and $w.pid -isnot [long]) -or $w.pid -lt 1 -or $w.pid -gt 4294967295){throw 'Original native Chrome window observation required'}
}
$r=$focusRequest.plan
if((@($r.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'bounds,count,position' -or $r.count -isnot [int] -or $r.count -lt 1 -or $r.count -gt 4096 -or $r.position -isnot [int] -or $r.position -lt 1 -or $r.position -gt $r.count){throw 'Closed native Chrome focus observations required'}
if((@($r.bounds.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'height,left,top,width'){throw 'Original Chrome window bounds required'}
foreach($key in @('left','top','width','height')){if($r.bounds.$key -isnot [int] -or [Math]::Abs($r.bounds.$key) -gt 65536){throw 'Bounded original Chrome geometry required'}}
if($r.bounds.width -lt 64 -or $r.bounds.height -lt 64 -or [Diagnostics.Process]::GetCurrentProcess().SessionId -le 0){throw 'Original interactive desktop required'}
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$chrome=Join-Path $env:ProgramFiles 'Google\Chrome\Application\chrome.exe'
$signature=Get-AuthenticodeSignature -LiteralPath $chrome
if($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notmatch '(^|,\s*)O=Google LLC(,|$)'){throw 'Original Google Chrome publisher required'}
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes,WindowsBase
Add-Type -ReferencedAssemblies @('System.dll','System.Core.dll',[System.Windows.Automation.AutomationElement].Assembly.Location,[System.Windows.Automation.ControlType].Assembly.Location,[System.Windows.Rect].Assembly.Location) -TypeDefinition @"
using System;using System.Collections.Generic;using System.Runtime.InteropServices;using System.Threading;using System.Windows.Automation;
public sealed class ChromeFocusWindow{public long id;public uint pid;public int left,top,width,height;}
public sealed class ChromeFocusReceipt{public string kind="aglit-native-chrome-tab-focus-v1";public long windowId;public uint pid;public int position,count;public bool selected;}
public static class AglitChromeTabFocus{
 delegate bool Visitor(IntPtr window,IntPtr state);
 [StructLayout(LayoutKind.Sequential)]struct Rect{public int left,top,right,bottom;}
 [DllImport("user32.dll")]static extern bool EnumWindows(Visitor visitor,IntPtr state);
 [DllImport("user32.dll")]static extern bool IsWindowVisible(IntPtr window);
 [DllImport("user32.dll")]static extern uint GetWindowThreadProcessId(IntPtr window,out uint pid);
 [DllImport("user32.dll")]static extern bool GetWindowRect(IntPtr window,out Rect rect);
 [DllImport("user32.dll")]static extern IntPtr GetForegroundWindow();
 [DllImport("user32.dll",CharSet=CharSet.Unicode)]static extern int GetClassName(IntPtr window,System.Text.StringBuilder name,int capacity);
 public static List<ChromeFocusWindow> Windows(){
  var result=new List<ChromeFocusWindow>();
  EnumWindows((window,state)=>{if(!IsWindowVisible(window))return true;var name=new System.Text.StringBuilder(256);GetClassName(window,name,name.Capacity);if(name.ToString()!="Chrome_WidgetWin_1")return true;
   if(result.Count>=128)throw new InvalidOperationException("Native window inventory exceeded");
   uint pid;GetWindowThreadProcessId(window,out pid);Rect rect;if(GetWindowRect(window,out rect))result.Add(new ChromeFocusWindow{id=window.ToInt64(),pid=pid,left=rect.left,top=rect.top,width=rect.right-rect.left,height=rect.bottom-rect.top});return true;},IntPtr.Zero);
  return result;
 }
 static int Property(AutomationElement element,int id){var property=AutomationProperty.LookupById(id);if(property==null)return 0;var value=element.GetCurrentPropertyValue(property,true);return value is int?(int)value:0;}
 static void Find(AutomationElement element,int position,int count,List<AutomationElement> matches,int depth,ref int budget){
  if(element==null||depth>12||--budget<0)return;
  var current=element.Current;
  if(current.ControlType==ControlType.Document||current.ClassName=="Chrome_RenderWidgetHostHWND")return;
  if(current.ControlType==ControlType.TabItem){
   if(current.ClassName=="Tab"&&Property(element,30152)==position&&Property(element,30153)==count&&!current.IsOffscreen)matches.Add(element);
   return;
  }
  var walker=TreeWalker.ControlViewWalker;
  for(var child=walker.GetFirstChild(element);child!=null&&budget>0;child=walker.GetNextSibling(child))Find(child,position,count,matches,depth+1,ref budget);
 }
 static bool Same(ChromeFocusWindow window,int left,int top,int width,int height,bool focused){
  uint pid;var handle=new IntPtr(window.id);Rect rect;
  return GetWindowThreadProcessId(handle,out pid)!=0&&pid==window.pid&&(!focused||GetForegroundWindow()==handle)&&IsWindowVisible(handle)&&GetWindowRect(handle,out rect)&&
   Math.Abs(rect.left-left)<=8&&Math.Abs(rect.top-top)<=8&&Math.Abs(rect.right-rect.left-width)<=8&&Math.Abs(rect.bottom-rect.top-height)<=8;
 }
 static ChromeFocusWindow Original(uint[] allowed,int left,int top,int width,int height,int position,int count,out SelectionItemPattern selection,out AutomationElement tab){
  var pids=new HashSet<uint>(allowed);var windows=Windows().FindAll(w=>pids.Contains(w.pid)&&Math.Abs(w.left-left)<=8&&Math.Abs(w.top-top)<=8&&Math.Abs(w.width-width)<=8&&Math.Abs(w.height-height)<=8);
  if(windows.Count!=1||!Same(windows[0],left,top,width,height,false))throw new InvalidOperationException("Original Chrome window is missing or ambiguous");
  var original=windows[0];var matches=new List<AutomationElement>();int budget=2048;
  Find(AutomationElement.FromHandle(new IntPtr(original.id)),position,count,matches,0,ref budget);
  if(matches.Count!=1||!Same(original,left,top,width,height,false)||Property(matches[0],30152)!=position||Property(matches[0],30153)!=count)throw new InvalidOperationException("Original native tab is missing or ambiguous");
  object pattern;if(!matches[0].TryGetCurrentPattern(SelectionItemPattern.Pattern,out pattern))throw new InvalidOperationException("Native tab selection is unavailable");
  tab=matches[0];selection=(SelectionItemPattern)pattern;return original;
 }
 public static ChromeFocusReceipt Locate(uint[] allowed,int left,int top,int width,int height,int position,int count){
  SelectionItemPattern selection;AutomationElement tab;var original=Original(allowed,left,top,width,height,position,count,out selection,out tab);
  return new ChromeFocusReceipt{kind="aglit-native-chrome-tab-window-v1",windowId=original.id,pid=original.pid,position=position,count=count,selected=selection.Current.IsSelected};
 }
 public static ChromeFocusReceipt Select(uint[] allowed,int left,int top,int width,int height,int position,int count,long expectedId,uint expectedPid){
  SelectionItemPattern selection;AutomationElement tab;var original=Original(allowed,left,top,width,height,position,count,out selection,out tab);
  // Activation belongs to the approved native computer harness. Verify its
  // exact original window before selecting any browser chrome element.
  if(original.id!=expectedId||original.pid!=expectedPid)throw new InvalidOperationException("Original Chrome window changed");
  for(int i=0;i<20&&!Same(original,left,top,width,height,true);i++)Thread.Sleep(50);
  if(!Same(original,left,top,width,height,true))throw new InvalidOperationException("Original Chrome window focus failed");
  if(!selection.Current.IsSelected)selection.Select();
  for(int i=0;i<20&&!selection.Current.IsSelected;i++)Thread.Sleep(50);
  if(!selection.Current.IsSelected||!Same(original,left,top,width,height,true)||Property(tab,30152)!=position||Property(tab,30153)!=count)throw new InvalidOperationException("Native tab selection changed");
  return new ChromeFocusReceipt{windowId=original.id,pid=original.pid,position=position,count=count,selected=true};
 }
}
"@
$windowPids=@([AglitChromeTabFocus]::Windows()|ForEach-Object{$_.pid}|Select-Object -Unique)
$allowed=@(Get-CimInstance Win32_Process -Filter "Name='chrome.exe'"|Where-Object{[uint32]$_.ProcessId -in $windowPids -and $_.ExecutablePath -ieq $chrome -and $_.SessionId -eq [Diagnostics.Process]::GetCurrentProcess().SessionId}|ForEach-Object{if((Invoke-CimMethod -InputObject $_ -MethodName GetOwnerSid).Sid -ceq $sid){[uint32]$_.ProcessId}})
$result=if($focusRequest.operation -ceq 'locate'){
 [AglitChromeTabFocus]::Locate([uint32[]]$allowed,$r.bounds.left,$r.bounds.top,$r.bounds.width,$r.bounds.height,$r.position,$r.count)
}else{
 [AglitChromeTabFocus]::Select([uint32[]]$allowed,$r.bounds.left,$r.bounds.top,$r.bounds.width,$r.bounds.height,$r.position,$r.count,[long]$focusRequest.nativeWindow.id,[uint32]$focusRequest.nativeWindow.pid)
}
$result|ConvertTo-Json -Compress
`;
