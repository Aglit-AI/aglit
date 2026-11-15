using System;
using System.IO;
using System.IO.Pipes;
using System.Text;
using System.Linq;
using System.Collections.Generic;
using System.Diagnostics;
using System.Management;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Security.Cryptography;
using System.Threading.Tasks;

// Installed native capability for one original guest or physical OS account. The key is an
// explicit setup grant, not authority derived from an account/VM identifier.
internal static partial class PromptBroker {
 const string RuntimeKind="aglit-windows-system-prompt-runtime-v1";
 const string RuntimeFields="executable,hardware,id,key,kind,ownerSha256,profile,sha256,sid,sourceSha256,version";
 static string ReceiptPath(string profile){return Path.Combine(profile,"system-prompt-runtime-v1.json");}
 static string CurrentProfile {get{return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"Aglit Customer Guest","profile");}}
 static string DigestFile(string file){using(var stream=File.Open(file,FileMode.Open,FileAccess.Read,FileShare.Read))using(var sha=SHA256.Create())return BitConverter.ToString(sha.ComputeHash(stream)).Replace("-","").ToLowerInvariant();}
 static void Private(string file,string sid,bool directory,bool requireProtected=true){
  Canonical(file);if(Directory.Exists(file)!=directory)throw new UnauthorizedAccessException();
  FileSystemSecurity acl=directory?(FileSystemSecurity)Directory.GetAccessControl(file):File.GetAccessControl(file);
  if(acl.GetOwner(typeof(SecurityIdentifier)).Value!=sid||(requireProtected&&!acl.AreAccessRulesProtected))throw new UnauthorizedAccessException();
  foreach(FileSystemAccessRule rule in acl.GetAccessRules(true,true,typeof(SecurityIdentifier)))if(rule.AccessControlType!=AccessControlType.Allow||(rule.IdentityReference.Value!=sid&&rule.IdentityReference.Value!=SystemSid.Value))throw new UnauthorizedAccessException();
  if(!directory&&new FileInfo(file).Length>16384)throw new InvalidDataException();
 }
 static Dictionary<string,object> GuestOwner(string profile,bool machine){
  Canonical(profile);var owner=Object(File.ReadAllText(Path.Combine(profile,"native-local-owner.json")));
  Closed(owner,"enrollmentRevision,guestHardwareId,guestSid,hostBinding,installationId,kind,vmId");
  if(Text(owner,"kind",64)!="customer-windows-local-guest-owner-v1")throw new UnauthorizedAccessException();
  string sid=Text(owner,"guestSid",190);new SecurityIdentifier(sid);Guid parsed;
  if(!System.Text.RegularExpressions.Regex.IsMatch(Text(owner,"hostBinding",128),"^customer-windows:[a-f0-9]{64}$")||Text(owner,"vmId",64)!="aglit-"+Text(owner,"guestHardwareId",36))throw new InvalidDataException();
  foreach(string field in new[]{"guestHardwareId","installationId","enrollmentRevision"})if(!Guid.TryParseExact(Text(owner,field,36),"D",out parsed))throw new InvalidDataException();
  using(var key=Microsoft.Win32.Registry.LocalMachine.OpenSubKey("SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\ProfileList\\"+sid)){
   if(key==null||!String.Equals(profile,Path.Combine(Environment.ExpandEnvironmentVariables((string)key.GetValue("ProfileImagePath")),"AppData","Local","Aglit Customer Guest","profile"),StringComparison.OrdinalIgnoreCase))throw new UnauthorizedAccessException();
  }
  Private(Path.GetDirectoryName(profile),sid,true);Private(profile,sid,true);Private(Path.Combine(profile,"native-local-owner.json"),sid,false);
  if(machine){
   using(var query=new ManagementObjectSearcher("SELECT Model,Manufacturer FROM Win32_ComputerSystem"))using(var rows=query.Get()){
    bool valid=false;foreach(ManagementObject row in rows)valid=(string)row["Model"]=="VirtualBox"||((string)row["Model"]=="Virtual Machine"&&(string)row["Manufacturer"]=="Microsoft Corporation");if(!valid)throw new UnauthorizedAccessException();
   }
   using(var query=new ManagementObjectSearcher("SELECT UUID FROM Win32_ComputerSystemProduct"))using(var rows=query.Get()){
    bool valid=false;foreach(ManagementObject row in rows)valid=String.Equals((string)row["UUID"],Text(owner,"guestHardwareId",36),StringComparison.OrdinalIgnoreCase);if(!valid)throw new UnauthorizedAccessException();
   }
  }
  return owner;
 }
 sealed class RuntimeOwner { public string Sid,Hardware,Sha256; }
 static RuntimeOwner Owner(string profile,bool machine){
  if(File.Exists(Path.Combine(profile,"native-local-owner.json"))){
   var guest=GuestOwner(profile,machine);return new RuntimeOwner{Sid=Text(guest,"guestSid",190),Hardware=Text(guest,"guestHardwareId",36),Sha256=DigestFile(Path.Combine(profile,"native-local-owner.json"))};
  }
  Canonical(profile);string root=Path.GetDirectoryName(profile),file=Path.Combine(root,"installation.json");Canonical(file);
  if(new FileInfo(file).Length>65536)throw new InvalidDataException();
  string sid=Directory.GetAccessControl(root).GetOwner(typeof(SecurityIdentifier)).Value;new SecurityIdentifier(sid);
  Private(root,sid,true);Private(profile,sid,true,false);Private(file,sid,false,false);
  var install=Object(File.ReadAllText(file));string kind=Text(install,"kind",64),environment=install.ContainsKey("environment")?Text(install,"environment",16):"production";
  if(kind!="aglit-computer-use-installation-v1"&&kind!="aglit-computer-use-development-v1")throw new UnauthorizedAccessException();
  string rootName=environment=="production"?"Aglit Computer Use":environment=="dev"?"Aglit Computer Use (Dev)":environment=="staging"?"Aglit Computer Use (Staging)":null;
  string profileName=environment=="production"?"profile":environment=="dev"?"Aglit AI (Dev)":"Aglit AI (Staging)";
  if(rootName==null||!String.Equals(Path.GetFileName(root),rootName,StringComparison.Ordinal)||!String.Equals(profile,Path.Combine(root,profileName),StringComparison.OrdinalIgnoreCase)||
     !String.Equals(Text(install,"root",1024),root,StringComparison.OrdinalIgnoreCase)||!String.Equals(Text(install,"profile",1024),profile,StringComparison.OrdinalIgnoreCase)||install.ContainsKey("miniComputerOwnerSha256"))throw new UnauthorizedAccessException();
  using(var key=Microsoft.Win32.Registry.LocalMachine.OpenSubKey("SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\ProfileList\\"+sid)){
   if(key==null)throw new UnauthorizedAccessException();string home=Environment.ExpandEnvironmentVariables((string)key.GetValue("ProfileImagePath"));
   if(!root.StartsWith(home.TrimEnd('\\')+"\\",StringComparison.OrdinalIgnoreCase))throw new UnauthorizedAccessException();
  }
  string application=Text(install,"executable",2048);
  string sha=Text(install,kind=="aglit-computer-use-installation-v1"&&install.ContainsKey("executableSha256")?"executableSha256":"sha256",64);
  Canonical(application);
  if(!System.Text.RegularExpressions.Regex.IsMatch(sha,"^[a-f0-9]{64}$")||(machine&&DigestFile(application)!=sha)||
     (kind=="aglit-computer-use-installation-v1"&&!application.StartsWith(root+"\\",StringComparison.OrdinalIgnoreCase)))throw new UnauthorizedAccessException();
  string hardware=null;using(var query=new ManagementObjectSearcher("SELECT UUID FROM Win32_ComputerSystemProduct"))using(var rows=query.Get())foreach(ManagementObject row in rows)hardware=(string)row["UUID"];
  Guid parsed;if(!Guid.TryParseExact(hardware,"D",out parsed)||parsed==Guid.Empty)throw new UnauthorizedAccessException();hardware=parsed.ToString("D");
  // Bind the administrator grant to stable installation identity. A normal
  // runtime update may change executable bytes without moving this grant.
  string fingerprint=Hash(Encoding.UTF8.GetBytes(kind+"\n"+root.ToLowerInvariant()+"\n"+profile.ToLowerInvariant()+"\n"+sid+"\n"+hardware));
  return new RuntimeOwner{Sid=sid,Hardware=hardware,Sha256=fingerprint};
 }
 static Dictionary<string,object> RuntimeRecord(string file,bool client,bool currentSource=true){
  Canonical(file);if(new FileInfo(file).Length>16384)throw new InvalidDataException();
  var value=Object(File.ReadAllText(file));Closed(value,RuntimeFields);
  if(Text(value,"kind",64)!=RuntimeKind||!(value["version"] is int)||(int)value["version"]!=1||(currentSource&&Text(value,"sourceSha256",64)!=PromptBuild.SourceSha256))throw new InvalidDataException();
  Guid id;if(!Guid.TryParseExact(Text(value,"id",36),"D",out id))throw new InvalidDataException();
  foreach(string field in new[]{"key","sha256","ownerSha256","sourceSha256"})if(!System.Text.RegularExpressions.Regex.IsMatch(Text(value,field,64),"^[a-f0-9]{64}$"))throw new InvalidDataException();
  string sid=Text(value,"sid",190),profile=Text(value,"profile",1024),exe=Text(value,"executable",1024);
  if(!String.Equals(exe,Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData),"AglitSystemPromptRuntime-"+id.ToString("D"),"PromptBroker.exe"),StringComparison.OrdinalIgnoreCase))throw new UnauthorizedAccessException();
  if(client){
   if(WindowsIdentity.GetCurrent().User.Value!=sid)throw new UnauthorizedAccessException();
  }
  if(String.Equals(file,ReceiptPath(profile),StringComparison.OrdinalIgnoreCase))Private(file,sid,false);else Protected(file,sid);
  var owner=Owner(profile,false);
  if(owner.Sid!=sid||!String.Equals(owner.Hardware,Text(value,"hardware",36),StringComparison.OrdinalIgnoreCase)||owner.Sha256!=Text(value,"ownerSha256",64))throw new UnauthorizedAccessException();
  Protected(exe,sid);if(DigestFile(exe)!=Text(value,"sha256",64))throw new UnauthorizedAccessException();
  return value;
 }
 static void WritePrivateReceipt(string file,string sid,string json){
  var acl=new FileSecurity();acl.SetOwner(new SecurityIdentifier(sid));acl.SetAccessRuleProtection(true,false);
  foreach(var who in new[]{new SecurityIdentifier(sid),SystemSid})acl.AddAccessRule(new FileSystemAccessRule(who,FileSystemRights.FullControl,AccessControlType.Allow));
  using(var stream=new FileStream(file,FileMode.CreateNew,FileSystemRights.FullControl,FileShare.None,4096,FileOptions.WriteThrough,acl)){var bytes=Encoding.UTF8.GetBytes(json);stream.Write(bytes,0,bytes.Length);stream.Flush(true);}
 }
 sealed class ProfileLease:IDisposable {
  readonly List<Microsoft.Win32.SafeHandles.SafeFileHandle> handles=new List<Microsoft.Win32.SafeHandles.SafeFileHandle>();
  public ProfileLease(string profile){
   try{var chain=new List<string>();for(string at=profile;!String.IsNullOrEmpty(at);at=Path.GetDirectoryName(at))chain.Add(at);chain.Reverse();
    foreach(string at in chain){var handle=OpenDirectory(at,0x20080,1,IntPtr.Zero,3,0x02200000,IntPtr.Zero);if(handle.IsInvalid){handle.Dispose();throw new IOException();}handles.Add(handle);Canonical(at);}
   }catch{Dispose();throw;}
  }
  public void Dispose(){foreach(var handle in handles)handle.Dispose();handles.Clear();}
 }
 static int InstallRuntime(string profile,string expectedHash){using(var lease=new ProfileLease(profile))return InstallRuntimeHeld(profile,expectedHash);}
 static int InstallRuntimeHeld(string profile,string expectedHash){
  InstallStage=120;
  if(!new WindowsPrincipal(WindowsIdentity.GetCurrent()).IsInRole(WindowsBuiltInRole.Administrator)||!Equal(DigestFile(Exe),expectedHash))throw new UnauthorizedAccessException();
  var owner=Owner(profile,true);string sid=owner.Sid,receipt=ReceiptPath(profile);
  dynamic scheduler=Activator.CreateInstance(Type.GetTypeFromProgID("Schedule.Service"));scheduler.Connect();dynamic tasks=scheduler.GetFolder("\\");
  Dictionary<string,object> previous=null;dynamic previousTask=null;bool retired=false;
  if(File.Exists(receipt)){
   previous=RuntimeRecord(receipt,false,false);previousTask=tasks.GetTask("AglitSystemPromptRuntime-"+Text(previous,"id",36));CheckRuntimeTask(previousTask,Text(previous,"executable",1024));
   string originalConfig=Path.Combine(Path.GetDirectoryName(Text(previous,"executable",1024)),"runtime.json");Protected(originalConfig,sid);var saved=Object(File.ReadAllText(originalConfig));Closed(saved,RuntimeFields);
   foreach(string field in previous.Keys)if(Convert.ToString(previous[field])!=Convert.ToString(saved[field]))throw new UnauthorizedAccessException();
   if(Text(previous,"sourceSha256",64)==PromptBuild.SourceSha256&&Text(previous,"sha256",64)==expectedHash){if(previousTask.State!=4)previousTask.Run(null);return 0;}
   // A serialized, authenticated administrative retirement waits behind any
   // existing action. Never terminate a worker in the middle of a response.
   if(previousTask.State==4)RetireRuntime(previous);
   var settling=Stopwatch.StartNew();while(previousTask.State==4&&settling.ElapsedMilliseconds<5000)System.Threading.Thread.Sleep(100);
   if(previousTask.State==4)throw new IOException();retired=true;
  }
  InstallStage=121;
  string id=Guid.NewGuid().ToString("D"),folder=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData),"AglitSystemPromptRuntime-"+id);
  Canonical(Path.GetDirectoryName(folder));if(Directory.Exists(folder)||File.Exists(folder))throw new IOException();
  var security=new DirectorySecurity();security.SetOwner(AdminSid);security.SetAccessRuleProtection(true,false);
  foreach(var who in new[]{AdminSid,SystemSid})security.AddAccessRule(new FileSystemAccessRule(who,FileSystemRights.FullControl,InheritanceFlags.ContainerInherit|InheritanceFlags.ObjectInherit,PropagationFlags.None,AccessControlType.Allow));
  security.AddAccessRule(new FileSystemAccessRule(new SecurityIdentifier(sid),FileSystemRights.ReadAndExecute,InheritanceFlags.ContainerInherit|InheritanceFlags.ObjectInherit,PropagationFlags.None,AccessControlType.Allow));
  Directory.CreateDirectory(folder,security);
  string installed=Path.Combine(folder,"PromptBroker.exe"),config=Path.Combine(folder,"runtime.json");bool registeredTask=false,committed=false;
  try{
   using(var source=File.Open(Exe,FileMode.Open,FileAccess.Read,FileShare.Read))using(var target=File.Open(installed,FileMode.CreateNew,FileAccess.Write,FileShare.None))source.CopyTo(target);
   var installedAcl=File.GetAccessControl(installed);installedAcl.SetOwner(AdminSid);File.SetAccessControl(installed,installedAcl);
   if(DigestFile(installed)!=expectedHash)throw new IOException();
   var keyBytes=new byte[32];using(var rng=RandomNumberGenerator.Create())rng.GetBytes(keyBytes);
   var value=new Dictionary<string,object>{{"kind",RuntimeKind},{"version",1},{"id",id},{"key",BitConverter.ToString(keyBytes).Replace("-","").ToLowerInvariant()},{"sid",sid},{"profile",profile},{"hardware",owner.Hardware},{"ownerSha256",owner.Sha256},{"sourceSha256",PromptBuild.SourceSha256},{"sha256",expectedHash},{"executable",installed}};Array.Clear(keyBytes,0,keyBytes.Length);
   var configAcl=new FileSecurity();configAcl.SetOwner(AdminSid);configAcl.SetAccessRuleProtection(true,false);foreach(var who in new[]{AdminSid,SystemSid})configAcl.AddAccessRule(new FileSystemAccessRule(who,FileSystemRights.FullControl,AccessControlType.Allow));
   using(var stream=new FileStream(config,FileMode.CreateNew,FileSystemRights.FullControl,FileShare.None,4096,FileOptions.WriteThrough,configAcl)){var bytes=Encoding.UTF8.GetBytes(Json.Serialize(value));stream.Write(bytes,0,bytes.Length);stream.Flush(true);}
   InstallStage=122;dynamic definition=scheduler.NewTask(0);definition.RegistrationInfo.Description="Aglit original installation system-prompt broker. Only authenticated, revalidated UAC consent actions are supported.";
   definition.Principal.UserId="SYSTEM";definition.Principal.LogonType=5;definition.Principal.RunLevel=1;
   definition.Settings.ExecutionTimeLimit="PT0S";definition.Settings.Priority=4;definition.Settings.StartWhenAvailable=true;definition.Settings.DisallowStartIfOnBatteries=false;definition.Settings.StopIfGoingOnBatteries=false;
   definition.Settings.RestartCount=3;definition.Settings.RestartInterval="PT1M";
   dynamic trigger=definition.Triggers.Create(8);trigger.Enabled=true;
   dynamic action=definition.Actions.Create(0);action.Path=installed;action.Arguments="--runtime";action.WorkingDirectory=folder;
   string taskAcl="D:P(A;;FA;;;SY)(A;;FA;;;BA)(A;;GRGX;;;"+sid+")";
   dynamic task=tasks.RegisterTaskDefinition("AglitSystemPromptRuntime-"+id,definition,2,"SYSTEM",null,5,taskAcl);registeredTask=true;task.Run(null);
   InstallStage=123;bool ready=false;var timer=Stopwatch.StartNew();
   while(timer.ElapsedMilliseconds<12000){if(File.Exists(Path.Combine(folder,"ready.json"))&&task.State==4){ready=true;break;}System.Threading.Thread.Sleep(100);}
   if(!ready)throw new IOException();
   string incoming=receipt+"."+Guid.NewGuid().ToString("N")+".new";WritePrivateReceipt(incoming,sid,Json.Serialize(value));
   if(!MoveFileEx(incoming,receipt,9))throw new System.ComponentModel.Win32Exception(System.Runtime.InteropServices.Marshal.GetLastWin32Error());
   committed=true;if(previous!=null)tasks.DeleteTask("AglitSystemPromptRuntime-"+Text(previous,"id",36),0);return 0;
  }finally{
   // A committed installation intentionally survives app exit and machine boot.
   if(!committed&&registeredTask){try{dynamic task=tasks.GetTask("AglitSystemPromptRuntime-"+id);task.Stop(0);}catch{}try{tasks.DeleteTask("AglitSystemPromptRuntime-"+id,0);}catch{}}
   if(!committed&&retired&&previousTask!=null)try{previousTask.Run(null);}catch{}
  }
 }
 static int Runtime(){
  if(!WindowsIdentity.GetCurrent().IsSystem)throw new UnauthorizedAccessException();
  var config=RuntimeRecord(Path.Combine(Root,"runtime.json"),false);Owner(Text(config,"profile",1024),true);
  if(!String.Equals(Exe,Text(config,"executable",1024),StringComparison.OrdinalIgnoreCase))throw new UnauthorizedAccessException();
  File.WriteAllText(Path.Combine(Root,"ready.json"),Json.Serialize(new{kind=RuntimeKind,version=1,pid=Process.GetCurrentProcess().Id,sourceSha256=PromptBuild.SourceSha256}));
  var nonces=new Dictionary<string,long>();
  for(;;)using(var pipe=Pipe("aglit-system-prompt-runtime-"+Text(config,"id",36),Text(config,"sid",190))){
   pipe.WaitForConnection();
   try{
    uint pid;if(!GetNamedPipeClientProcessId(pipe.SafePipeHandle,out pid))throw new UnauthorizedAccessException();
    using(var process=Process.GetProcessById((int)pid)){
     bool administrative=false,originalClient=false;
     // WindowsPrincipal must duplicate a primary token for CheckTokenMembership.
     // Query alone makes every non-SYSTEM peer fail with SecurityException.
     IntPtr token;if(!OpenProcessToken(process.Handle,10,out token))throw new UnauthorizedAccessException();
     try{using(var identity=new WindowsIdentity(token)){administrative=identity.IsSystem||new WindowsPrincipal(identity).IsInRole(WindowsBuiltInRole.Administrator);if(identity.User.Value!=Text(config,"sid",190)&&!identity.IsSystem)throw new UnauthorizedAccessException();}}finally{CloseHandle(token);}
     originalClient=process.SessionId>0&&String.Equals(process.MainModule.FileName,Exe,StringComparison.OrdinalIgnoreCase);
     var read=Task.Run(()=>ReadLine(pipe));if(!read.Wait(3000))throw new TimeoutException();var frame=Object(read.Result);Closed(frame,"mac,payload");
     string payload=Text(frame,"payload",50000),key=Text(config,"key",64);if(!Equal(Mac(key,payload),Text(frame,"mac",64)))throw new UnauthorizedAccessException();
     var envelope=Object(payload);Closed(envelope,"issuedAt,nonce,request");string nonce=Text(envelope,"nonce",36);Guid parsed;long now=DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
     foreach(var old in nonces.Where(pair=>now-pair.Value>20000).Select(pair=>pair.Key).ToArray())nonces.Remove(old);
     if(!Guid.TryParseExact(nonce,"D",out parsed)||nonces.ContainsKey(nonce)||nonces.Count>=1024||Math.Abs(now-Convert.ToInt64(envelope["issuedAt"]))>10000)throw new UnauthorizedAccessException();nonces.Add(nonce,now);
     if(Owner(Text(config,"profile",1024),false).Sha256!=Text(config,"ownerSha256",64))throw new UnauthorizedAccessException();
     var request=(Dictionary<string,object>)envelope["request"];object result;
     if(Text(request,"operation",16)=="retire"){
      Closed(request,"operation");if(!administrative)throw new UnauthorizedAccessException();string done=Json.Serialize(new{status="retiring"});WriteLine(pipe,Json.Serialize(new{payload=done,mac=Mac(key,nonce+"\n"+done)}));return 0;
     }
     if(!originalClient)throw new UnauthorizedAccessException();
     if(Text(request,"operation",16)=="health"){Closed(request,"operation");result=new{status="ready",version=1,sourceSha256=PromptBuild.SourceSha256};}
     else{
      Validate(request);var plan=new Dictionary<string,object>{{"ownerPid",(int)pid},{"birth",process.StartTime.ToUniversalTime().ToFileTimeUtc().ToString()},{"session",process.SessionId},{"sid",config["sid"]}};
      try{result=Native(plan,Json.Serialize(request));}catch{result=Failure("native_helper_unavailable");}
     }
     string output=Json.Serialize(result);WriteLine(pipe,Json.Serialize(new{payload=output,mac=Mac(key,nonce+"\n"+output)}));
    }
   }catch{/* No raw errors, capabilities or credentials leave the native endpoint. */}
  }
 }
 static int RuntimeClient(string profile=null){
  if(Process.GetCurrentProcess().SessionId<=0)throw new UnauthorizedAccessException();
  var config=RuntimeRecord(ReceiptPath(profile??CurrentProfile),true);
  if(!String.Equals(Exe,Text(config,"executable",1024),StringComparison.OrdinalIgnoreCase))throw new UnauthorizedAccessException();
  dynamic scheduler=Activator.CreateInstance(Type.GetTypeFromProgID("Schedule.Service"));scheduler.Connect();dynamic registered=scheduler.GetFolder("\\").GetTask("AglitSystemPromptRuntime-"+Text(config,"id",36));CheckRuntimeTask(registered,Exe);if(registered.State!=4)registered.Run(null);
  var input=new StringBuilder();for(int c;(c=Console.In.Read())>=0;){if(input.Length>=50000)throw new InvalidDataException();input.Append((char)c);}
  var request=Object(input.ToString());if(Text(request,"operation",16)=="health")Closed(request,"operation");else Validate(request);
  string nonce=Guid.NewGuid().ToString("D"),key=Text(config,"key",64),payload=Json.Serialize(new{issuedAt=DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),nonce=nonce,request=request});
  using(var pipe=new NamedPipeClientStream(".","aglit-system-prompt-runtime-"+Text(config,"id",36),PipeAccessRights.ReadWrite|PipeAccessRights.ReadPermissions|PipeAccessRights.Synchronize,PipeOptions.None,TokenImpersonationLevel.Identification,HandleInheritability.None)){
   pipe.Connect(3000);uint pid;if(!GetNamedPipeServerProcessId(pipe.SafePipeHandle,out pid))throw new UnauthorizedAccessException();
   using(var process=Process.GetProcessById((int)pid)){
    // A limited client cannot open a SYSTEM process token. The kernel pipe
    // object's owner is independently readable and cannot be assigned SYSTEM
    // by an unprivileged impersonator.
    IntPtr owner,group,dacl,sacl,descriptor;
    if(GetSecurityInfo(pipe.SafePipeHandle.DangerousGetHandle(),6,1,out owner,out group,out dacl,out sacl,out descriptor)!=0)throw new UnauthorizedAccessException();
    try{if(new SecurityIdentifier(owner).Value!=SystemSid.Value||process.SessionId!=0)throw new UnauthorizedAccessException();}finally{LocalFree(descriptor);}
    WriteLine(pipe,Json.Serialize(new{payload=payload,mac=Mac(key,payload)}));
    var read=Task.Run(()=>ReadLine(pipe));if(!read.Wait(18000))throw new TimeoutException();var frame=Object(read.Result);Closed(frame,"mac,payload");string output=Text(frame,"payload",50000);
    if(!Equal(Mac(key,nonce+"\n"+output),Text(frame,"mac",64)))throw new UnauthorizedAccessException();Console.Write(output);return 0;
   }
  }
 }
 [System.Runtime.InteropServices.DllImport("advapi32.dll",SetLastError=true)]static extern uint GetSecurityInfo(IntPtr handle,int kind,uint information,out IntPtr owner,out IntPtr group,out IntPtr dacl,out IntPtr sacl,out IntPtr descriptor);
 [System.Runtime.InteropServices.DllImport("kernel32.dll")]static extern IntPtr LocalFree(IntPtr memory);
 [System.Runtime.InteropServices.DllImport("kernel32.dll",CharSet=System.Runtime.InteropServices.CharSet.Unicode,SetLastError=true)]static extern bool MoveFileEx(string source,string destination,uint flags);
 [System.Runtime.InteropServices.DllImport("kernel32.dll",EntryPoint="CreateFileW",CharSet=System.Runtime.InteropServices.CharSet.Unicode,SetLastError=true)]static extern Microsoft.Win32.SafeHandles.SafeFileHandle OpenDirectory(string name,uint access,uint share,IntPtr security,uint creation,uint flags,IntPtr template);
 static void CheckRuntimeTask(dynamic task,string executable){
  string user=task.Definition.Principal.UserId;var sid=user.StartsWith("S-1-")?new SecurityIdentifier(user):(SecurityIdentifier)new NTAccount(user).Translate(typeof(SecurityIdentifier));
  if(!task.Enabled||task.Definition.Actions.Count!=1||!String.Equals((string)task.Definition.Actions.Item(1).Path,executable,StringComparison.OrdinalIgnoreCase)||(string)task.Definition.Actions.Item(1).Arguments!="--runtime"||sid.Value!=SystemSid.Value)throw new UnauthorizedAccessException();
 }
 static void RetireRuntime(Dictionary<string,object> config){
  using(var pipe=new NamedPipeClientStream(".","aglit-system-prompt-runtime-"+Text(config,"id",36),PipeAccessRights.ReadWrite|PipeAccessRights.ReadPermissions|PipeAccessRights.Synchronize,PipeOptions.None,TokenImpersonationLevel.Identification,HandleInheritability.None)){
   pipe.Connect(20000);IntPtr owner,group,dacl,sacl,descriptor;if(GetSecurityInfo(pipe.SafePipeHandle.DangerousGetHandle(),6,1,out owner,out group,out dacl,out sacl,out descriptor)!=0)throw new UnauthorizedAccessException();
   try{if(new SecurityIdentifier(owner).Value!=SystemSid.Value)throw new UnauthorizedAccessException();}finally{LocalFree(descriptor);}
   string key=Text(config,"key",64),nonce=Guid.NewGuid().ToString("D"),payload=Json.Serialize(new{issuedAt=DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),nonce=nonce,request=new{operation="retire"}});
   WriteLine(pipe,Json.Serialize(new{payload=payload,mac=Mac(key,payload)}));var read=Task.Run(()=>ReadLine(pipe));if(!read.Wait(5000))throw new TimeoutException();var frame=Object(read.Result);Closed(frame,"mac,payload");string output=Text(frame,"payload",50000);
   if(!Equal(Mac(key,nonce+"\n"+output),Text(frame,"mac",64)))throw new UnauthorizedAccessException();var result=Object(output);Closed(result,"status");if(Text(result,"status",16)!="retiring")throw new UnauthorizedAccessException();
  }
 }
}
