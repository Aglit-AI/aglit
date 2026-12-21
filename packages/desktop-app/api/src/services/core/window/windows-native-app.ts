import {spawn,type ChildProcessWithoutNullStreams} from 'node:child_process';

export type NativeWindowsApp={windowId:number;pid:number;appId:string;executablePath:string;processName:string};
const cache=new Map<string,{icon:string|null;expiresAt:number}>();
// Read-only native identity and icon extraction. Never activate, launch, or infer
// an application from a title. Focus callers separately recheck the exact HWND/PID.
const program=String.raw`
$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Drawing
Add-Type -ReferencedAssemblies @('System.dll','System.Core.dll',[System.Drawing.Bitmap].Assembly.Location) -TypeDefinition @'
using System;using System.IO;using System.Text;using System.Drawing;using System.Runtime.InteropServices;
public sealed class AglitNativeWindow {
 public long windowId;public uint pid;public string appId,executablePath,processName;
 delegate bool Visitor(IntPtr window,IntPtr state);
 [DllImport("user32.dll")]static extern bool EnumWindows(Visitor visit,IntPtr state);
 [DllImport("user32.dll")]static extern bool IsWindow(IntPtr window);
 [DllImport("user32.dll")]static extern bool IsWindowVisible(IntPtr window);
 [DllImport("user32.dll")]static extern IntPtr GetForegroundWindow();
 [DllImport("user32.dll")]static extern uint GetWindowThreadProcessId(IntPtr window,out uint pid);
 [DllImport("kernel32.dll")]static extern IntPtr OpenProcess(uint access,bool inherit,uint pid);
 [DllImport("kernel32.dll")]static extern bool CloseHandle(IntPtr handle);
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode)]static extern bool QueryFullProcessImageName(IntPtr process,uint flags,StringBuilder path,ref uint size);
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode)]static extern int GetApplicationUserModelId(IntPtr process,ref uint size,StringBuilder id);
 [DllImport("user32.dll")]static extern IntPtr SendMessageTimeout(IntPtr window,uint msg,IntPtr wp,IntPtr lp,uint flags,uint timeout,out IntPtr result);
 [DllImport("user32.dll",EntryPoint="GetClassLongPtrW")]static extern IntPtr GetClassLongPtr(IntPtr window,int index);
 [DllImport("user32.dll")]static extern bool DestroyIcon(IntPtr icon);
 [StructLayout(LayoutKind.Sequential)]struct Key{public Guid format;public uint id;}
 [StructLayout(LayoutKind.Explicit,Size=24)]struct Value{[FieldOffset(0)]public ushort type;[FieldOffset(8)]public IntPtr pointer;}
 [ComImport,Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]interface Store{
  [PreserveSig]int GetCount(out uint count);[PreserveSig]int GetAt(uint index,out Key key);[PreserveSig]int GetValue(ref Key key,out Value value);
 }
 [DllImport("shell32.dll")]static extern int SHGetPropertyStoreForWindow(IntPtr window,ref Guid iid,out Store store);
 [DllImport("ole32.dll")]static extern int PropVariantClear(ref Value value);
 [DllImport("ole32.dll")]static extern int CoInitializeEx(IntPtr reserved,uint flags);
 [DllImport("ole32.dll")]static extern void CoUninitialize();
 [DllImport("shell32.dll",CharSet=CharSet.Unicode)]static extern int SHParseDisplayName(string name,IntPtr bind,out IntPtr pidl,uint attributes,out uint actual);
 [StructLayout(LayoutKind.Sequential,CharSet=CharSet.Unicode)]struct FileInfo{public IntPtr icon;public int index;public uint attributes;[MarshalAs(UnmanagedType.ByValTStr,SizeConst=260)]public string display;[MarshalAs(UnmanagedType.ByValTStr,SizeConst=80)]public string type;}
 [DllImport("shell32.dll",CharSet=CharSet.Unicode)]static extern IntPtr SHGetFileInfo(IntPtr pidl,uint attributes,out FileInfo info,uint size,uint flags);
 static string WindowApp(IntPtr window){Store store=null;try{var iid=typeof(Store).GUID;if(SHGetPropertyStoreForWindow(window,ref iid,out store)!=0)return null;var key=new Key{format=new Guid("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3"),id=5};Value value;if(store.GetValue(ref key,out value)!=0)return null;try{return value.type==31?Marshal.PtrToStringUni(value.pointer):null;}finally{PropVariantClear(ref value);}}catch{return null;}finally{if(store!=null)Marshal.ReleaseComObject(store);}}
 public static AglitNativeWindow Read(long hwnd,string expected){
  var window=new IntPtr(hwnd);uint pid;if(!IsWindow(window)||GetWindowThreadProcessId(window,out pid)==0)return null;
  var process=OpenProcess(0x1000,false,pid);if(process==IntPtr.Zero)return null;
  try{uint size=4096;var path=new StringBuilder((int)size);if(!QueryFullProcessImageName(process,0,path,ref size))return null;string file=path.ToString();if(file.Length<3||file[1]!=':'||file[2]!='\\')return null;
   string app=WindowApp(window);if(String.IsNullOrEmpty(app)){uint count=0;if(GetApplicationUserModelId(process,ref count,null)==122&&count>0&&count<=1024){var value=new StringBuilder((int)count);if(GetApplicationUserModelId(process,ref count,value)==0)app=value.ToString();}}
   string name=Path.GetFileName(file);bool match=String.Equals(expected,app,StringComparison.OrdinalIgnoreCase)||String.Equals(expected,file,StringComparison.OrdinalIgnoreCase)||String.Equals(expected,name,StringComparison.OrdinalIgnoreCase)||String.Equals(expected,Path.GetFileNameWithoutExtension(file),StringComparison.OrdinalIgnoreCase);
   uint after;if(!match||!IsWindow(window)||GetWindowThreadProcessId(window,out after)==0||after!=pid)return null;
   return new AglitNativeWindow{windowId=hwnd,pid=pid,appId=String.IsNullOrEmpty(app)?file:app,executablePath=file,processName=name};
  }finally{CloseHandle(process);}
 }
 public static AglitNativeWindow Foreground(long hwnd,string expected){
  var window=new IntPtr(hwnd);
  for(int attempt=0;attempt<20&&(GetForegroundWindow()!=window||!IsWindowVisible(window));attempt++)System.Threading.Thread.Sleep(50);
  if(GetForegroundWindow()!=window||!IsWindowVisible(window))return null;
  var app=Read(hwnd,expected);return app!=null&&GetForegroundWindow()==window&&IsWindowVisible(window)?app:null;
 }
 static string Png(Icon icon){using(var small=new Icon(icon,new Size(32,32)))using(var bitmap=small.ToBitmap())using(var stream=new MemoryStream()){bitmap.Save(stream,System.Drawing.Imaging.ImageFormat.Png);return stream.Length<=65536?"data:image/png;base64,"+Convert.ToBase64String(stream.ToArray()):null;}}
 static string ShellIcon(string appId){
  if(String.IsNullOrEmpty(appId)||!System.Text.RegularExpressions.Regex.IsMatch(appId,@"^[A-Za-z0-9][A-Za-z0-9._-]{0,255}![A-Za-z0-9][A-Za-z0-9._-]{0,255}$"))return null;
  // SHGetFileInfo requires COM initialization, including in a fresh helper.
  int com=CoInitializeEx(IntPtr.Zero,2);if(com<0&&com!=unchecked((int)0x80010106))return null;
  try{IntPtr pidl;uint flags;if(SHParseDisplayName("shell:AppsFolder\\"+appId,IntPtr.Zero,out pidl,0,out flags)!=0)return null;
   try{FileInfo info;if(SHGetFileInfo(pidl,0,out info,(uint)Marshal.SizeOf(typeof(FileInfo)),0x108)==IntPtr.Zero||info.icon==IntPtr.Zero)return null;try{using(var icon=Icon.FromHandle(info.icon))return Png(icon);}finally{DestroyIcon(info.icon);}}finally{Marshal.FreeCoTaskMem(pidl);}
  }finally{if(com>=0)CoUninitialize();}
 }
 static string IconFor(AglitNativeWindow app){
  try{var shell=ShellIcon(app.appId);if(shell!=null)return shell;}catch{}
  try{IntPtr handle;if(SendMessageTimeout(new IntPtr(app.windowId),0x7F,new IntPtr(2),IntPtr.Zero,2,500,out handle)==IntPtr.Zero)handle=IntPtr.Zero;if(handle==IntPtr.Zero)handle=GetClassLongPtr(new IntPtr(app.windowId),-34);if(handle!=IntPtr.Zero){using(var icon=Icon.FromHandle(handle))return Png(icon);}}catch{}
  try{using(var icon=Icon.ExtractAssociatedIcon(app.executablePath))return icon==null?null:Png(icon);}catch{return null;}
 }
 public static string AppIcon(string expected){try{var shell=ShellIcon(expected);if(shell!=null)return shell;}catch{}string result=null;int count=0;EnumWindows((window,state)=>{if(++count>512)return false;try{var app=Read(window.ToInt64(),expected);if(app!=null)result=IconFor(app);}catch{}return result==null;},IntPtr.Zero);return result;}

}
'@
# One request per line, one reply line per request, until the app closes the pipe.
while($true){
 $line=[Console]::In.ReadLine()
 if($null -eq $line){break}
 $reply='{"failed":true}'
 try{
  $r=$line|ConvertFrom-Json
  if((@($r.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'appId,operation,windowId' -or $r.operation -cnotin @('window','foreground','icon') -or $r.appId -isnot [string] -or !$r.appId -or $r.appId.Length -gt 1024 -or $r.appId -match '[\x00-\x1f\x7f]'){throw 'Closed native app lookup required'}
  if($r.operation -cin @('window','foreground')){
   if($r.windowId -le 0 -or $r.windowId -gt 9007199254740991){throw 'Exact native window required'}
   $window=if($r.operation -ceq 'foreground'){[AglitNativeWindow]::Foreground([long]$r.windowId,$r.appId)}else{[AglitNativeWindow]::Read([long]$r.windowId,$r.appId)}
   $reply=@{window=$window}|ConvertTo-Json -Compress -Depth 4
  }else{$reply=@{icon=[AglitNativeWindow]::AppIcon($r.appId)}|ConvertTo-Json -Compress}
 }catch{$reply='{"failed":true}'}
 [Console]::Out.WriteLine($reply);[Console]::Out.Flush()
}
`;
// One long-lived PowerShell answers every lookup. Starting PowerShell and compiling
// the C# type takes 1.5 to 3 seconds, and a launch per call made every desktop step
// pay that twice. The helper compiles once, exits when the app closes its pipe, and
// is stopped after five idle minutes or on any reply it cannot account for.
type Waiter={resolve:(value:any)=>void;reject:(error:Error)=>void;timer:NodeJS.Timeout};
type Helper={child:ChildProcessWithoutNullStreams;waiters:Waiter[];buffer:string;idle?:NodeJS.Timeout};
const LOOKUP_TIMEOUT_MS=20000,HELPER_IDLE_MS=300000,MAX_REPLY_CHARS=262144;
let helper:Helper|undefined;
function stopHelper(target:Helper,reason:string):void{
  if(helper===target)helper=undefined;
  if(target.idle)clearTimeout(target.idle);
  for(const waiter of target.waiters.splice(0)){clearTimeout(waiter.timer);waiter.reject(Error(reason));}
  try{target.child.stdin.end();}catch{}
  try{target.child.kill();}catch{}
}
function startHelper():Helper{
  const env={...process.env};for(const key of Object.keys(env))if(key.toLowerCase()==='psmodulepath')delete env[key];
  const child=spawn('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
    ['-NoLogo','-NoProfile','-NonInteractive','-STA','-EncodedCommand',Buffer.from(program,'utf16le').toString('base64')],
    {env,windowsHide:true,stdio:['pipe','pipe','pipe']});
  const started:Helper={child,waiters:[],buffer:''};
  child.stdout.setEncoding('utf8');child.stderr.resume();
  child.stdout.on('data',(chunk:string)=>{
    started.buffer+=chunk;
    if(started.buffer.length>MAX_REPLY_CHARS)return stopHelper(started,'Native app lookup returned too much data');
    for(let end=started.buffer.indexOf('\n');end>=0;end=started.buffer.indexOf('\n')){
      const line=started.buffer.slice(0,end).trim();started.buffer=started.buffer.slice(end+1);
      if(!line)continue;
      const waiter=started.waiters.shift();
      if(!waiter)return stopHelper(started,'Unexpected native app lookup reply');
      clearTimeout(waiter.timer);
      let value:any;
      try{value=JSON.parse(line);}
      catch{waiter.reject(Error('Invalid native app lookup reply'));return stopHelper(started,'Invalid native app lookup reply');}
      if(value?.failed===true)waiter.reject(Error('Native app lookup failed'));else waiter.resolve(value);
    }
  });
  child.stdin.on('error',()=>{});
  child.on('error',()=>stopHelper(started,'Native app lookup helper unavailable'));
  child.on('exit',()=>stopHelper(started,'Native app lookup helper exited'));
  return started;
}
async function lookup(operation:'window'|'foreground'|'icon',appId:string,windowId:number|null){
  if(process.platform!=='win32'||!appId||appId.length>1024||/[\x00-\x1f\x7f]/.test(appId))return null;
  const current=helper??=startHelper();
  if(current.idle){clearTimeout(current.idle);current.idle=undefined;}
  // ASCII only on the pipe: Windows PowerShell reads standard input in the OEM code page.
  const request=JSON.stringify({operation,appId,windowId}).replace(/[\u0080-\uffff]/g,
    character=>'\\u'+character.charCodeAt(0).toString(16).padStart(4,'0'));
  try{
    return await new Promise<any>((resolve,reject)=>{
      current.waiters.push({resolve,reject,timer:setTimeout(()=>stopHelper(current,'Native app lookup timed out'),LOOKUP_TIMEOUT_MS)});
      current.child.stdin.write(request+'\n');
    });
  }finally{
    if(helper===current&&!current.waiters.length){
      current.idle=setTimeout(()=>stopHelper(current,'Native app lookup helper idle'),HELPER_IDLE_MS);current.idle.unref();
    }
  }
}
export async function resolveNativeWindowsApp(windowId:number,appId:string,foreground=false):Promise<NativeWindowsApp|null>{
  if(!Number.isSafeInteger(windowId)||windowId<=0)return null;
  const value=(await lookup(foreground?'foreground':'window',appId,windowId))?.window;
  return value&&value.windowId===windowId&&Number.isSafeInteger(value.pid)&&value.pid>0&&typeof value.executablePath==='string'&&typeof value.processName==='string'?value:null;
}
export async function readNativeWindowsAppIcon(appId:string):Promise<string|null>{
  const key=appId.toLowerCase(),prior=cache.get(key);if(prior&&prior.expiresAt>Date.now())return prior.icon;
  const value=(await lookup('icon',appId,null))?.icon;
  const icon=typeof value==='string'&&value.length<=128*1024&&/^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(value)?value:null;
  if(cache.size>=128)cache.delete(cache.keys().next().value!);cache.set(key,{icon,expiresAt:Date.now()+(icon?300000:10000)});return icon;
}
export const cachedNativeWindowsAppIcon=(appId:string)=>cache.get(appId.toLowerCase())?.icon;
export const clearNativeWindowsAppIcons=()=>cache.clear();
