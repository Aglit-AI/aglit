using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text;
using System.Threading;

// Byte transport only. SSH independently authenticates the original guest and
// account; neither an endpoint name nor a successful connection grants access.
public static class AglitOpenVmmProxy {
 [StructLayout(LayoutKind.Sequential)] struct ProcessBasicInformation {
  public IntPtr Reserved, Peb, Reserved2, Reserved3, Pid, ParentPid;
 }
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
 [DllImport("ntdll.dll",ExactSpelling=true)] static extern int NtQueryInformationProcess(IntPtr process,int kind,out ProcessBasicInformation information,int length,out int returned);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
 [DllImport("kernel32.dll",ExactSpelling=true)] static extern IntPtr GetCurrentProcess();
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
 [DllImport("kernel32.dll",ExactSpelling=true,SetLastError=true)] static extern IntPtr OpenProcess(uint access,bool inherit,uint pid);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
 [DllImport("kernel32.dll",ExactSpelling=true)] static extern uint WaitForSingleObject(IntPtr handle,uint milliseconds);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
 [DllImport("kernel32.dll",ExactSpelling=true)] static extern bool CloseHandle(IntPtr handle);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
 [DllImport("kernel32.dll",ExactSpelling=true)] static extern IntPtr GetStdHandle(int which);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
 [DllImport("kernel32.dll",ExactSpelling=true,SetLastError=true)] static extern bool ReadFile(IntPtr handle,[Out] byte[] buffer,int count,out int read,IntPtr overlapped);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
 [DllImport("kernel32.dll",ExactSpelling=true,SetLastError=true)] static extern bool WriteFile(IntPtr handle,byte[] buffer,int count,out int written,IntPtr overlapped);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
 [DllImport("ws2_32.dll",ExactSpelling=true)] static extern int WSAStartup(ushort version,[Out] byte[] data);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
 [DllImport("ws2_32.dll",ExactSpelling=true)] static extern int WSACleanup();
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
 [DllImport("ws2_32.dll",ExactSpelling=true)] static extern IntPtr socket(int family,int type,int protocol);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
 [DllImport("ws2_32.dll",ExactSpelling=true)] static extern int connect(IntPtr socket,byte[] address,int length);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
 [DllImport("ws2_32.dll",ExactSpelling=true)] static extern int recv(IntPtr socket,[Out] byte[] buffer,int length,int flags);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
 [DllImport("ws2_32.dll",ExactSpelling=true)] static extern int send(IntPtr socket,byte[] buffer,int length,int flags);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
 [DllImport("ws2_32.dll",ExactSpelling=true)] static extern int shutdown(IntPtr socket,int how);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
 [DllImport("ws2_32.dll",ExactSpelling=true)] static extern int closesocket(IntPtr socket);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
 [DllImport("ws2_32.dll",ExactSpelling=true)] static extern int setsockopt(IntPtr socket,int level,int option,ref int value,int length);
 static readonly IntPtr InvalidSocket=new IntPtr(-1);
 static IntPtr connection=InvalidSocket;
 static void CloseConnection() {
  IntPtr held=Interlocked.Exchange(ref connection,InvalidSocket);
  if(held!=InvalidSocket){shutdown(held,2);closesocket(held);}
 }
 static string AdmitEndpoint(string input) {
  if(String.IsNullOrEmpty(input)||!Path.IsPathRooted(input)||input.StartsWith(@"\\",StringComparison.Ordinal)||input.IndexOfAny(new[]{'\0','\r','\n'})>=0)throw new IOException();
  string endpoint=Path.GetFullPath(input),parent=Path.GetDirectoryName(endpoint);
  if(Path.GetFileName(endpoint)!="openvmm-v1.sock")throw new IOException();
  using(WindowsIdentity identity=WindowsIdentity.GetCurrent()) {
   if(!identity.IsAuthenticated||identity.IsSystem||identity.User==null)throw new IOException();
   for(string at=parent;;at=Path.GetDirectoryName(at)) {
    if((File.GetAttributes(at)&FileAttributes.ReparsePoint)!=0)throw new IOException();
    string next=Path.GetDirectoryName(at);if(String.IsNullOrEmpty(next)||next==at)break;
   }
   DirectorySecurity security=Directory.GetAccessControl(parent,AccessControlSections.Owner|AccessControlSections.Access);
   if(!security.AreAccessRulesProtected||security.GetOwner(typeof(SecurityIdentifier)).Value!=identity.User.Value)throw new IOException();
   bool user=false,system=false;
   foreach(FileSystemAccessRule rule in security.GetAccessRules(true,true,typeof(SecurityIdentifier))) {
    string sid=rule.IdentityReference.Value;
    if(rule.AccessControlType!=AccessControlType.Allow||(sid!=identity.User.Value&&sid!="S-1-5-18")||rule.FileSystemRights!=FileSystemRights.FullControl)throw new IOException();
    if(sid==identity.User.Value)user=true;else system=true;
   }
   if(!user||!system)throw new IOException();
  }
  return endpoint;
 }
 static void WatchOriginalParent() {
  ProcessBasicInformation information;int returned,length=Marshal.SizeOf(typeof(ProcessBasicInformation));
  if(NtQueryInformationProcess(GetCurrentProcess(),0,out information,length,out returned)!=0||returned!=length||information.ParentPid.ToInt64()<1||information.ParentPid.ToInt64()>UInt32.MaxValue)throw new IOException();
  IntPtr parent=OpenProcess(0x100000,false,(uint)information.ParentPid.ToInt64());
  if(parent==IntPtr.Zero)throw new IOException();
  Thread watcher=new Thread(()=>{try{WaitForSingleObject(parent,UInt32.MaxValue);CloseConnection();}finally{CloseHandle(parent);}});
  watcher.IsBackground=true;watcher.Start();
 }
 static void SendAll(IntPtr socket,byte[] bytes,int count) {
  int offset=0;
  while(offset<count) {
   // Winsock's managed-array overload starts at zero; keep the wire payload
   // exact after a short write rather than resending its prefix.
   byte[] part=bytes;
   if(offset!=0){part=new byte[count-offset];Buffer.BlockCopy(bytes,offset,part,0,part.Length);}
   int written=send(socket,part,count-offset,0);if(written<=0)throw new IOException();offset+=written;
  }
 }
 public static int Main(string[] args) {
  bool started=false;
  try {
   if(args.Length!=1)throw new IOException();string endpoint=AdmitEndpoint(args[0]);
   if(WSAStartup(0x202,new byte[512])!=0)throw new IOException();started=true;
   
   connection=socket(1,1,0);if(connection==InvalidSocket)throw new IOException();
   WatchOriginalParent();
   
   // AF_UNIX's 108-byte address is relative to this private canonical directory.
   // Store profile paths can exceed the socket address limit.
   Directory.SetCurrentDirectory(Path.GetDirectoryName(endpoint));
   byte[] address=new byte[110],name=Encoding.ASCII.GetBytes("openvmm-v1.sock");address[0]=1;Buffer.BlockCopy(name,0,address,2,name.Length);
   IntPtr held=connection;if(connect(held,address,address.Length)!=0)throw new IOException();
   
   int timeout=12000;if(setsockopt(held,0xffff,0x1006,ref timeout,4)!=0||setsockopt(held,0xffff,0x1005,ref timeout,4)!=0)throw new IOException();
   
   byte[] request=Encoding.ASCII.GetBytes("CONNECT 4022\n");SendAll(held,request,request.Length);
   
   byte[] one=new byte[1];StringBuilder reply=new StringBuilder();
   while(true){if(recv(held,one,1,0)!=1||reply.Length>=100)throw new IOException();char value=(char)one[0];reply.Append(value);if(value=='\n')break;if(value<' '||value>'~')throw new IOException();}
   if(!reply.ToString().StartsWith("OK ",StringComparison.Ordinal))throw new IOException();
   
   timeout=3600000;if(setsockopt(held,0xffff,0x1006,ref timeout,4)!=0||setsockopt(held,0xffff,0x1005,ref timeout,4)!=0)throw new IOException();
   // OpenSSH supplies inherited native pipe handles. Use Win32 byte I/O here;
   // Console.OpenStandardOutput silently lost bytes on its proxy pipe.
   IntPtr input=GetStdHandle(-10),output=GetStdHandle(-11);
   if(input==IntPtr.Zero||input==InvalidSocket||output==IntPtr.Zero||output==InvalidSocket)throw new IOException();
   Thread sender=new Thread(()=>{try{byte[] block=new byte[65536];for(;;){int count;if(!ReadFile(input,block,block.Length,out count,IntPtr.Zero)||count==0){break;}SendAll(held,block,count);}}catch(IOException){}finally{CloseConnection();}});
   sender.IsBackground=true;sender.Start();
   
   byte[] buffer=new byte[65536];
   for(;;){int count=recv(held,buffer,buffer.Length,0);if(count<=0)break;int offset=0;while(offset<count){byte[] part=buffer;if(offset!=0){part=new byte[count-offset];Buffer.BlockCopy(buffer,offset,part,0,part.Length);}int written;if(!WriteFile(output,part,count-offset,out written,IntPtr.Zero)||written<=0)throw new IOException();offset+=written;}}
   return 0;
  }catch(Exception){Console.Error.WriteLine("Private mini-computer transport unavailable");return 1;}
  finally{CloseConnection();if(started)WSACleanup();}
 }
}
