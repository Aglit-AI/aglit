using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Management;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using Microsoft.Win32.SafeHandles;

// This template contains no credential. Only the public descriptor hash is replaced.
public static class AglitWindowsHostAskpass {
  const string DescriptorHash = "__AGLIT_DESCRIPTOR_SHA256__";
  [StructLayout(LayoutKind.Sequential)] struct SECURITY_ATTRIBUTES { public int length;public IntPtr descriptor;[MarshalAs(UnmanagedType.Bool)]public bool inherit; }
  [StructLayout(LayoutKind.Sequential,CharSet=CharSet.Unicode)] struct STARTUPINFO { public int size;public string reserved,desktop,title;public int x,y,width,height,xCount,yCount,fill,flags;public short show,reservedSize;public IntPtr reservedBytes,input,output,error; }
  [StructLayout(LayoutKind.Sequential)] struct STARTUPINFOEX { public STARTUPINFO startup;public IntPtr attributes; }
  [StructLayout(LayoutKind.Sequential)] struct PROCESS_INFORMATION {public IntPtr process,thread;public uint pid,tid;}
  [StructLayout(LayoutKind.Sequential)] struct BASIC_LIMIT { public long processTime,jobTime;public uint flags;public UIntPtr min,max;public uint active;public UIntPtr affinity;public uint priority,scheduling; }
  [StructLayout(LayoutKind.Sequential)] struct IO_COUNTERS {public ulong readOperations,writeOperations,otherOperations,readBytes,writeBytes,otherBytes;}
  [StructLayout(LayoutKind.Sequential)] struct EXTENDED_LIMIT {public BASIC_LIMIT basic;public IO_COUNTERS io;public UIntPtr processMemory,jobMemory,peakProcessMemory,peakJobMemory;}
  [StructLayout(LayoutKind.Sequential)] struct ACCOUNTING {public long user,kernel,periodUser,periodKernel;public uint faults,total,active,terminated;}
  [StructLayout(LayoutKind.Sequential,Pack=4)] struct FILE_INFORMATION {public uint attributes;public long creation,access,write;public uint volume,sizeHigh,sizeLow,links,indexHigh,indexLow;}
  [DllImport("kernel32.dll",SetLastError=true)] static extern IntPtr CreateJobObject(IntPtr attributes,string name);
  [DllImport("kernel32.dll",SetLastError=true)] static extern bool SetInformationJobObject(IntPtr job,int type,ref EXTENDED_LIMIT value,int length);
  [DllImport("kernel32.dll",SetLastError=true)] static extern bool QueryInformationJobObject(IntPtr job,int type,out ACCOUNTING value,int length,IntPtr returned);
  [DllImport("kernel32.dll",SetLastError=true)] static extern bool AssignProcessToJobObject(IntPtr job,IntPtr process);
  [DllImport("kernel32.dll",SetLastError=true)] static extern bool TerminateJobObject(IntPtr job,uint code);
  [DllImport("kernel32.dll",SetLastError=true)] static extern bool CreatePipe(out IntPtr read,out IntPtr write,ref SECURITY_ATTRIBUTES attributes,int size);
  [DllImport("kernel32.dll",SetLastError=true)] static extern bool SetHandleInformation(IntPtr handle,uint mask,uint flags);
  [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern IntPtr CreateFile(string path,uint access,uint share,IntPtr security,uint mode,uint flags,IntPtr template);
  [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern uint GetFinalPathNameByHandle(IntPtr file,StringBuilder path,uint length,uint flags);
  [DllImport("kernel32.dll",SetLastError=true)] static extern bool GetFileInformationByHandle(IntPtr file,out FILE_INFORMATION info);
  [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern bool CreateProcess(string image,StringBuilder command,IntPtr processAttributes,IntPtr threadAttributes,bool inherit,uint flags,IntPtr environment,string directory,ref STARTUPINFOEX startup,out PROCESS_INFORMATION process);
  [DllImport("kernel32.dll",SetLastError=true)] static extern bool InitializeProcThreadAttributeList(IntPtr attributes,int count,int flags,ref IntPtr size);
  [DllImport("kernel32.dll",SetLastError=true)] static extern bool UpdateProcThreadAttribute(IntPtr attributes,uint flags,IntPtr attribute,IntPtr value,IntPtr length,IntPtr previous,IntPtr returned);
  [DllImport("kernel32.dll")] static extern void DeleteProcThreadAttributeList(IntPtr attributes);
  [DllImport("kernel32.dll",SetLastError=true)] static extern uint ResumeThread(IntPtr thread);
  [DllImport("kernel32.dll",SetLastError=true)] static extern bool TerminateProcess(IntPtr process,uint code);
  [DllImport("kernel32.dll",SetLastError=true)] static extern uint WaitForSingleObject(IntPtr handle,uint milliseconds);
  [DllImport("kernel32.dll",SetLastError=true)] static extern bool GetExitCodeProcess(IntPtr process,out uint code);
  [DllImport("kernel32.dll", SetLastError=true)] static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool GetProcessTimes(IntPtr handle, out long birth, out long exit, out long kernel, out long user);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern bool QueryFullProcessImageName(IntPtr handle, int flags, StringBuilder path, ref int size);
  [DllImport("advapi32.dll", SetLastError=true)] static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);
  [DllImport("kernel32.dll")] static extern IntPtr GetStdHandle(int number);
  [DllImport("kernel32.dll")] static extern uint GetFileType(IntPtr handle);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool GetNamedPipeClientProcessId(IntPtr handle, out uint pid);
  [DllImport("shell32.dll", CharSet=CharSet.Unicode)] static extern IntPtr CommandLineToArgvW(string command, out int count);
  [DllImport("kernel32.dll")] static extern IntPtr LocalFree(IntPtr handle);
  static void Need(bool value) { if (!value) throw new InvalidOperationException(); }
  static string Sha(byte[] bytes) { using (var h=SHA256.Create()) return BitConverter.ToString(h.ComputeHash(bytes)).Replace("-", "").ToLowerInvariant(); }
  static byte[] Read(string file, int maximum) {
    Need((File.GetAttributes(file)&FileAttributes.ReparsePoint)==0);
    using(var s=new FileStream(file,FileMode.Open,FileAccess.Read,FileShare.Read)) {
      Need(s.Length>0&&s.Length<=maximum); var b=new byte[(int)s.Length]; int at=0,n;
      while(at<b.Length&&(n=s.Read(b,at,b.Length-at))>0)at+=n;
      Need(at==b.Length&&s.ReadByte()==-1);return b;
    }
  }
  // Native no-delete directory holds prevent ancestor replacement; read-only
  // FileShare.Read holds deny writes/deletion on each exact input until closure.
  sealed class Custody:IDisposable {
    readonly List<IntPtr> directories=new List<IntPtr>();readonly List<FileStream> files=new List<FileStream>();
    readonly HashSet<string> seen=new HashSet<string>(StringComparer.OrdinalIgnoreCase);
    public void Hold(string file,int maximum,string digest) {
      Need(Path.IsPathRooted(file)&&Path.GetFullPath(file)==file);
      var ancestors=new Stack<string>();for(string d=Path.GetDirectoryName(file);!String.IsNullOrEmpty(d);d=Path.GetDirectoryName(d))ancestors.Push(d);
      foreach(string d in ancestors)if(seen.Add(d)){
        Need((File.GetAttributes(d)&FileAttributes.ReparsePoint)==0);IntPtr h=CreateFile(d,0x81,3,IntPtr.Zero,3,0x02000000|0x00200000,IntPtr.Zero);Need(h!=new IntPtr(-1));directories.Add(h);SamePath(h,d);
      }
      Need((File.GetAttributes(file)&(FileAttributes.Directory|FileAttributes.ReparsePoint))==0);
      var stream=new FileStream(file,FileMode.Open,FileAccess.Read,FileShare.Read);files.Add(stream);SamePath(stream.SafeFileHandle.DangerousGetHandle(),file);
      Need(stream.Length>0&&stream.Length<=maximum);using(var hash=SHA256.Create())Need(BitConverter.ToString(hash.ComputeHash(stream)).Replace("-","").ToLowerInvariant()==digest);stream.Position=0;
    }
    static void SamePath(IntPtr handle,string expected){FILE_INFORMATION info;Need(GetFileInformationByHandle(handle,out info)&&(info.attributes&0x400)==0);var b=new StringBuilder(32768);uint n=GetFinalPathNameByHandle(handle,b,(uint)b.Capacity,0);Need(n>0&&n<b.Capacity&&String.Equals(b.ToString(),"\\\\?\\"+expected,StringComparison.OrdinalIgnoreCase));}
    public void Dispose(){foreach(var f in files)f.Dispose();foreach(var d in directories)CloseHandle(d);}
  }
  sealed class OwnedCommand:IDisposable {
    IntPtr job,process,thread;FileStream output,error;public readonly uint Pid;
    Task<byte[]> stdout,stderr;bool closed;
    public OwnedCommand(string image,string[] arguments,string directory,IDictionary<string,string> environment,int maxOutput,int maxError){
      IntPtr outRead=IntPtr.Zero,outWrite=IntPtr.Zero,errRead=IntPtr.Zero,errWrite=IntPtr.Zero,input=IntPtr.Zero,attributes=IntPtr.Zero,handles=IntPtr.Zero,block=IntPtr.Zero;
      try{
        job=CreateJobObject(IntPtr.Zero,null);Need(job!=IntPtr.Zero);var limit=new EXTENDED_LIMIT();limit.basic.flags=0x2000;Need(SetInformationJobObject(job,9,ref limit,Marshal.SizeOf(typeof(EXTENDED_LIMIT))));
        var security=new SECURITY_ATTRIBUTES{length=Marshal.SizeOf(typeof(SECURITY_ATTRIBUTES)),inherit=true};Need(CreatePipe(out outRead,out outWrite,ref security,0)&&CreatePipe(out errRead,out errWrite,ref security,0));Need(SetHandleInformation(outRead,1,0)&&SetHandleInformation(errRead,1,0));
        input=CreateFile("NUL",0x80000000,3,IntPtr.Zero,3,0,IntPtr.Zero);Need(input!=new IntPtr(-1)&&SetHandleInformation(input,1,1));
        IntPtr size=IntPtr.Zero;InitializeProcThreadAttributeList(IntPtr.Zero,1,0,ref size);Need(size.ToInt64()>0&&size.ToInt64()<=65536);attributes=Marshal.AllocHGlobal(size);Need(InitializeProcThreadAttributeList(attributes,1,0,ref size));
        handles=Marshal.AllocHGlobal(IntPtr.Size*3);Marshal.WriteIntPtr(handles,0,input);Marshal.WriteIntPtr(handles,IntPtr.Size,outWrite);Marshal.WriteIntPtr(handles,IntPtr.Size*2,errWrite);Need(UpdateProcThreadAttribute(attributes,0,new IntPtr(0x20002),handles,new IntPtr(IntPtr.Size*3),IntPtr.Zero,IntPtr.Zero));
        var env=new SortedDictionary<string,string>(StringComparer.OrdinalIgnoreCase);foreach(System.Collections.DictionaryEntry e in Environment.GetEnvironmentVariables())if(!((string)e.Key).StartsWith("GIT_",StringComparison.OrdinalIgnoreCase)&&!((string)e.Key).StartsWith("SSH_ASKPASS",StringComparison.OrdinalIgnoreCase)&&(string)e.Key!="SSH_AUTH_SOCK")env[(string)e.Key]=(string)e.Value;
        foreach(var e in environment)env[e.Key]=e.Value;block=Marshal.StringToHGlobalUni(String.Join("\0",env.Select(e=>e.Key+"="+e.Value))+"\0\0");
        var start=new STARTUPINFOEX();start.startup.size=Marshal.SizeOf(typeof(STARTUPINFOEX));start.startup.flags=0x100;start.startup.input=input;start.startup.output=outWrite;start.startup.error=errWrite;start.attributes=attributes;
        PROCESS_INFORMATION child;Need(CreateProcess(image,new StringBuilder(String.Join(" ",new[]{image}.Concat(arguments).Select(Quote))),IntPtr.Zero,IntPtr.Zero,true,0x4|0x8000000|0x400|0x80000,block,directory,ref start,out child));process=child.process;thread=child.thread;Pid=child.pid;
        // The original thread cannot spawn askpass before membership succeeds.
        Need(AssignProcessToJobObject(job,process));output=new FileStream(new SafeFileHandle(outRead,true),FileAccess.Read);outRead=IntPtr.Zero;error=new FileStream(new SafeFileHandle(errRead,true),FileAccess.Read);errRead=IntPtr.Zero;
        Need(ResumeThread(thread)!=UInt32.MaxValue);stdout=Task.Run(()=>Output(output,maxOutput));stderr=Task.Run(()=>Output(error,maxError));
      }catch{Dispose();throw;}finally{
        foreach(var h in new[]{outRead,outWrite,errRead,errWrite,input})if(h!=IntPtr.Zero&&h!=new IntPtr(-1))CloseHandle(h);
        if(attributes!=IntPtr.Zero){DeleteProcThreadAttributeList(attributes);Marshal.FreeHGlobal(attributes);}if(handles!=IntPtr.Zero)Marshal.FreeHGlobal(handles);if(block!=IntPtr.Zero)Marshal.FreeHGlobal(block);
      }
    }
    public byte[] Wait(int timeout,bool quiet=true,Action parent=null){
      var elapsed=Stopwatch.StartNew();while(WaitForSingleObject(process,100)==258){Need(elapsed.ElapsedMilliseconds<timeout&&!(stdout.IsFaulted||stderr.IsFaulted));if(parent!=null)parent();}
      Need(WaitForSingleObject(process,0)==0);uint code;Need(GetExitCodeProcess(process,out code));CloseOwned();Need(stdout.Wait(1000)&&stderr.Wait(1000)&&code==0&&(!quiet||stderr.Result.Length==0));return stdout.Result;
    }
    void CloseOwned(){
      if(closed)return;
      if(process!=IntPtr.Zero&&WaitForSingleObject(process,0)!=0)Need(TerminateProcess(process,1));
      if(job!=IntPtr.Zero){Need(TerminateJobObject(job,1));var elapsed=Stopwatch.StartNew();ACCOUNTING state;do{Need(QueryInformationJobObject(job,1,out state,Marshal.SizeOf(typeof(ACCOUNTING)),IntPtr.Zero));if(state.active==0)break;Need(elapsed.ElapsedMilliseconds<5000);Thread.Sleep(10);}while(true);}
      if(process!=IntPtr.Zero)Need(WaitForSingleObject(process,5000)==0);closed=true;
    }
    public void Dispose(){try{CloseOwned();}finally{if(thread!=IntPtr.Zero){CloseHandle(thread);thread=IntPtr.Zero;}if(process!=IntPtr.Zero){CloseHandle(process);process=IntPtr.Zero;}if(job!=IntPtr.Zero){CloseHandle(job);job=IntPtr.Zero;}if(output!=null)output.Dispose();if(error!=null)error.Dispose();}}
  }
  static string Text(IDictionary<string,object> d,string key) { Need(d.ContainsKey(key)&&d[key] is string);return (string)d[key]; }
  static string[] Strings(object value) { var a=value as object[];Need(a!=null&&a.All(v=>v is string));return a.Cast<string>().ToArray(); }
  static void PrivateDirectory(string directory,string sid) {
    Need((File.GetAttributes(directory)&FileAttributes.ReparsePoint)==0);
    var acl=Directory.GetAccessControl(directory);Need(acl.AreAccessRulesProtected&&acl.GetOwner(typeof(SecurityIdentifier)).Value==sid);
    var rules=acl.GetAccessRules(true,true,typeof(SecurityIdentifier));Need(rules.Count==2);
    foreach(FileSystemAccessRule rule in rules)Need(rule.AccessControlType==AccessControlType.Allow&&(rule.IdentityReference.Value==sid||rule.IdentityReference.Value=="S-1-5-18")&&(rule.FileSystemRights&FileSystemRights.FullControl)==FileSystemRights.FullControl);
  }
  sealed class NativeProcess:IDisposable {
    public readonly int Pid,Parent;public readonly long Birth;public readonly string Image,Command;readonly IntPtr handle;
    public NativeProcess(int pid,string sid) {
      Pid=pid;handle=OpenProcess(0x1000|0x100000,false,pid);Need(handle!=IntPtr.Zero);
      try {
        long exit,kernel,user,birth;Need(GetProcessTimes(handle,out birth,out exit,out kernel,out user)&&exit==0);Birth=birth;
        var name=new StringBuilder(32768);int size=name.Capacity;Need(QueryFullProcessImageName(handle,0,name,ref size));Image=name.ToString();
        IntPtr token;Need(OpenProcessToken(handle,8,out token));try{using(var identity=new WindowsIdentity(token))Need(identity.User.Value==sid);}finally{CloseHandle(token);}
        using(var query=new ManagementObjectSearcher("SELECT ParentProcessId,CommandLine FROM Win32_Process WHERE ProcessId="+pid)) {
          query.Options.Timeout=TimeSpan.FromSeconds(5);
          using(var rows=query.Get()) {Need(rows.Count==1);foreach(ManagementObject row in rows){using(row){Parent=checked((int)(uint)row["ParentProcessId"]);Command=(string)row["CommandLine"];}}}
        }
        Alive();
      }catch{CloseHandle(handle);throw;}
    }
    public void Alive(){long birth,exit,kernel,user;Need(GetProcessTimes(handle,out birth,out exit,out kernel,out user)&&birth==Birth&&exit==0);}
    public void Dispose(){CloseHandle(handle);}
  }
  static string[] Arguments(string command) {
    int count;IntPtr p=CommandLineToArgvW(command,out count);Need(p!=IntPtr.Zero&&count>0&&count<=128);
    try{var a=new string[count];for(int i=0;i<count;i++)a[i]=Marshal.PtrToStringUni(Marshal.ReadIntPtr(p,i*IntPtr.Size));return a;}finally{LocalFree(p);}
  }
  static void SameArguments(string command,string[] expected) {
    var actual=Arguments(command);Need(actual.Length==expected.Length&&String.Equals(Path.GetFullPath(actual[0]),Path.GetFullPath(expected[0]),StringComparison.OrdinalIgnoreCase));
    for(int i=1;i<actual.Length;i++)Need(actual[i]==expected[i]);
  }
  static string Quote(string s){return "\""+Regex.Replace(s,@"(\\*)\""",m=>m.Groups[1].Value+m.Groups[1].Value+"\\\"")+Regex.Match(s,@"\\*$").Value+"\"";}
  static byte[] Output(Stream stream,int maximum) {
    using(var result=new MemoryStream()){var b=new byte[4096];int n;while((n=stream.Read(b,0,b.Length))>0){Need(result.Length+n<=maximum);result.Write(b,0,n);}return result.ToArray();}
  }
  static byte[] Git(IDictionary<string,object> d,string operation) {
    var git=Text(d,"git");Need(Sha(Read(git,16*1024*1024))==Text(d,"gitSha256"));
    var args=new[]{"--no-optional-locks","--no-replace-objects","-c","core.fsmonitor=false","-C",Text(d,"root")}.Concat(operation.Split(' ')).ToArray();
    var env=new Dictionary<string,string>{{"GIT_NO_LAZY_FETCH","1"},{"GIT_NO_REPLACE_OBJECTS","1"},{"GIT_TERMINAL_PROMPT","0"},{"GCM_INTERACTIVE","never"}};
    using(var child=new OwnedCommand(git,args,Text(d,"root"),env,65536,4096))return child.Wait(5000);
  }
  static byte[] Credential(IDictionary<string,object> d) {
    Need(Encoding.ASCII.GetString(Git(d,"rev-parse HEAD")).Trim()==Text(d,"source"));
    var oid=Text(d,"credentialOid");Need(Regex.IsMatch(oid,"\\A[a-f0-9]{40}\\z"));
    Need(Encoding.ASCII.GetString(Git(d,"rev-parse "+Text(d,"source")+":scripts/vm/windows/README.md")).Trim()==oid);
    Need(Encoding.ASCII.GetString(Git(d,"rev-parse 908ec796c12eb75d039fb2fc3830855a794f1892:scripts/vm/windows/README.md")).Trim()==oid);
    var body=Git(d,"cat-file blob "+oid);
    try{
      Need(Sha(body)==Text(d,"credentialSha256"));
      using(var sha1=SHA1.Create()){var prefix=Encoding.ASCII.GetBytes("blob "+body.Length+"\0");var complete=new byte[prefix.Length+body.Length];Buffer.BlockCopy(prefix,0,complete,0,prefix.Length);Buffer.BlockCopy(body,0,complete,prefix.Length,body.Length);try{Need(BitConverter.ToString(sha1.ComputeHash(complete)).Replace("-","").ToLowerInvariant()==oid);}finally{Array.Clear(complete,0,complete.Length);}}
      Need(Encoding.ASCII.GetString(Git(d,"rev-parse HEAD")).Trim()==Text(d,"source"));
      var rows=Encoding.UTF8.GetString(body).Split('\n').Take(12).Select(line=>Regex.Matches(line,"`([^`]+)`")).Where(matches=>matches.Count==3&&matches[0].Groups[1].Value=="Aglit VM").ToArray();
      Need(rows.Length==1);var value=Encoding.UTF8.GetBytes(rows[0][1].Groups[1].Value);Need(value.Length>0&&value.Length<=512&&!value.Any(b=>b==0||b==10||b==13));return value;
    }finally{Array.Clear(body,0,body.Length);}
  }
  static void Controller(IDictionary<string,object> d,NativeProcess controller){
    Need(controller.Birth.ToString()==Text(d,"controllerBirth")&&String.Equals(controller.Image,Text(d,"controllerImage"),StringComparison.OrdinalIgnoreCase));
    var args=Strings(d["controllerArgs"]);Need(args.Length==8&&String.Equals(args[1],Path.GetFullPath(Path.Combine(Text(d,"root"),"scripts/deploy/verify-package-release-cohort.cjs")),StringComparison.OrdinalIgnoreCase));SameArguments(controller.Command,args);
  }
  static void Head(IDictionary<string,object> d){Need(Encoding.ASCII.GetString(Git(d,"rev-parse HEAD")).Trim()==Text(d,"source"));}
  static void HoldInputs(IDictionary<string,object> d,Custody custody){
    var rows=d["heldFiles"] as object[];Need(rows!=null&&rows.Length==9);var seen=new HashSet<string>(StringComparer.OrdinalIgnoreCase);
    foreach(var item in rows){var row=item as Dictionary<string,object>;Need(row!=null&&row.Count==3&&row.ContainsKey("path")&&row.ContainsKey("sha256")&&row.ContainsKey("maximum")&&row["maximum"] is int);string file=Text(row,"path"),hash=Text(row,"sha256");int maximum=(int)row["maximum"];Need(seen.Add(file)&&maximum>0&&maximum<=128*1024*1024&&Regex.IsMatch(hash,"\\A[a-f0-9]{64}\\z"));custody.Hold(file,maximum,hash);}
    string[] expected={Text(d,"git"),Path.Combine(Text(d,"root"),"scripts/deploy/windows-host-password-transport.cjs"),Path.Combine(Text(d,"root"),"scripts/deploy/windows-host-askpass.cs"),Path.Combine(Text(d,"root"),"scripts/deploy/verify-package-release-cohort.cjs"),Path.Combine(Text(d,"root"),"scripts/deploy/package-windows-password-host-verification.schema.json"),Path.Combine(Text(d,"root"),"packages/pipeline-app/data/managed-device-registry.json"),Text(d,"ssh"),Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile),".ssh/known_hosts"),Text(d,"controllerImage")};
    expected=expected.Select(Path.GetFullPath).ToArray();Need(expected.All(seen.Contains));string known=expected[7].Replace('\\','/');Need(Regex.IsMatch(known,"\\A[A-Za-z]:/[A-Za-z0-9._/-]+\\z"));var sshArgs=Strings(d["sshArgs"]);Need(sshArgs.Contains("UserKnownHostsFile="+known));
  }
  static int Transport(Dictionary<string,object> d,string directory,string sid){
    using(var self=new NativeProcess(Process.GetCurrentProcess().Id,sid))using(var controller=new NativeProcess(Int32.Parse(Text(d,"controllerPid")),sid))using(var custody=new Custody()){
      Controller(d,controller);Need(self.Parent==controller.Pid&&self.Birth>=controller.Birth);SameArguments(self.Command,new[]{typeof(AglitWindowsHostAskpass).Assembly.Location,"--transport"});
      custody.Hold(Path.Combine(directory,"connection.json"),65536,DescriptorHash);custody.Hold(typeof(AglitWindowsHostAskpass).Assembly.Location,1024*1024,Sha(Read(typeof(AglitWindowsHostAskpass).Assembly.Location,1024*1024)));HoldInputs(d,custody);Head(d);
      var args=Strings(d["sshArgs"]);Need(args.Length>2&&args[0]==Text(d,"ssh"));
      using(var child=new OwnedCommand(Text(d,"ssh"),args.Skip(1).ToArray(),Text(d,"root"),new Dictionary<string,string>{{"SSH_ASKPASS",typeof(AglitWindowsHostAskpass).Assembly.Location},{"SSH_ASKPASS_REQUIRE","force"}},1048576,4096)){
        var result=child.Wait(1320000,false,controller.Alive);controller.Alive();self.Alive();Head(d);using(var stream=Console.OpenStandardOutput()){stream.Write(result,0,result.Length);stream.Flush();}
      }return 0;
    }
  }
  static int Askpass(Dictionary<string,object> d,string directory,string sid,string[] args){
    Need(args.Length==1&&args[0]==Text(d,"prompt")&&String.IsNullOrEmpty(Environment.GetEnvironmentVariable("SSH_ASKPASS_PROMPT")));
    using(var self=new NativeProcess(Process.GetCurrentProcess().Id,sid))using(var ssh=new NativeProcess(self.Parent,sid))using(var owner=new NativeProcess(ssh.Parent,sid))using(var controller=new NativeProcess(Int32.Parse(Text(d,"controllerPid")),sid)){
      Controller(d,controller);Need(owner.Parent==controller.Pid&&owner.Birth>=controller.Birth&&ssh.Birth>=owner.Birth&&self.Birth>=ssh.Birth);
      Need(String.Equals(owner.Image,typeof(AglitWindowsHostAskpass).Assembly.Location,StringComparison.OrdinalIgnoreCase)&&String.Equals(ssh.Image,Text(d,"ssh"),StringComparison.OrdinalIgnoreCase));SameArguments(owner.Command,new[]{owner.Image,"--transport"});SameArguments(ssh.Command,Strings(d["sshArgs"]));
      uint reader;IntPtr output=GetStdHandle(-11);Need(GetFileType(output)==3&&GetNamedPipeClientProcessId(output,out reader)&&reader==ssh.Pid);
      var password=Credential(d);try{controller.Alive();owner.Alive();ssh.Alive();self.Alive();using(var used=new FileStream(Path.Combine(directory,"used"),FileMode.CreateNew,FileAccess.Write,FileShare.None)){used.WriteByte(1);used.Flush(true);}using(var stream=Console.OpenStandardOutput()){stream.Write(password,0,password.Length);stream.Flush();}}finally{Array.Clear(password,0,password.Length);}
    }return 0;
  }
  public static int Main(string[] args) {
    try{
      string directory=Path.GetDirectoryName(typeof(AglitWindowsHostAskpass).Assembly.Location),sid=WindowsIdentity.GetCurrent().User.Value;
      PrivateDirectory(directory,sid);var body=Read(Path.Combine(directory,"connection.json"),65536);Need(Sha(body)==DescriptorHash);
      var d=new JavaScriptSerializer().DeserializeObject(Encoding.UTF8.GetString(body)) as Dictionary<string,object>;
      string[] keys={"kind","root","source","sid","controllerPid","controllerBirth","controllerImage","controllerArgs","ssh","sshSha256","sshArgs","prompt","git","gitSha256","credentialOid","credentialSha256","heldFiles"};
      Need(d!=null&&d.Count==keys.Length&&keys.All(d.ContainsKey)&&Text(d,"kind")=="aglit-windows-host-password-v1"&&Text(d,"sid")==sid&&Regex.IsMatch(Text(d,"source"),"\\A[a-f0-9]{40}\\z"));
      return args.Length==1&&args[0]=="--transport"?Transport(d,directory,sid):Askpass(d,directory,sid,args);
    }catch{return 1;}
  }
}
