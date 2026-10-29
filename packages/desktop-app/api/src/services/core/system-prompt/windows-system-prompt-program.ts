/** Trusted Windows consent UI. The ordinary caller remains on Default; only
 * the administrator-admitted SYSTEM worker can inspect its Winlogon desktop.
 * No policy changes, credentials or caller-selected windows are accepted. */
export const windowsSystemPromptProgram = String.raw`
$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'
try {
 $request=[Console]::In.ReadToEnd()|ConvertFrom-Json
 $keys=@($request.PSObject.Properties.Name|Sort-Object)-join ','
 if($request.operation -cnotin @('inspect','respond') -or $keys -cne $(if($request.operation -ceq 'inspect'){'operation'}else{'expected,operation,response'})){throw 'Closed request required'}
 if($request.operation -ceq 'respond' -and ($request.expected -isnot [string] -or $request.expected.Length -gt 16000 -or $request.response -cnotin @('allow_once','deny'))){throw 'Closed response required'}
 Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes,WindowsBase
 Add-Type -ReferencedAssemblies @('System.dll','System.Core.dll',[System.Windows.Automation.AutomationElement].Assembly.Location,[System.Windows.Automation.ControlType].Assembly.Location) -TypeDefinition @"
using System;using System.Collections.Generic;using System.Diagnostics;using System.Runtime.InteropServices;using System.Text;using System.Threading;using System.Windows.Automation;
public sealed class AglitPromptObservation {
 public string status,reason,identity,kind,summary,stage;
 public static AglitPromptObservation Unavailable(string reason){return new AglitPromptObservation{status="unavailable",reason=reason};}
}
public static class AglitSystemPrompt {
 static string Stage="desktop_access";
 delegate bool Visitor(IntPtr window,IntPtr state);
 [DllImport("user32.dll")]static extern IntPtr OpenInputDesktop(uint flags,bool inherit,uint access);
 [DllImport("user32.dll")]static extern bool CloseDesktop(IntPtr desktop);
 [DllImport("user32.dll")]static extern IntPtr GetThreadDesktop(uint thread);
 [DllImport("kernel32.dll")]static extern uint GetCurrentThreadId();
 [DllImport("user32.dll",CharSet=CharSet.Unicode)]static extern bool GetUserObjectInformation(IntPtr handle,int index,StringBuilder value,uint length,out uint needed);
 [DllImport("user32.dll")]static extern bool EnumWindows(Visitor visitor,IntPtr state);
 [DllImport("user32.dll")]static extern bool IsWindowVisible(IntPtr window);
 [DllImport("user32.dll")]static extern bool IsWindow(IntPtr window);
 [DllImport("user32.dll")]static extern uint GetWindowThreadProcessId(IntPtr window,out uint pid);
 [DllImport("user32.dll")]static extern IntPtr GetAncestor(IntPtr window,uint flags);
 [DllImport("kernel32.dll")]static extern IntPtr OpenProcess(uint access,bool inherit,uint pid);
 [DllImport("kernel32.dll")]static extern bool CloseHandle(IntPtr handle);
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode)]static extern bool QueryFullProcessImageName(IntPtr handle,uint flags,StringBuilder path,ref int length);
 [DllImport("kernel32.dll")]static extern bool GetProcessTimes(IntPtr handle,out long creation,out long exit,out long kernel,out long user);
 static string Birth(uint pid,string expectedPath){
  var handle=OpenProcess(0x1000,false,pid);if(handle==IntPtr.Zero)throw new InvalidOperationException();
  try{var name=new StringBuilder(32768);int length=name.Capacity;long creation,exit,kernel,user;
   if(!QueryFullProcessImageName(handle,0,name,ref length)||!String.Equals(name.ToString(),expectedPath,StringComparison.OrdinalIgnoreCase)||
      !GetProcessTimes(handle,out creation,out exit,out kernel,out user))throw new InvalidOperationException();
   if(Process.GetProcessById((int)pid).SessionId!=Process.GetCurrentProcess().SessionId)throw new InvalidOperationException();
   return creation.ToString(System.Globalization.CultureInfo.InvariantCulture);
  }finally{CloseHandle(handle);}
 }
 public static bool Interactive(){
  if(Process.GetCurrentProcess().SessionId<=0)return false;
  var desktop=OpenInputDesktop(0,false,1);if(desktop==IntPtr.Zero)return false;
  try{uint needed;var name=new StringBuilder(256);var own=new StringBuilder(256);
   return GetUserObjectInformation(desktop,2,name,512,out needed)&&GetUserObjectInformation(GetThreadDesktop(GetCurrentThreadId()),2,own,512,out needed)&&
    name.ToString()==own.ToString()&&(name.ToString()=="Default"||(name.ToString()=="Winlogon"&&System.Security.Principal.WindowsIdentity.GetCurrent().IsSystem));}
  finally{CloseDesktop(desktop);}
 }
 sealed class Dialog {
  public IntPtr window;public uint pid;public string birth,identity,summary;
  public AutomationElement yes,no;
 }
 static void Visit(AutomationElement element,List<string> parts,List<string> messages,List<AutomationElement> yes,List<AutomationElement> no,List<AutomationElement> buttons,int depth,ref int budget){
  if(element==null||depth>12||--budget<0)throw new InvalidOperationException();
  var current=element.Current;
  if(current.IsPassword||current.ControlType==ControlType.Edit)throw new ArgumentException("credential_required");
  string label=current.Name??"";if(label.Length>2000)throw new InvalidOperationException();
  parts.Add(current.ControlType.Id+":"+current.AutomationId.Length+":"+current.AutomationId+":"+label.Length+":"+label+":"+current.IsEnabled);
  if(current.ControlType==ControlType.Text&&label.Length>0)messages.Add(label);
  if(current.ControlType==ControlType.Button){
   buttons.Add(element);
   var title=label.Replace("&","");
   if(title=="Yes")yes.Add(element);else if(title=="No")no.Add(element);
  }
  var walker=TreeWalker.ControlViewWalker;
  for(var child=walker.GetFirstChild(element);child!=null;child=walker.GetNextSibling(child))Visit(child,parts,messages,yes,no,buttons,depth+1,ref budget);
 }
 static Dialog Locate(string executable){
  Stage="window_inventory";
  var windows=new List<IntPtr>();
  EnumWindows((window,state)=>{
   if(!IsWindowVisible(window))return true;uint pid;GetWindowThreadProcessId(window,out pid);
   try{if(Process.GetProcessById((int)pid).ProcessName=="consent")windows.Add(window);}catch{}
   return windows.Count<9;
  },IntPtr.Zero);
  if(windows.Count==0)return null;
  if(windows.Count>8)throw new ArgumentException("ambiguous_prompt");
  var dialogs=new List<Dialog>();
  foreach(var handle in windows){
   Stage="process_identity";
   uint process;GetWindowThreadProcessId(handle,out process);string birth=Birth(process,executable);
   var parts=new List<string>();var messages=new List<string>();var yes=new List<AutomationElement>();var no=new List<AutomationElement>();var buttons=new List<AutomationElement>();int budget=256;
   Stage="accessibility_tree";Visit(AutomationElement.FromHandle(handle),parts,messages,yes,no,buttons,0,ref budget);
   // consent.exe also owns noninteractive backdrop/host windows. Count actual
   // dialogs, while rejecting any competing interactive unsupported layout.
   if(buttons.Count==0&&yes.Count==0&&no.Count==0)continue;
   Stage="dialog_layout";if(yes.Count!=1||no.Count!=1||!yes[0].Current.IsEnabled||!no[0].Current.IsEnabled)throw new ArgumentException("unsupported_prompt");
   var yesHandle=new IntPtr(yes[0].Current.NativeWindowHandle);var noHandle=new IntPtr(no[0].Current.NativeWindowHandle);
   if(yesHandle!=IntPtr.Zero&&noHandle!=IntPtr.Zero){
    var yesRoot=GetAncestor(yesHandle,2);var noRoot=GetAncestor(noHandle,2);
    if(yesRoot!=noRoot)throw new ArgumentException("ambiguous_prompt");
    if(yesRoot!=handle){if(windows.Contains(yesRoot))continue;throw new ArgumentException("unsupported_prompt");}
   }
   Stage="control_pattern";object yesPattern,noPattern;
   if(!yes[0].TryGetCurrentPattern(InvokePattern.Pattern,out yesPattern)||!no[0].TryGetCurrentPattern(InvokePattern.Pattern,out noPattern))throw new ArgumentException("unsupported_prompt");
   string summary=String.Join("\n",messages.ToArray());if(summary.Length==0||summary.Length>2000)throw new ArgumentException("unsupported_prompt");
   string identity=handle.ToInt64()+":"+process+":"+birth+":"+String.Join("\n",parts.ToArray());if(identity.Length>16000)throw new InvalidOperationException();
   if(!Interactive()||birth!=Birth(process,executable)||!IsWindowVisible(handle))throw new ArgumentException("prompt_changed");
   dialogs.Add(new Dialog{window=handle,pid=process,birth=birth,identity=identity,summary=summary,yes=yes[0],no=no[0]});
  }
  if(dialogs.Count!=1)throw new ArgumentException(dialogs.Count==0?"unsupported_prompt":"ambiguous_prompt");
  return dialogs[0];
 }
 public static Func<bool> MayRespond;
 public static AglitPromptObservation Execute(string operation,string expected,string response,string executable){
  try{
   Stage="desktop_access";
   if(!Interactive())return AglitPromptObservation.Unavailable("secure_desktop_unavailable");
   var dialog=Locate(executable);
   if(operation=="inspect")return dialog==null?new AglitPromptObservation{status="none"}:
    new AglitPromptObservation{status="prompt",identity=dialog.identity,kind="elevation",summary=dialog.summary};
   if(dialog==null||dialog.identity!=expected)return AglitPromptObservation.Unavailable("prompt_changed");
   dialog=Locate(executable);
   if(dialog==null||dialog.identity!=expected||!Interactive())return AglitPromptObservation.Unavailable("prompt_changed");
   var button=response=="allow_once"?dialog.yes:dialog.no;
   object pattern;if(!button.TryGetCurrentPattern(InvokePattern.Pattern,out pattern))return AglitPromptObservation.Unavailable("unsupported_prompt");
   Stage="invoke";if(MayRespond!=null&&!MayRespond())return AglitPromptObservation.Unavailable("prompt_changed");((InvokePattern)pattern).Invoke();
   Stage="dismissal";
   var deadline=Stopwatch.StartNew();
   while(deadline.ElapsedMilliseconds<2000){
    uint pid;GetWindowThreadProcessId(dialog.window,out pid);
    if(!IsWindow(dialog.window)||!IsWindowVisible(dialog.window)||pid!=dialog.pid)return new AglitPromptObservation{status="responded"};
    Thread.Sleep(50);
   }
   return AglitPromptObservation.Unavailable("prompt_dismissal_unverified");
  }catch(ArgumentException error){var failed=AglitPromptObservation.Unavailable(error.Message);failed.stage=Stage;return failed;}
   catch{var failed=AglitPromptObservation.Unavailable("native_helper_unavailable");failed.stage=Stage;return failed;}
 }
}
"@
 if(-not [AglitSystemPrompt]::Interactive()){
  @{status='unavailable';reason='secure_desktop_unavailable'}|ConvertTo-Json -Compress;exit
 }
 $executable=Join-Path ([Environment]::SystemDirectory) 'consent.exe'
 $signature=Get-AuthenticodeSignature -LiteralPath $executable
 if($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notmatch '(^|,\s*)O=Microsoft Corporation(,|$)'){throw 'Original Windows publisher required'}
 $native=[AglitSystemPrompt]::Execute($request.operation,$request.expected,$request.response,$executable)
 $receipt=@{status=$native.status}
 if($native.status -ceq 'unavailable'){$receipt.reason=$native.reason;if($native.stage){$receipt.stage=$native.stage}}
 if($native.status -ceq 'prompt'){$receipt.identity=$native.identity;$receipt.kind=$native.kind;$receipt.summary=$native.summary}
 $receipt|ConvertTo-Json -Compress
} catch {
 @{status='unavailable';reason='native_helper_unavailable'}|ConvertTo-Json -Compress
}
`;
