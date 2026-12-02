// Normal-user retention for explicitly declared generated build outputs on Windows.
// Compile with the installed .NET Framework C# compiler; no external packages.
using System;
using System.IO;
using System.Linq;
using System.Text;
using System.Collections.Generic;
using System.Diagnostics;
using System.Management;
using System.Runtime.InteropServices;
using System.Security.Principal;
using System.Threading;
using System.Web.Script.Serialization;

public static class AglitStorageBudget {
 const long GiB=1073741824L;
 static string Home=Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
 static string State=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"Aglit Storage Budget");
 static string Sid=WindowsIdentity.GetCurrent().User.Value;
 static JavaScriptSerializer Json=new JavaScriptSerializer();
 static Stopwatch Clock=Stopwatch.StartNew();
 static List<string> References=new List<string>();
 static string[] SourcePins=new string[0];
 static HashSet<string> Protected=new HashSet<string>(new[]{".git",".ssh",".claude","node_modules","profile","profiles","user-data","keychains","signing",".env",".env.local","auth.json","credentials.json","native-pnpm-store","pnpm","store"},StringComparer.OrdinalIgnoreCase);
 static List<object> Results=new List<object>();
 static bool Busy=false;
 static string Binary=System.Reflection.Assembly.GetExecutingAssembly().Location;
 class Candidate { public string Path; public bool Keep; }
 class Scan { public long Bytes; public List<string> Files=new List<string>(); public DateTime Latest=DateTime.MinValue; public int Entries; }
 [DllImport("rstrtmgr.dll",CharSet=CharSet.Unicode)] static extern int RmStartSession(out uint handle,int flags,StringBuilder key);
 [DllImport("rstrtmgr.dll",CharSet=CharSet.Unicode)] static extern int RmRegisterResources(uint handle,uint files,string[] names,uint applications,IntPtr apps,uint services,IntPtr serviceNames);
 [DllImport("rstrtmgr.dll")] static extern int RmGetList(uint handle,out uint needed,ref uint count,IntPtr info,ref uint reasons);
 [DllImport("rstrtmgr.dll")] static extern int RmEndSession(uint handle);
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern uint GetCompressedFileSizeW(string path,out uint high);
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern Microsoft.Win32.SafeHandles.SafeFileHandle CreateFileW(string path,uint access,uint share,IntPtr security,uint disposition,uint flags,IntPtr template);
 static long Allocated(string path) {
  string full=System.IO.Path.GetFullPath(path), root=System.IO.Path.GetPathRoot(full);
  if(root.Length!=3 || root[1]!=':' || root[2]!='\\') throw new IOException("Allocation requires a local drive");
  uint high; uint low=GetCompressedFileSizeW(@"\\?\"+full,out high);
  if(low==uint.MaxValue && Marshal.GetLastWin32Error()!=0) throw new IOException("Allocation lookup failed");
  return ((long)high<<32)|low;
 }
 static bool Inside(string path,string parent) { return path.StartsWith(parent.TrimEnd('\\')+"\\",StringComparison.OrdinalIgnoreCase); }
 static void Validate(string path,bool ownership=true) {
  path=System.IO.Path.GetFullPath(path);
  if(!Inside(path,Home) || !string.Equals(System.IO.Path.GetPathRoot(path),System.IO.Path.GetPathRoot(Home),StringComparison.OrdinalIgnoreCase)) throw new IOException("Outside original profile");
  for(string ancestor=System.IO.Path.GetDirectoryName(path); ancestor!=null && (Inside(ancestor,Home) || string.Equals(ancestor,Home,StringComparison.OrdinalIgnoreCase)); ancestor=System.IO.Path.GetDirectoryName(ancestor)) if((File.GetAttributes(ancestor)&FileAttributes.ReparsePoint)!=0) throw new IOException("Linked ancestor");
  FileAttributes a=File.GetAttributes(path);
  if((a&FileAttributes.ReparsePoint)!=0) throw new IOException("Link or cloud placeholder");
  string owner=((a&FileAttributes.Directory)!=0 ? Directory.GetAccessControl(path).GetOwner(typeof(SecurityIdentifier)) : File.GetAccessControl(path).GetOwner(typeof(SecurityIdentifier))).Value;
  if(ownership && owner!=Sid) throw new IOException("Different owner");
 }
 static void Walk(string path,Scan scan) {
  if(++scan.Entries>20000 || Clock.Elapsed.TotalSeconds>90) throw new IOException("Bounded scan limit");
  Validate(path);
  string name=System.IO.Path.GetFileName(path);
  if(Protected.Contains(name) || name.EndsWith(".vhdx",StringComparison.OrdinalIgnoreCase) || name.EndsWith(".vmdk",StringComparison.OrdinalIgnoreCase) || name.EndsWith(".pfx",StringComparison.OrdinalIgnoreCase) || name.EndsWith(".pem",StringComparison.OrdinalIgnoreCase) || name.EndsWith(".key",StringComparison.OrdinalIgnoreCase)) throw new IOException("Protected content");
  DateTime changed=File.GetLastWriteTimeUtc(path); if(changed>scan.Latest) scan.Latest=changed;
  if((File.GetAttributes(path)&FileAttributes.Directory)!=0) foreach(string child in Directory.EnumerateFileSystemEntries(path)) Walk(child,scan);
  else { scan.Files.Add(path); scan.Bytes+=Allocated(path); }
 }
 static string BoundCheckout(string supplied) {
  string path=System.IO.Path.GetFullPath(supplied);
  string root=System.IO.Path.Combine(Home,".aglit-ai","pipelines");
  if(!string.Equals(path,supplied,StringComparison.Ordinal) || !Inside(path,root)) throw new IOException("Unbound Pipeline checkout");
  string relative=path.Substring(root.Length+1);
  if(!System.Text.RegularExpressions.Regex.IsMatch(relative, @"\A[^\\]+\\pipeline-[a-f0-9]{32}(?:\\source-[a-f0-9-]{36})?(?:\\branches\\[^\\]+(?:\\[^\\]+)*?)?\\builds\\win32-[a-z0-9_]+-node[1-9][0-9]*\\reusable-v1\\source\z")) throw new IOException("Unexpected Pipeline checkout layout");
  foreach(string part in relative.Split('\\')) if(part.EndsWith(".",StringComparison.Ordinal) || part.EndsWith(" ",StringComparison.Ordinal) || part.IndexOf(':')>=0) throw new IOException("Aliased Pipeline checkout path");
  Validate(path);
  if((File.GetAttributes(path)&FileAttributes.Directory)==0) throw new IOException("Original Pipeline checkout directory required");
  Validate(System.IO.Path.GetDirectoryName(path));
  return path;
 }
 static void HashCheckoutEntry(System.Security.Cryptography.HashAlgorithm hash, object value) {
  byte[] bytes=Encoding.UTF8.GetBytes(Json.Serialize(value)+"\n");
  hash.TransformBlock(bytes,0,bytes.Length,bytes,0);
 }
 static void CheckCheckoutDeleteAccess(string path) {
  const uint deleteAccess=0x00010000, shareAll=7, openExisting=3, openReparsePoint=0x00200000, backupSemantics=0x02000000;
  using(var handle=CreateFileW(@"\\?\"+path,deleteAccess,shareAll,IntPtr.Zero,openExisting,openReparsePoint|backupSemantics,IntPtr.Zero)) {
   if(handle.IsInvalid) throw new IOException("Checkout entry denies deletion or is in use",new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error()));
  }
 }
 static void WalkCheckout(string root,string path,Scan scan,System.Security.Cryptography.HashAlgorithm hash,int depth) {
  if(++scan.Entries>250000 || depth>128 || Clock.Elapsed.TotalSeconds>90) throw new IOException("Bounded checkout scan limit");
  Validate(path);
  string name=System.IO.Path.GetFileName(path);
  FileAttributes attributes=File.GetAttributes(path);
  bool directory=(attributes&FileAttributes.Directory)!=0;
  long length=directory?0:new FileInfo(path).Length;
  bool privateGitDirectory=directory && string.Equals(path,System.IO.Path.Combine(root,".git"),StringComparison.Ordinal);
  if((Protected.Contains(name) && !privateGitDirectory && !string.Equals(name,"node_modules",StringComparison.OrdinalIgnoreCase)) || name.EndsWith(".vhdx",StringComparison.OrdinalIgnoreCase) || name.EndsWith(".vmdk",StringComparison.OrdinalIgnoreCase) || name.EndsWith(".pfx",StringComparison.OrdinalIgnoreCase) || name.EndsWith(".pem",StringComparison.OrdinalIgnoreCase) || name.EndsWith(".key",StringComparison.OrdinalIgnoreCase)) throw new IOException("Protected checkout content");
  CheckCheckoutDeleteAccess(path);
  HashCheckoutEntry(hash,new object[]{path.Substring(root.Length),(int)attributes,length,File.GetCreationTimeUtc(path).Ticks,File.GetLastWriteTimeUtc(path).Ticks});
  if(directory) {
   string[] children=Directory.EnumerateFileSystemEntries(path).Take(250001-scan.Entries).ToArray();
   if(children.Length+scan.Entries>250000) throw new IOException("Bounded checkout directory limit");
   Array.Sort(children,StringComparer.Ordinal);
   foreach(string child in children) WalkCheckout(root,child,scan,hash,depth+1);
  } else scan.Bytes=checked(scan.Bytes+Allocated(path));
 }
 static int InspectCheckout(string supplied) {
  string directory=BoundCheckout(supplied);
  string receipt=System.IO.Path.Combine(System.IO.Path.GetDirectoryName(directory),"source-owner.json");
  Validate(receipt);
  if((File.GetAttributes(receipt)&FileAttributes.Directory)!=0 || new FileInfo(receipt).Length>65536) throw new IOException("Original Pipeline checkout receipt required");
  var scan=new Scan();
  using(var hash=System.Security.Cryptography.SHA256.Create()) {
   HashCheckoutEntry(hash,File.ReadAllText(receipt,Encoding.UTF8));
   WalkCheckout(directory,directory,scan,hash,0);
   hash.TransformFinalBlock(new byte[0],0,0);
   Console.WriteLine(Json.Serialize(new{kind="pipeline-checkout-inspection-v1",entries=scan.Entries,allocatedBytesUpperBound=scan.Bytes,fingerprint=BitConverter.ToString(hash.Hash).Replace("-","").ToLowerInvariant()}));
  }
  return 0;
 }
 static bool Locked(List<string> files) {
  if(files.Count==0) return false;
  uint handle; int rc=RmStartSession(out handle,0,new StringBuilder(33));
  if(rc!=0) throw new IOException("Native lock inspection unavailable");
  try {
   for(int i=0;i<files.Count;i+=1000) {
    string[] batch=files.Skip(i).Take(1000).ToArray();
    if(RmRegisterResources(handle,(uint)batch.Length,batch,0,IntPtr.Zero,0,IntPtr.Zero)!=0) throw new IOException("Native file registration failed");
   }
   uint needed,count=0,reasons=0; rc=RmGetList(handle,out needed,ref count,IntPtr.Zero,ref reasons);
   if(rc==234 || needed>0) return true;
   if(rc!=0) throw new IOException("Native lock query failed");
   return false;
  } finally { RmEndSession(handle); }
 }
 static void NativeReferences() {
  References.Clear(); Busy=false;
  using(var search=new ManagementObjectSearcher("SELECT ProcessId,Name,CommandLine,ExecutablePath FROM Win32_Process")) {
   foreach(ManagementObject process in search.Get()) {
    string name=Convert.ToString(process["Name"]).ToLowerInvariant();
    string command=Convert.ToString(process["CommandLine"]);
    if(new[]{"cargo.exe","rustc.exe","cl.exe","clang.exe","clang-cl.exe","cmake.exe","ninja.exe","gradle.exe","msbuild.exe","go.exe","pnpm.exe","npm.exe","uv.exe","pip.exe"}.Contains(name)) Busy=true;
    if((name=="node.exe" || name=="java.exe" || name=="python.exe") && System.Text.RegularExpressions.Regex.IsMatch(command,@"(?i)\b(gradle|pnpm|npm-cli|build|cargo|rustc|pip|uv)\b")) Busy=true;
    if(command.Length>0) References.Add(command);
    else if(name=="node.exe" || name=="java.exe" || name=="cargo.exe" || name=="rustc.exe" || name=="cl.exe") throw new IOException("Writer command line unavailable");
   }
  }
  Type schedulerType=Type.GetTypeFromProgID("Schedule.Service"); dynamic scheduler=Activator.CreateInstance(schedulerType); scheduler.Connect(); ReadTasks(scheduler.GetFolder("\\"));
 }
 static void ReadTasks(dynamic folder) {
  foreach(dynamic task in folder.GetTasks(1)) {
   if(!task.Enabled) continue;
   foreach(dynamic action in task.Definition.Actions) {
    if(action.Type!=0) continue; // COM-handler actions have no executable path or arguments.
    try { References.Add(Convert.ToString(action.Path)+" "+Convert.ToString(action.Arguments)+" "+Convert.ToString(action.WorkingDirectory)); }
    catch { throw new IOException("Scheduled action inspection unavailable"); }
   }
  }
  foreach(dynamic child in folder.GetFolders(0)) ReadTasks(child);
 }
 static bool Referenced(string path) {
  if(SourcePins.Any(pin => string.Equals(path,pin,StringComparison.OrdinalIgnoreCase) || Inside(path,pin) || Inside(pin,path))) return true;
  string pipelines=System.IO.Path.Combine(Home,".aglit-ai","pipelines");
  string scope=path;
  if(Inside(path,pipelines)) { string rel=path.Substring(pipelines.Length+1); scope=System.IO.Path.Combine(pipelines,rel.Split('\\')[0]); }
  return References.Any(r=>r.IndexOf(scope,StringComparison.OrdinalIgnoreCase)>=0 || r.IndexOf(scope.Replace('\\','/'),StringComparison.OrdinalIgnoreCase)>=0);
 }
 static IEnumerable<string> Directories(string root) {
  if(!Directory.Exists(root)) return new string[0];
  if(Clock.Elapsed.TotalSeconds>90) throw new IOException("Bounded discovery limit"); Validate(root,false); var paths=Directory.EnumerateDirectories(root).Take(2001).ToArray(); if(paths.Length>2000) throw new IOException("Bounded directory count"); return paths.Where(p=>(File.GetAttributes(p)&FileAttributes.ReparsePoint)==0).ToArray();
 }
 static void AddChildren(List<Candidate> items,string parent,bool keepTwo) {
  var paths=Directories(parent).OrderByDescending(p=>Directory.GetLastWriteTimeUtc(p)).ToArray();
  for(int i=0;i<paths.Length;i++) items.Add(new Candidate{Path=paths[i],Keep=keepTwo && i<2});
 }

 static void AddReleaseFamilies(List<Candidate> items,string parent) {
  foreach(var family in Directories(parent).GroupBy(p=>System.Text.RegularExpressions.Regex.Replace(System.IO.Path.GetFileName(p),@"-[0-9a-f]{8}-[0-9a-f-]{27}$","",System.Text.RegularExpressions.RegexOptions.IgnoreCase))) {
   int kept=0;
   foreach(string path in family.OrderByDescending(p=>Directory.GetLastWriteTimeUtc(p))) items.Add(new Candidate{Path=path,Keep=kept++<2});
  }
 }

 static List<Candidate> Candidates() {
  var list=new List<Candidate>(); string pipelines=System.IO.Path.Combine(Home,".aglit-ai","pipelines");
  AddChildren(list,System.IO.Path.Combine(pipelines,"cache"),false);
  foreach(string project in Directories(pipelines)) {
   AddReleaseFamilies(list,System.IO.Path.Combine(project,"release"));
   foreach(string platform in Directories(System.IO.Path.Combine(project,"builds"))) foreach(string build in Directories(platform)) AddReleaseFamilies(list,System.IO.Path.Combine(build,"source","release"));
   AddChildren(list,System.IO.Path.Combine(project,".build","releases"),true);
   AddChildren(list,System.IO.Path.Combine(project,"go-cache"),false);
   foreach(string component in Directories(project)) AddChildren(list,System.IO.Path.Combine(component,"target"),false);
  }
  string visuals=System.IO.Path.Combine(Home,".codex","visualizations");
  foreach(string year in Directories(visuals)) foreach(string month in Directories(year)) foreach(string day in Directories(month)) {
   DateTime date; string text=System.IO.Path.GetFileName(year)+"-"+System.IO.Path.GetFileName(month)+"-"+System.IO.Path.GetFileName(day);
   if(DateTime.TryParseExact(text,"yyyy-MM-dd",System.Globalization.CultureInfo.InvariantCulture,System.Globalization.DateTimeStyles.None,out date) && date.Date<DateTime.Today.AddDays(-7)) list.Add(new Candidate{Path=day});
  }
  return list.GroupBy(c=>c.Path,StringComparer.OrdinalIgnoreCase).Select(g=>g.First()).ToList();
 }
 static void Remove(string path) {
  Validate(path);
  if((File.GetAttributes(path)&FileAttributes.Directory)!=0) { foreach(string child in Directory.EnumerateFileSystemEntries(path)) Remove(child); Directory.Delete(path,false); }
  else { FileAttributes a=File.GetAttributes(path); if((a&FileAttributes.ReadOnly)!=0) File.SetAttributes(path,a&~FileAttributes.ReadOnly); File.Delete(path); }
 }
 static long Free() { return new DriveInfo(System.IO.Path.GetPathRoot(Home)).AvailableFreeSpace; }
 static void Status(object value) {
  Directory.CreateDirectory(State); string text=Json.Serialize(value); if(text.Length>64000) throw new IOException("Status size limit");
  string pending=System.IO.Path.Combine(State,"status.pending"); string dest=System.IO.Path.Combine(State,"status.json");
  File.WriteAllText(pending,text,Encoding.UTF8);
  if(File.Exists(dest)) File.Replace(pending,dest,null); else File.Move(pending,dest);
 }
 static int Collect(bool apply) {
  string rawPins=Environment.GetEnvironmentVariable("AGLIT_STORAGE_PROTECTED_SOURCE_ROOTS");
  if(rawPins!=null) {
   if(rawPins.Length>16000) throw new IOException("Source pin size limit");
   SourcePins=Json.Deserialize<string[]>(rawPins);
   if(SourcePins==null || SourcePins.Length>128 || SourcePins.Any(pin => pin==null || pin.Length<3 || pin[1]!=':' || pin[2]!='\\')) throw new IOException("Invalid source pin");
   SourcePins=SourcePins.Select(pin => System.IO.Path.GetFullPath(pin).TrimEnd('\\')).ToArray();
  }
  long before=Free(), total=new DriveInfo(System.IO.Path.GetPathRoot(Home)).TotalSize;
  long reserve=Math.Min(50*GiB,total/5), poolLimit=total/25, pool=0; int attempts=0; Results.Clear();
  var eligible=new List<Tuple<Candidate,Scan>>(); NativeReferences();
  foreach(var c in Candidates()) {
   try {
    if(c.Keep) { Results.Add(new{path=c.Path,reason="newest-release"}); continue; }
    var scan=new Scan(); Walk(c.Path,scan); pool+=scan.Bytes;
    if(scan.Latest>DateTime.UtcNow.AddHours(-2)) { Results.Add(new{path=c.Path,reason="recent-write"}); continue; }
    if(Referenced(c.Path)) { Results.Add(new{path=c.Path,reason="native-reference"}); continue; }
    eligible.Add(Tuple.Create(c,scan));
   } catch(Exception e) { Results.Add(new{path=c.Path,reason=e.Message}); }
  }
  long originalPool=pool;
  foreach(var item in eligible.OrderBy(t=>t.Item2.Latest)) {
   if(Free()>=reserve && pool<=poolLimit) break;
   if(++attempts>4 || Clock.Elapsed.TotalSeconds>100) break;
   string path=item.Item1.Path;
   try {
    NativeReferences(); if(Busy || Referenced(path)) { Results.Add(new{path=path,reason="active-writer"}); continue; }
    var fresh=new Scan(); Walk(path,fresh);
    if(fresh.Latest>DateTime.UtcNow.AddHours(-2) || Locked(fresh.Files)) { Results.Add(new{path=path,reason="recent-or-open"}); continue; }
    if(apply) Remove(path);
    Results.Add(new{path=path,action=apply?"removed":"would-remove",allocatedBytes=fresh.Bytes});
    pool-=fresh.Bytes;
   } catch(Exception e) { Results.Add(new{path=path,reason=e.Message}); }
  }
  long after=Free(); var report=new{version=1,computer=Environment.MachineName,userSid=Sid,checkedAt=DateTime.UtcNow.ToString("o"),apply=apply,beforeFreeBytes=before,afterFreeBytes=after,reserveBytes=reserve,poolLimitBytes=poolLimit,poolBytesBefore=originalPool,poolBytesAfter=pool,pressureUnresolved=after<reserve || pool>poolLimit,results=Results.Take(120).ToArray()};
  Status(report); Console.WriteLine(Json.Serialize(report)); return 0;
 }

 static int Inventory() {
  var rows=new List<object>(); var timer=Stopwatch.StartNew(); int entries=0;
  foreach(string relative in new[]{"retired-guests","windows-install-media","purgeable-artifacts","pipelines","development","dev"}) {
   string root=System.IO.Path.Combine(Home,".aglit-ai",relative);
   if(!Directory.Exists(root)) continue;
   Validate(root,false);
   foreach(string top in Directory.EnumerateFileSystemEntries(root)) {
    long bytes=0; bool complete=true; var largest=new List<object>(); var pending=new Stack<string>(); pending.Push(top);
    try {
     while(pending.Count>0) {
      string path=pending.Pop();
      if(++entries>500000 || timer.Elapsed.TotalSeconds>70) { complete=false; break; }
      FileAttributes attributes=File.GetAttributes(path);
      if((attributes&FileAttributes.ReparsePoint)!=0) continue;
      if((attributes&FileAttributes.Directory)!=0) { foreach(string child in Directory.EnumerateFileSystemEntries(path)) pending.Push(child); }
      else { long allocated=Allocated(path); bytes+=allocated; if(allocated>GiB) largest.Add(new{path=path,allocatedBytes=allocated}); }
     }
    } catch(Exception e) { complete=false; largest.Add(new{error=e.Message}); }
    rows.Add(new{path=top,allocatedBytes=bytes,complete=complete,largeFiles=largest.Take(12).ToArray()});
    if(!complete && (entries>500000 || timer.Elapsed.TotalSeconds>70)) { Console.WriteLine(Json.Serialize(new{computer=Environment.MachineName,freeBytes=Free(),boundedIncomplete=true,entries=entries,folders=rows})); return 0; }
   }
  }
  Console.WriteLine(Json.Serialize(new{computer=Environment.MachineName,freeBytes=Free(),boundedIncomplete=false,entries=entries,folders=rows})); return 0;
 }

 static int Install() {
  Directory.CreateDirectory(State); string target=System.IO.Path.Combine(State,"storage-budget.exe");
  if(!string.Equals(Binary,target,StringComparison.OrdinalIgnoreCase)) File.Copy(Binary,target,true);
  dynamic scheduler=Activator.CreateInstance(Type.GetTypeFromProgID("Schedule.Service")); scheduler.Connect();
  dynamic definition=scheduler.NewTask(0); definition.RegistrationInfo.Description="Bounded retention of idle generated build outputs; preserves source, profiles, active writers and VMs.";
  const int backgroundLogonType=2; // TASK_LOGON_S4U keeps the console off the user's desktop.
  definition.Principal.UserId=Sid; definition.Principal.LogonType=backgroundLogonType; definition.Principal.RunLevel=0;
  definition.Settings.Enabled=true; definition.Settings.Hidden=true; definition.Settings.MultipleInstances=2; definition.Settings.ExecutionTimeLimit="PT5M"; definition.Settings.DisallowStartIfOnBatteries=false; definition.Settings.StopIfGoingOnBatteries=false;
  dynamic daily=definition.Triggers.Create(2); daily.StartBoundary=DateTime.Now.AddMinutes(1).ToString("s"); daily.DaysInterval=1; daily.Repetition.Interval="PT15M"; daily.Repetition.Duration="P1D"; daily.Enabled=true;
  dynamic logon=definition.Triggers.Create(9); logon.UserId=Sid; logon.Enabled=true;
  dynamic action=definition.Actions.Create(0); action.Path=target; action.Arguments="--apply"; action.WorkingDirectory=State;
  string name="Aglit-Disposable-Build-Budget-"+Sid;
  dynamic folder=scheduler.GetFolder("\\"); dynamic task=folder.RegisterTaskDefinition(name,definition,6,Sid,null,backgroundLogonType,null); task.Run(null);
  Console.WriteLine(Json.Serialize(new{installed=true,taskName=name,runLevel="LeastPrivilege",logonType="S4U",binary=target,intervalMinutes=15})); return 0;
 }
 public static int Main(string[] args) {
  if(Environment.OSVersion.Platform!=PlatformID.Win32NT) return 2;
  AppContext.SetSwitch("Switch.System.IO.UseLegacyPathHandling",false);
  AppContext.SetSwitch("Switch.System.IO.BlockLongPaths",false);
  if(args.Contains("--inspect-pipeline-checkout")) {
   if(args.Length!=2 || args[0]!="--inspect-pipeline-checkout" || !System.IO.Path.IsPathRooted(args[1])) return 2;
   try { return InspectCheckout(args[1]); }
   catch(Exception error) { Console.Error.WriteLine(error.Message); return 1; }
  }
  bool created; using(var mutex=new Mutex(false,"Local\\AglitStorageBudget-"+Sid,out created)) {
   if(!mutex.WaitOne(0)) return 0;
   FileStream sharedLock=null;
   try {
    Directory.CreateDirectory(State);
    try { sharedLock=new FileStream(System.IO.Path.Combine(State,"budget.lock"),FileMode.OpenOrCreate,FileAccess.ReadWrite,FileShare.None); } catch(IOException) { return 0; }
    if(args.Contains("--inventory")) return Inventory();
    if(args.Contains("--install")) return Install();
    if(args.Contains("--native-lock-check")) {
     Directory.CreateDirectory(State); string p=System.IO.Path.Combine(State,"native-lock-check.tmp");
     bool locked; using(var file=new FileStream(p,FileMode.Create,FileAccess.ReadWrite,FileShare.None)) { file.WriteByte(1); file.Flush(); locked=Locked(new List<string>{p}); }
     File.Delete(p); Console.WriteLine("Native Restart Manager detected held file: "+locked); return locked?0:3;
    }
    return Collect(args.Contains("--apply"));
   } catch(Exception e) { try{Status(new{checkedAt=DateTime.UtcNow.ToString("o"),failedClosed=true,error=e.Message});}catch{} Console.Error.WriteLine(e.Message); return 1; }
   finally { if(sharedLock!=null) sharedLock.Dispose(); mutex.ReleaseMutex(); }
  }
 }
}
