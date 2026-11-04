'use strict';
// Read-only frames over the existing owner SSH connection; no TCP or credentials.
const cp=require('node:child_process'),path=require('node:path');
const bridge=require('./github-source-read-bridge.cjs');
const REQUEST_LIMIT=16384,RESPONSE_LIMIT=8*1024**2,LIFETIME_MS=30*60000;
const need=v=>{if(!v)throw Error('Private source relay rejected');};
function pipeName(v){need(typeof v==='string'&&/^aglit-source-[a-f0-9]{32}$/.test(v));return v;}
function response(v){need(v&&Object.keys(v).sort().join(',')==='status,stderr,stdout'&&Number.isSafeInteger(v.status)&&v.status>=0&&v.status<=255&&typeof v.stdout==='string'&&typeof v.stderr==='string');const frame=JSON.stringify(v)+'\n';need(Buffer.byteLength(frame)<=RESPONSE_LIMIT);return frame;}
async function serveBroker(input,output,socket){
 return new Promise((resolve,reject)=>{
  let pending=Buffer.alloc(0),busy=false,closed=false,ended=false,timer;
  const finish=error=>{if(closed)return;closed=true;clearTimeout(timer);clearTimeout(life);input.off('data',data);input.destroy();output.destroy();error?reject(error):resolve();};
  const arm=()=>{clearTimeout(timer);timer=setTimeout(()=>finish(Error('Private source relay timed out')),45000);timer.unref();};
  const life=setTimeout(()=>finish(Error('Private source relay expired')),LIFETIME_MS);life.unref();
  const data=chunk=>{try{
   need(!closed&&!busy);if(pending.length===0)arm();pending=Buffer.concat([pending,Buffer.from(chunk)]);need(pending.length<=REQUEST_LIMIT);const at=pending.indexOf(10);if(at<0)return;need(at===pending.length-1);
   const text=new TextDecoder('utf-8',{fatal:true}).decode(pending),args=JSON.parse(text);bridge.validate(args);need(JSON.stringify(args)+'\n'===text);pending=Buffer.alloc(0);busy=true;
   bridge.request(socket,args).then(value=>{if(closed)return;const frame=response(value);output.write(frame,error=>{if(error)return finish(error);busy=false;clearTimeout(timer);if(ended)finish();});}).catch(finish);
  }catch(error){finish(error);}};
  input.on('data',data);input.once('error',finish);output.once('error',finish);
  input.once('end',()=>{ended=true;if(pending.length)finish(Error('Truncated source frame'));else if(!busy)finish();});
  input.once('close',()=>{if(!closed&&!ended)finish(Error('Source relay disconnected'));});
 });
}
// Windows PowerShell/.NET creates the native pipes. ACL and remote-client denial
// are enforced by CreateNamedPipe, not inferred from the pipe's spelling.
const native=String.raw`
using System;using System.Collections.Concurrent;using System.Diagnostics;using System.IO;using System.IO.Pipes;using System.Text;using System.Security.AccessControl;using System.Security.Principal;using System.Runtime.InteropServices;using Microsoft.Win32.SafeHandles;
public static class AglitSourcePipe {
 [StructLayout(LayoutKind.Sequential)]struct SA{public int length;public IntPtr descriptor;[MarshalAs(UnmanagedType.Bool)]public bool inherit;}
 [DllImport("advapi32.dll",CharSet=CharSet.Unicode,SetLastError=true)]static extern bool ConvertStringSecurityDescriptorToSecurityDescriptor(string text,uint rev,out IntPtr descriptor,out uint size);
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)]static extern SafePipeHandle CreateNamedPipe(string name,uint open,uint mode,uint instances,uint output,uint input,uint timeout,ref SA security);
 [DllImport("kernel32.dll")]static extern IntPtr LocalFree(IntPtr pointer);
 [DllImport("kernel32.dll",SetLastError=true)]static extern bool GetNamedPipeServerProcessId(SafePipeHandle pipe,out uint pid);
 [DllImport("kernel32.dll",SetLastError=true)]static extern bool GetNamedPipeClientProcessId(SafePipeHandle pipe,out uint pid);
 [DllImport("kernel32.dll",SetLastError=true)]static extern IntPtr OpenProcess(uint access,bool inherit,uint pid);
 [DllImport("advapi32.dll",SetLastError=true)]static extern bool OpenProcessToken(IntPtr process,uint access,out IntPtr token);
 [DllImport("kernel32.dll")]static extern bool CloseHandle(IntPtr handle);
 static readonly string SID=WindowsIdentity.GetCurrent().User.Value;
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)]static extern bool QueryFullProcessImageName(IntPtr process,uint flags,StringBuilder image,ref uint size);
 [DllImport("kernel32.dll",SetLastError=true)]static extern bool GetProcessTimes(IntPtr process,out long created,out long exited,out long kernel,out long user);
 [DllImport("kernel32.dll",SetLastError=true)]static extern bool ProcessIdToSessionId(uint pid,out uint session);
 static void Native(bool value,string site){if(!value){int code=Marshal.GetLastWin32Error();throw new System.ComponentModel.Win32Exception(code,site+" (win32="+code+")");}}
 static string Peer(PipeStream pipe,bool server){
  uint pid;Native(server?GetNamedPipeServerProcessId(pipe.SafePipeHandle,out pid):GetNamedPipeClientProcessId(pipe.SafePipeHandle,out pid),"Pipe peer PID");
  IntPtr process=OpenProcess(0x1000,false,pid),token=IntPtr.Zero;Native(process!=IntPtr.Zero,"Peer query handle pid="+pid+" server="+server);
  try{
   if(server){Native(OpenProcessToken(process,8,out token),"Server token query");using(var identity=new WindowsIdentity(token)){if(identity.User.Value!=SID)throw new IOException("Server SID");}}
   else {string clientSid=null;((NamedPipeServerStream)pipe).RunAsClient(()=>{using(var identity=WindowsIdentity.GetCurrent(true)){if(identity==null||identity.ImpersonationLevel!=TokenImpersonationLevel.Identification)throw new IOException("Client identification");clientSid=identity.User.Value;}});if(clientSid!=SID)throw new IOException("Client SID");}
   uint size=32768,session;var image=new StringBuilder((int)size);Native(QueryFullProcessImageName(process,0,image,ref size),"Peer image query");Native(ProcessIdToSessionId(pid,out session),"Peer session query");
   long created,exited,kernel,user;Native(GetProcessTimes(process,out created,out exited,out kernel,out user),"Peer occurrence query");
   string expected=Path.Combine(Environment.GetEnvironmentVariable("SystemRoot"),@"System32\WindowsPowerShell\v1.0\powershell.exe");
   if(exited!=0||(server&&session==0)||!String.Equals(image.ToString(),expected,StringComparison.OrdinalIgnoreCase))throw new IOException("Peer image/session/liveness");
   return pid+":"+created+":"+image;
  }finally{if(token!=IntPtr.Zero)CloseHandle(token);CloseHandle(process);}
 }
 static int awaiting;
 sealed class PeerWatch:IDisposable{
  readonly object gate=new object();IntPtr process;long born;System.Threading.Timer timer;
  public PeerWatch(uint pid,long expected){process=OpenProcess(0x1000,false,pid);Native(process!=IntPtr.Zero,"Watch query handle");try{long exited,kernel,user;Native(GetProcessTimes(process,out born,out exited,out kernel,out user),"Watch occurrence");if(born!=expected||exited!=0)throw new IOException("Watch occurrence changed");timer=new System.Threading.Timer(_=>Check(),null,250,250);}catch{CloseHandle(process);process=IntPtr.Zero;throw;}}
  void Check(){lock(gate){if(process==IntPtr.Zero)return;long created,exited,kernel,user;if(!GetProcessTimes(process,out created,out exited,out kernel,out user)||created!=born||exited!=0)Environment.Exit(1);}}
  public void Dispose(){lock(gate){if(timer!=null)timer.Dispose();if(process!=IntPtr.Zero){CloseHandle(process);process=IntPtr.Zero;}}}
 }
 static IDisposable WatchClient(string stamp){var fields=stamp.Split(':');return new PeerWatch(UInt32.Parse(fields[0]),Int64.Parse(fields[1]));}
 static byte[] Read(Stream stream,int max){using(var data=new MemoryStream()){for(;;){int b=stream.ReadByte();if(b<0)throw new EndOfStreamException();data.WriteByte((byte)b);if(data.Length>max)throw new IOException("Frame bound");if(b==10)return data.ToArray();}}}
 static void Write(Stream stream,byte[] bytes){stream.Write(bytes,0,bytes.Length);stream.Flush();}
 static NamedPipeServerStream Server(string name){IntPtr sd;uint size;if(!ConvertStringSecurityDescriptorToSecurityDescriptor("O:"+SID+"D:P(A;;GA;;;"+SID+")(A;;GA;;;SY)",1,out sd,out size))throw new IOException("Pipe ACL");try{var sa=new SA{length=Marshal.SizeOf(typeof(SA)),descriptor=sd,inherit=false};var handle=CreateNamedPipe(@"\\.\pipe\"+name,0x40080003,8,1,65536,16384,0,ref sa);if(handle.IsInvalid)throw new IOException("Private pipe creation");return new NamedPipeServerStream(PipeDirection.InOut,true,false,handle);}finally{LocalFree(sd);}}
 static NamedPipeClientStream Client(string name){var p=new NamedPipeClientStream(".",name,PipeAccessRights.ReadWrite|PipeAccessRights.ReadPermissions,PipeOptions.Asynchronous,TokenImpersonationLevel.Identification,HandleInheritability.None);try{p.Connect(10000);var acl=p.GetAccessControl();if(acl.GetOwner(typeof(SecurityIdentifier)).Value!=SID||!acl.AreAccessRulesProtected)throw new IOException("Pipe owner");foreach(PipeAccessRule r in acl.GetAccessRules(true,true,typeof(SecurityIdentifier))){if(r.AccessControlType!=AccessControlType.Allow||(r.IdentityReference.Value!=SID&&r.IdentityReference.Value!="S-1-5-18")||r.IsInherited)throw new IOException("Pipe permissions");}Peer(p,true);return p;}catch{p.Dispose();throw;}}
 public static void Run(string mode,string name){
  using(var lifetime=new System.Threading.Timer(_=>Environment.Exit(1),null,1800000,System.Threading.Timeout.Infinite)){
   if(mode=="serve"){
    using(var up=Server(name+"-upstream")){
     Console.WriteLine("Private source pipe ready");Console.Out.Flush();up.WaitForConnection();string upstream;
     using(var deadline=new System.Threading.Timer(_=>Environment.Exit(1),null,45000,System.Threading.Timeout.Infinite)){
      if(Encoding.UTF8.GetString(Read(up,64))!="aglit-source-upstream-v1\n")throw new IOException("Upstream identification frame");upstream=Peer(up,false);
     }
     using(var watcher=WatchClient(upstream)){
      for(;;){using(var request=Server(name+"-request")){
       request.WaitForConnection();using(var deadline=new System.Threading.Timer(_=>Environment.Exit(1),null,45000,System.Threading.Timeout.Infinite)){
        byte[] frame=Read(request,16384);string requester=Peer(request,false);Write(up,frame);byte[] reply=Read(up,8388608);
        if(Peer(up,false)!=upstream||Peer(request,false)!=requester)throw new IOException("Peer changed");Write(request,reply);
       }
      }}
     }
    }
   }else if(mode=="upstream"){
    using(var p=Client(name+"-upstream"))using(var responses=new BlockingCollection<byte[]>(1)){
     Write(p,Encoding.UTF8.GetBytes("aglit-source-upstream-v1\n"));
     var reader=new System.Threading.Thread(()=>{try{for(;;){var frame=Read(Console.OpenStandardInput(),8388608);if(System.Threading.Interlocked.CompareExchange(ref awaiting,0,1)!=1)throw new IOException("Unsolicited reply");responses.Add(frame);}}catch{Environment.Exit(1);}});reader.IsBackground=true;reader.Start();
     for(;;){var frame=Read(p,16384);using(var deadline=new System.Threading.Timer(_=>Environment.Exit(1),null,45000,System.Threading.Timeout.Infinite)){
      if(System.Threading.Interlocked.Exchange(ref awaiting,1)!=0)throw new IOException("Concurrent request");Write(Console.OpenStandardOutput(),frame);Write(p,responses.Take());
     }}
    }
   }else if(mode=="request"){
    using(var deadline=new System.Threading.Timer(_=>Environment.Exit(1),null,45000,System.Threading.Timeout.Infinite))using(var p=Client(name+"-request")){
     string peer=Peer(p,true);Write(p,Read(Console.OpenStandardInput(),16384));byte[] reply=Read(p,8388608);if(Peer(p,true)!=peer)throw new IOException("Peer changed");Write(Console.OpenStandardOutput(),reply);
    }
   }else throw new IOException("Mode");
  }
 }
}
`;
function powershell(mode,name){
 need(['serve','upstream','request'].includes(mode));pipeName(name);need(!/^'@/m.test(native));
 return "$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'; $aglitSourceRelayType=@'\n"+native+"\n'@\nAdd-Type -TypeDefinition $aglitSourceRelayType; [AglitSourcePipe]::Run('"+mode+"','"+name+"')";
}
function command(mode,name){
 const program=path.join(process.env.SystemRoot||'C:\\Windows','System32/WindowsPowerShell/v1.0/powershell.exe');
 const encoded=Buffer.from(powershell(mode,name),'utf16le').toString('base64');
 need(encoded.length+program.length+128<32767);
 return {program,args:['-NoProfile','-NonInteractive','-EncodedCommand',encoded]};
}
function start(mode,name,stdio){need(process.platform==='win32');const selected=command(mode,name);return cp.spawn(selected.program,selected.args,{stdio,windowsHide:true});}
async function request(name,args){pipeName(name);bridge.validate(args);const frame=JSON.stringify(args)+'\n';need(Buffer.byteLength(frame)<=REQUEST_LIMIT);return new Promise((resolve,reject)=>{const p=start('request',name,['pipe','pipe','pipe']);let bytes=0,out=[];const timer=setTimeout(()=>{p.kill();reject(Error('Private source pipe timed out'));},45000);p.on('error',reject);p.stderr.resume();p.stdout.on('data',b=>{bytes+=b.length;if(bytes>RESPONSE_LIMIT){p.kill();return;}out.push(b);});p.on('close',code=>{clearTimeout(timer);try{need(code===0&&bytes<=RESPONSE_LIMIT);const raw=new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(out)),v=JSON.parse(raw);need(response(v)===raw);resolve(v);}catch(e){reject(e);}});p.stdin.end(frame);});}
function requestSync(name,args){
 pipeName(name);bridge.validate(args);need(process.platform==='win32');const input=JSON.stringify(args)+'\n';need(Buffer.byteLength(input)<=REQUEST_LIMIT);
 const selected=command('request',name);
 const result=cp.spawnSync(selected.program,selected.args,{input,encoding:'utf8',timeout:55000,maxBuffer:RESPONSE_LIMIT,windowsHide:true});
 need(!result.error&&!result.signal&&result.status===0);const value=JSON.parse(result.stdout);need(response(value)===result.stdout);return value;
}
module.exports={pipeName,response,serveBroker,powershell,command,request,requestSync};
if(require.main===module){const [mode,name,...args]=process.argv.slice(2);try{if(mode==='--request')request(name,args).then(v=>{process.stdout.write(v.stdout);process.stderr.write(v.stderr);process.exitCode=v.status;}).catch(()=>{console.error('Private source pipe unavailable');process.exitCode=1;});else if(['--serve','--upstream'].includes(mode)&&!args.length){const p=start(mode.slice(2),name,'inherit');p.on('error',()=>{process.exitCode=1;});p.on('exit',code=>{process.exitCode=code??1;});}else throw Error('Mode');}catch{console.error('Private source relay rejected');process.exitCode=1;}}
