using System;
using System.IO;
using System.IO.Pipes;
using System.Text;
using System.Linq;
using System.Collections.Generic;
using System.Diagnostics;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Runtime.InteropServices;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using Microsoft.Win32.SafeHandles;

// Development custody only: an administrator admits one original backend
// process for five minutes. There is no arbitrary process/desktop/code action.
internal static partial class PromptBroker {
 static readonly JavaScriptSerializer Json=new JavaScriptSerializer{MaxJsonLength=65536,RecursionLimit=16};
 static readonly SecurityIdentifier SystemSid=new SecurityIdentifier("S-1-5-18");
 static readonly SecurityIdentifier AdminSid=new SecurityIdentifier("S-1-5-32-544");
 static int InstallStage=100;
 static string Root {get{return Path.GetDirectoryName(typeof(PromptBroker).Assembly.Location);}}
 static string Exe {get{return typeof(PromptBroker).Assembly.Location;}}
 static Dictionary<string,object> Object(string value){return Json.Deserialize<Dictionary<string,object>>(value);}
 static void Closed(Dictionary<string,object> value,string fields){if(value==null||String.Join(",",value.Keys.OrderBy(k=>k).ToArray())!=fields)throw new InvalidDataException();}
 static string Text(Dictionary<string,object> value,string key,int max){object raw;if(!value.TryGetValue(key,out raw)||!(raw is string)||((string)raw).Length>max)throw new InvalidDataException();return (string)raw;}
 static string Hash(byte[] bytes){using(var sha=SHA256.Create())return BitConverter.ToString(sha.ComputeHash(bytes)).Replace("-","").ToLowerInvariant();}
 static string Mac(string key,string text){using(var mac=new HMACSHA256(Enumerable.Range(0,32).Select(i=>Convert.ToByte(key.Substring(i*2,2),16)).ToArray()))return BitConverter.ToString(mac.ComputeHash(Encoding.UTF8.GetBytes(text))).Replace("-","").ToLowerInvariant();}
 static bool Equal(string a,string b){if(a==null||b==null||a.Length!=b.Length)return false;int difference=0;for(int i=0;i<a.Length;i++)difference|=a[i]^b[i];return difference==0;}
 static string ReadLine(Stream stream){var bytes=new List<byte>();for(;;){int value=stream.ReadByte();if(value<0)throw new EndOfStreamException();if(value==10)return new UTF8Encoding(false,true).GetString(bytes.ToArray());if(bytes.Count>=60000)throw new InvalidDataException();bytes.Add((byte)value);}}
 static void WriteLine(Stream stream,string value){var bytes=Encoding.UTF8.GetBytes(value+"\n");stream.Write(bytes,0,bytes.Length);stream.Flush();}
 static object Failure(string reason){return new {status="unavailable",reason=reason};}
 static void Canonical(string path){for(var at=path;!String.IsNullOrEmpty(at);at=Path.GetDirectoryName(at))if((File.GetAttributes(at)&FileAttributes.ReparsePoint)!=0)throw new IOException();}
 static void Protected(string path,string ownerSid){
  Canonical(path);var acl=File.GetAccessControl(path);var owner=acl.GetOwner(typeof(SecurityIdentifier)).Value;
  if(owner!=AdminSid.Value&&owner!=SystemSid.Value)throw new UnauthorizedAccessException();
  foreach(FileSystemAccessRule rule in acl.GetAccessRules(true,true,typeof(SecurityIdentifier))){
   var sid=rule.IdentityReference.Value;if(rule.AccessControlType!=AccessControlType.Allow)throw new UnauthorizedAccessException();
   if(sid!=AdminSid.Value&&sid!=SystemSid.Value&&(sid!=ownerSid||((long)rule.FileSystemRights&~(long)(FileSystemRights.ReadAndExecute|FileSystemRights.Synchronize))!=0))throw new UnauthorizedAccessException();
  }
 }
 static PipeSecurity PipeAcl(string owner){var acl=new PipeSecurity();acl.SetOwner(WindowsIdentity.GetCurrent().User);acl.SetAccessRuleProtection(true,false);acl.AddAccessRule(new PipeAccessRule(SystemSid,PipeAccessRights.FullControl,AccessControlType.Allow));if(owner!=SystemSid.Value)acl.AddAccessRule(new PipeAccessRule(new SecurityIdentifier(owner),PipeAccessRights.ReadWrite|PipeAccessRights.Synchronize|PipeAccessRights.ReadPermissions,AccessControlType.Allow));return acl;}
 [StructLayout(LayoutKind.Sequential)]struct SecurityAttributes{public int length;public IntPtr descriptor;public bool inherit;}
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)]static extern SafePipeHandle CreateNamedPipe(string name,uint access,uint mode,uint instances,uint output,uint input,uint timeout,ref SecurityAttributes attributes);
 [DllImport("kernel32.dll",SetLastError=true)]static extern bool GetNamedPipeClientProcessId(SafePipeHandle pipe,out uint pid);
 [DllImport("kernel32.dll",SetLastError=true)]static extern bool GetNamedPipeServerProcessId(SafePipeHandle pipe,out uint pid);
 static NamedPipeServerStream Pipe(string name,string owner){var descriptor=PipeAcl(owner).GetSecurityDescriptorBinaryForm();var pin=GCHandle.Alloc(descriptor,GCHandleType.Pinned);try{var attrs=new SecurityAttributes{length=Marshal.SizeOf(typeof(SecurityAttributes)),descriptor=pin.AddrOfPinnedObject()};var handle=CreateNamedPipe("\\\\.\\pipe\\"+name,0x40080003,8,1,65536,65536,0,ref attrs);if(handle.IsInvalid)throw new IOException();return new NamedPipeServerStream(PipeDirection.InOut,true,false,handle);}finally{pin.Free();}}
 static void Client(NamedPipeServerStream pipe,int expected,string sid){
  uint pid;if(!GetNamedPipeClientProcessId(pipe.SafePipeHandle,out pid)||pid!=expected)throw new UnauthorizedAccessException();
  // Identity must be established before input, including the worker channel
  // where the server writes first. Pipe impersonation requires a prior read.
  using(var process=Process.GetProcessById((int)pid)){
   IntPtr token;if(!OpenProcessToken(process.Handle,8,out token))throw new UnauthorizedAccessException();
   try{using(var identity=new WindowsIdentity(token))if(identity.User.Value!=sid)throw new UnauthorizedAccessException();}finally{CloseHandle(token);}
  }
 }
 static Dictionary<string,object> ParsePlan(string source){var value=Object(source);Closed(value,"birth,expires,id,key,ownerPid,session,sid,sourceSha256");Guid id;if(!Guid.TryParseExact(Text(value,"id",36),"D",out id)||!System.Text.RegularExpressions.Regex.IsMatch(Text(value,"key",64),"^[a-f0-9]{64}$")||!System.Text.RegularExpressions.Regex.IsMatch(Text(value,"sourceSha256",64),"^[a-f0-9]{64}$"))throw new InvalidDataException();new SecurityIdentifier(Text(value,"sid",190));return value;}
 static Dictionary<string,object> Plan(string source){return ParsePlan(File.ReadAllText(source));}
 static Process Owner(Dictionary<string,object> plan){var process=Process.GetProcessById(Convert.ToInt32(plan["ownerPid"]));if(process.HasExited||process.StartTime.ToUniversalTime().ToFileTimeUtc().ToString()!=Text(plan,"birth",30)||process.SessionId!=Convert.ToInt32(plan["session"])||process.SessionId<=0)throw new UnauthorizedAccessException();return process;}
 static bool Alive(Dictionary<string,object> plan){try{Owner(plan);return DateTime.UtcNow<DateTime.Parse(Text(plan,"expires",64),null,System.Globalization.DateTimeStyles.RoundtripKind);}catch{return false;}}

 static int Install(string source,string expectedHash){
  InstallStage=101;
  if(!new WindowsPrincipal(WindowsIdentity.GetCurrent()).IsInRole(WindowsBuiltInRole.Administrator))throw new UnauthorizedAccessException();
  InstallStage=102;
  var bytes=File.ReadAllBytes(source);if(!Equal(Hash(bytes),expectedHash))throw new InvalidDataException();
  InstallStage=103;
  var plan=ParsePlan(Encoding.UTF8.GetString(bytes));Owner(plan);if(!Alive(plan)||!Equal(Hash(File.ReadAllBytes(Exe)),Text(plan,"sourceSha256",64)))throw new InvalidDataException();
  InstallStage=104;
  string name="AglitSystemPromptDev-"+Text(plan,"id",36),folder=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData),name);
  Canonical(Path.GetDirectoryName(folder));if(Directory.Exists(folder)||File.Exists(folder))throw new IOException();
  var security=new DirectorySecurity();security.SetOwner(AdminSid);security.SetAccessRuleProtection(true,false);
  foreach(var sid in new[]{AdminSid,SystemSid})security.AddAccessRule(new FileSystemAccessRule(sid,FileSystemRights.FullControl,InheritanceFlags.ContainerInherit|InheritanceFlags.ObjectInherit,PropagationFlags.None,AccessControlType.Allow));
  string installed=Path.Combine(folder,"PromptBroker.exe"),configuration=Path.Combine(folder,"plan.json");
  dynamic scheduler=null,root=null,task=null;
  try{
   InstallStage=105;Directory.CreateDirectory(folder,security);
   InstallStage=106;
   File.WriteAllBytes(installed,File.ReadAllBytes(Exe));if(!Equal(Hash(File.ReadAllBytes(installed)),Text(plan,"sourceSha256",64)))throw new IOException();
   File.WriteAllBytes(configuration,bytes);
   InstallStage=107;
   foreach(var file in new[]{installed,configuration}){var acl=File.GetAccessControl(file);acl.SetOwner(AdminSid);File.SetAccessControl(file,acl);Protected(file,Text(plan,"sid",190));}
   InstallStage=108;scheduler=Activator.CreateInstance(Type.GetTypeFromProgID("Schedule.Service"));scheduler.Connect();root=scheduler.GetFolder("\\");dynamic definition=scheduler.NewTask(0);
   InstallStage=109;
   definition.RegistrationInfo.Description="Aglit scoped local system-prompt development check; expires in five minutes.";
   definition.Principal.UserId="SYSTEM";definition.Principal.LogonType=5;definition.Principal.RunLevel=1;
   definition.Settings.ExecutionTimeLimit="PT6M";definition.Settings.DisallowStartIfOnBatteries=false;definition.Settings.StopIfGoingOnBatteries=false;
   dynamic action=definition.Actions.Create(0);action.Path=installed;action.Arguments="--broker";action.WorkingDirectory=folder;
   InstallStage=110;task=root.RegisterTaskDefinition(name,definition,2,"SYSTEM",null,5,null);task.Run(null);
   InstallStage=111;
   var clock=Stopwatch.StartNew();bool started=false;
   // IRegisteredTask.State is live. Refresh belongs to IRunningTask, not this
   // registration; calling it here used to tear down every approved setup.
   while(clock.ElapsedMilliseconds<335000){int state=task.State;if(state==4)started=true;else if(started)break;if(clock.ElapsedMilliseconds>15000&&!started)throw new IOException();System.Threading.Thread.Sleep(250);}
   return 0;
  }finally{
   bool stopped=task==null;
   if(task!=null){try{task.Stop(0);}catch{}var deadline=Stopwatch.StartNew();while(deadline.ElapsedMilliseconds<5000){try{if(task.GetInstances(0).Count==0){stopped=true;break;}}catch{break;}System.Threading.Thread.Sleep(100);}if(stopped)try{root.DeleteTask(name,0);}catch{}}
   // Exact files in this newly created private directory only; no recursive deletion.
   if(stopped){foreach(string file in new[]{configuration,installed})try{File.Delete(file);}catch{}
    try{Directory.Delete(folder,false);}catch{}}
  }
 }

 [StructLayout(LayoutKind.Sequential,CharSet=CharSet.Unicode)]struct StartupInfo{public int cb;public string reserved,desktop,title;public int x,y,xSize,ySize,xChars,yChars,fill,flags;public short show,reservedSize;public IntPtr reservedPointer,input,output,error;}
 [StructLayout(LayoutKind.Sequential)]struct ProcessInfo{public IntPtr process,thread;public uint pid,tid;}
 [DllImport("advapi32.dll",SetLastError=true)]static extern bool OpenProcessToken(IntPtr process,uint access,out IntPtr token);
 [DllImport("advapi32.dll",SetLastError=true)]static extern bool DuplicateTokenEx(IntPtr token,uint access,IntPtr attributes,int level,int type,out IntPtr duplicate);
 [DllImport("advapi32.dll",SetLastError=true)]static extern bool SetTokenInformation(IntPtr token,int type,ref int value,int length);
 [DllImport("advapi32.dll",CharSet=CharSet.Unicode,SetLastError=true)]static extern bool CreateProcessAsUser(IntPtr token,string application,StringBuilder command,IntPtr processAttributes,IntPtr threadAttributes,bool inherit,uint flags,IntPtr environment,string directory,ref StartupInfo startup,out ProcessInfo process);
 [DllImport("kernel32.dll")]static extern bool CloseHandle(IntPtr handle);
 [DllImport("kernel32.dll")]static extern uint ResumeThread(IntPtr thread);
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode)]static extern IntPtr CreateJobObject(IntPtr attributes,string name);
 [DllImport("kernel32.dll")]static extern bool SetInformationJobObject(IntPtr job,int type,IntPtr info,uint length);
 [DllImport("kernel32.dll")]static extern bool AssignProcessToJobObject(IntPtr job,IntPtr process);
 [DllImport("kernel32.dll")]static extern bool TerminateProcess(IntPtr process,uint code);
 static string NativeStage="start";
 static object Native(Dictionary<string,object> plan,string request){
  Owner(plan);Protected(Exe,Text(plan,"sid",190));
  var pipeName="aglit-prompt-worker-"+Guid.NewGuid().ToString("D");
  using(var pipe=Pipe(pipeName,SystemSid.Value)){
   IntPtr current=IntPtr.Zero,token=IntPtr.Zero,job=IntPtr.Zero;ProcessInfo process=new ProcessInfo();
   try{
    NativeStage="token";
    if(!OpenProcessToken(Process.GetCurrentProcess().Handle,0x000B,out current)||!DuplicateTokenEx(current,0xF01FF,IntPtr.Zero,2,1,out token))throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
    NativeStage="session";
    int session=Convert.ToInt32(plan["session"]);if(!SetTokenInformation(token,12,ref session,4))throw new UnauthorizedAccessException();
    var startup=new StartupInfo{cb=Marshal.SizeOf(typeof(StartupInfo)),desktop="winsta0\\Winlogon",flags=1,show=0};
    var args=new StringBuilder("\""+Exe+"\" --worker "+pipeName+" "+Process.GetCurrentProcess().Id);
    NativeStage="create";
    if(!CreateProcessAsUser(token,Exe,args,IntPtr.Zero,IntPtr.Zero,false,0x08000004,IntPtr.Zero,Root,ref startup,out process))throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
    NativeStage="job";
    job=CreateJobObject(IntPtr.Zero,null);var limits=Marshal.AllocHGlobal(144);
    try{for(int i=0;i<144;i++)Marshal.WriteByte(limits,i,0);Marshal.WriteInt32(limits,16,0x2000);if(job==IntPtr.Zero||!SetInformationJobObject(job,9,limits,144)||!AssignProcessToJobObject(job,process.process))throw new IOException();}finally{Marshal.FreeHGlobal(limits);}
    NativeStage="connect";
    var connected=pipe.WaitForConnectionAsync();ResumeThread(process.thread);if(!connected.Wait(7000))throw new TimeoutException();
    Client(pipe,(int)process.pid,SystemSid.Value);WriteLine(pipe,Json.Serialize(new{request=Object(request),ownerPid=plan["ownerPid"],birth=plan["birth"],session=plan["session"]}));
    NativeStage="result";
    var result=Task.Run(()=>ReadLine(pipe));if(!result.Wait(8000))throw new TimeoutException();
    return Object(result.Result);
   }finally{
    if(process.process!=IntPtr.Zero){TerminateProcess(process.process,0);CloseHandle(process.process);}
    if(process.thread!=IntPtr.Zero)CloseHandle(process.thread);if(job!=IntPtr.Zero)CloseHandle(job);if(token!=IntPtr.Zero)CloseHandle(token);if(current!=IntPtr.Zero)CloseHandle(current);
   }
  }
 }
 static int Broker(){
  if(!WindowsIdentity.GetCurrent().IsSystem)throw new UnauthorizedAccessException();
  var plan=Plan(Path.Combine(Root,"plan.json"));Protected(Exe,Text(plan,"sid",190));Protected(Path.Combine(Root,"plan.json"),Text(plan,"sid",190));
  if(!Equal(Hash(File.ReadAllBytes(Exe)),Text(plan,"sourceSha256",64)))throw new InvalidDataException();
  var nonces=new HashSet<string>();
  while(Alive(plan)){
   using(var pipe=Pipe("aglit-system-prompt-"+Text(plan,"id",36),Text(plan,"sid",190))){
    var waiting=pipe.WaitForConnectionAsync();while(!waiting.Wait(250))if(!Alive(plan))return 0;
    try{
     Client(pipe,Convert.ToInt32(plan["ownerPid"]),Text(plan,"sid",190));Owner(plan);
     var reading=Task.Run(()=>ReadLine(pipe));if(!reading.Wait(3000))throw new TimeoutException();var frame=Object(reading.Result);Closed(frame,"mac,payload");
     string payload=Text(frame,"payload",50000),key=Text(plan,"key",64);if(!Equal(Mac(key,payload),Text(frame,"mac",64)))throw new UnauthorizedAccessException();
     var envelope=Object(payload);Closed(envelope,"issuedAt,nonce,request");string nonce=Text(envelope,"nonce",36);Guid parsed;
     if(!Guid.TryParseExact(nonce,"D",out parsed)||!nonces.Add(nonce)||nonces.Count>128||Math.Abs(DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()-Convert.ToInt64(envelope["issuedAt"]))>10000)throw new UnauthorizedAccessException();
     var request=(Dictionary<string,object>)envelope["request"];string operation=Text(request,"operation",16);
     if(operation=="close"){Closed(request,"operation");string done=Json.Serialize(new {status="closed"});WriteLine(pipe,Json.Serialize(new{payload=done,mac=Mac(key,nonce+"\n"+done)}));return 0;}
     Validate(request);object native;
     try{native=Native(plan,Json.Serialize(request));}catch(Exception error){native=new{status="unavailable",reason="native_helper_unavailable",stage=NativeStage,nativeError=error is System.ComponentModel.Win32Exception?((System.ComponentModel.Win32Exception)error).NativeErrorCode:0};}
     string result=Json.Serialize(native);
     WriteLine(pipe,Json.Serialize(new{payload=result,mac=Mac(key,nonce+"\n"+result)}));
    }catch{/* Closed peer failure. No raw native text or credential is logged. */}
   }
  }return 0;
 }
 static void Validate(Dictionary<string,object> request){string operation=Text(request,"operation",16);if(operation=="inspect")Closed(request,"operation");else if(operation=="respond"){Closed(request,"expected,operation,response");Text(request,"expected",16000);string response=Text(request,"response",16);if(response!="allow_once"&&response!="deny")throw new InvalidDataException();}else throw new InvalidDataException();}

 static bool MicrosoftConsent(string path){
  if(!String.Equals(path,Path.Combine(Environment.SystemDirectory,"consent.exe"),StringComparison.OrdinalIgnoreCase))return false;
  // System consent.exe is catalog-signed on current Windows. The system
  // Authenticode implementation verifies both catalog and embedded signatures;
  // CreateFromSignedFile alone would incorrectly reject this OS executable.
  const string code="$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue';$s=Get-AuthenticodeSignature -LiteralPath (Join-Path ([Environment]::SystemDirectory) 'consent.exe');if($s.Status -eq 'Valid' -and $s.SignerCertificate.Subject -match '(^|,\\s*)O=Microsoft Corporation(,|$)'){[Console]::Write('verified')}else{exit 1}";
  var start=new ProcessStartInfo(Path.Combine(Environment.SystemDirectory,"WindowsPowerShell\\v1.0\\powershell.exe"),"-NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -EncodedCommand "+Convert.ToBase64String(Encoding.Unicode.GetBytes(code))){UseShellExecute=false,CreateNoWindow=true,RedirectStandardOutput=true,RedirectStandardError=true};
  start.EnvironmentVariables["PSModulePath"]=Path.Combine(Environment.SystemDirectory,"WindowsPowerShell\\v1.0\\Modules");
  using(var verifier=Process.Start(start)){var output=verifier.StandardOutput.ReadToEndAsync();var errors=verifier.StandardError.ReadToEndAsync();if(!verifier.WaitForExit(5000)){verifier.Kill();return false;}return verifier.ExitCode==0&&output.Result=="verified"&&errors.Result.Length<1024;}
 }
 static int Worker(string name,int server){
  if(!WindowsIdentity.GetCurrent().IsSystem||!System.Text.RegularExpressions.Regex.IsMatch(name,"^aglit-prompt-worker-[a-f0-9-]{36}$"))throw new UnauthorizedAccessException();
  using(var pipe=new NamedPipeClientStream(".",name,PipeDirection.InOut,PipeOptions.None,TokenImpersonationLevel.Identification)){
   pipe.Connect(5000);uint actual;if(!GetNamedPipeServerProcessId(pipe.SafePipeHandle,out actual)||actual!=server)throw new UnauthorizedAccessException();
   var frame=Object(ReadLine(pipe));Closed(frame,"birth,ownerPid,request,session");Owner(frame);
   var request=(Dictionary<string,object>)frame["request"];Validate(request);string executable=Path.Combine(Environment.SystemDirectory,"consent.exe");
   AglitSystemPrompt.MayRespond=()=>{try{Owner(frame);return true;}catch{return false;}};
   object result=MicrosoftConsent(executable)?(object)AglitSystemPrompt.Execute(Text(request,"operation",16),request.ContainsKey("expected")?Text(request,"expected",16000):null,request.ContainsKey("response")?Text(request,"response",16):null,executable):Failure("native_helper_unavailable");
   var observation=result as AglitPromptObservation;
   if(observation!=null){var receipt=new Dictionary<string,object>{{"status",observation.status}};if(observation.status=="unavailable"){receipt["reason"]=observation.reason;if(observation.stage!=null)receipt["stage"]=observation.stage;}if(observation.status=="prompt"){receipt["identity"]=observation.identity;receipt["kind"]=observation.kind;receipt["summary"]=observation.summary;}result=receipt;}
   WriteLine(pipe,Json.Serialize(result));return 0;
  }
 }
 [STAThread]static int Main(string[] args){try{if(args.Length==3&&args[0]=="--install-runtime")return InstallRuntime(args[1],args[2]);if(args.Length==1&&args[0]=="--runtime")return Runtime();if(args.Length==1&&args[0]=="--runtime-client")return RuntimeClient();if(args.Length==2&&args[0]=="--runtime-client")return RuntimeClient(args[1]);if(args.Length==3&&args[0]=="--install")return Install(args[1],args[2]);if(args.Length==1&&args[0]=="--broker")return Broker();if(args.Length==3&&args[0]=="--worker")return Worker(args[1],Int32.Parse(args[2]));return 2;}catch{return args.Length>0&&args[0].StartsWith("--install")?InstallStage:1;}}
}
