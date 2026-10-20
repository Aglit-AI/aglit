'use strict';
// Native Windows build tooling only. Never shipped in the eight-file host.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),zlib=require('node:zlib'),{execFileSync}=require('node:child_process');
const schema=require('./customer-windows-portable-git.schema.json');
const custody=require('./customer-controller-windows-custody.cjs');
const repo=path.resolve(__dirname,'../..');
const SOURCE_URL='https://github.com/git-for-windows/git/releases/download/v2.56.0.windows.2/MinGit-2.56.0.2-64-bit.zip';
const SOURCE_SHA='da35e72aa21c005a5a0d298cfbae110bc1609a815730ea0dde84b01a1b3cd3be',SOURCE_BYTES=39806486;
const GIT_VERSION='git version 2.56.0.windows.2',HTTPS_REPOSITORY='https://github.com/octocat/Hello-World.git';
const REQUIRED=['cmd/git.exe','ucrt64/bin/git.exe','ucrt64/bin/git-remote-http.exe','ucrt64/bin/git-remote-https.exe','ucrt64/etc/ssl/certs/ca-bundle.crt','LICENSE.txt'];
const sha=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
function need(value,message='Closed Windows portable Git producer admission required'){if(!value)throw Error(message);}
function canonical(file){need(typeof file==='string'&&file.length<4096&&path.isAbsolute(file)&&path.resolve(file)===file&&!/[\x00-\x1f\x7f]/.test(file));return file;}
function parse(value){need(value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).sort().join(',')===[...schema.required].sort().join(','));
 need(['plan','produce'].includes(value.mode)&&typeof value.sourceCommit==='string'&&/^[a-f0-9]{40}$/.test(value.sourceCommit));canonical(value.archive);canonical(value.nativeRoot);
 const relative=path.relative(repo,value.nativeRoot);need(relative&&!relative.startsWith('..')&&!path.isAbsolute(relative));return Object.freeze({...value});}
function read(file,max){if(process.platform==='win32')return custody.heldBytes(file,max);
 const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW),stamp=st=>[st.dev,st.ino,st.nlink,st.size,st.mtimeMs,st.ctimeMs,st.uid,st.mode].join(':');
 try{const st=fs.fstatSync(fd);need(st.isFile()&&st.nlink===1&&st.uid===process.getuid?.()&&!(st.mode&0o022)&&st.size>0&&st.size<=max&&fs.realpathSync(file)===file);const bytes=fs.readFileSync(fd);need(stamp(fs.fstatSync(fd))===stamp(st)&&stamp(fs.lstatSync(file))===stamp(st));return bytes;}finally{fs.closeSync(fd);}}
function relative(name){need(typeof name==='string'&&name.length>0&&name.length<=512&&!/[\\:\x00-\x1f\x7f<>"|?*]/.test(name));
 need(name.split('/').every(part=>part&&part!=='.'&&part!=='..'&&!/[. ]$/.test(part)&&! /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)));return name;}
const crcTable=Array.from({length:256},(_,n)=>{for(let i=0;i<8;i++)n=n&1?0xedb88320^(n>>>1):n>>>1;return n>>>0;});
function crc(bytes){let value=0xffffffff;for(const byte of bytes)value=crcTable[(value^byte)&255]^(value>>>8);return(value^0xffffffff)>>>0;}
/** Exact official classic ZIP only; no dependency installer, shell or link extraction. */
function vendor(bytes){need(bytes.length===SOURCE_BYTES&&sha(bytes)===SOURCE_SHA,'Official immutable MinGit archive differs');
 let end=-1;for(let at=bytes.length-22;at>=Math.max(0,bytes.length-65557);at--)if(bytes.readUInt32LE(at)===0x06054b50&&at+22+bytes.readUInt16LE(at+20)===bytes.length){end=at;break;}
 need(end>=0&&bytes.readUInt16LE(end+4)===0&&bytes.readUInt16LE(end+6)===0);
 const count=bytes.readUInt16LE(end+10),length=bytes.readUInt32LE(end+12),start=bytes.readUInt32LE(end+16);need(count>0&&count<=1024&&count===bytes.readUInt16LE(end+8)&&start+length===end);
 const names=new Set(),files=[];let cursor=start,total=0;
 for(let i=0;i<count;i++){
  need(cursor+46<=end&&bytes.readUInt32LE(cursor)===0x02014b50);const flags=bytes.readUInt16LE(cursor+8),method=bytes.readUInt16LE(cursor+10),checksum=bytes.readUInt32LE(cursor+16),compressed=bytes.readUInt32LE(cursor+20),size=bytes.readUInt32LE(cursor+24);
  const n=bytes.readUInt16LE(cursor+28),extra=bytes.readUInt16LE(cursor+30),comment=bytes.readUInt16LE(cursor+32),attributes=bytes.readUInt32LE(cursor+38),offset=bytes.readUInt32LE(cursor+42);
  need(!(flags&1)&&[0,8].includes(method)&&bytes.readUInt16LE(cursor+34)===0&&cursor+46+n+extra+comment<=end&&n>0);
  const name=new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(cursor+46,cursor+46+n));relative(name.endsWith('/')?name.slice(0,-1):name);need(!names.has(name.toLowerCase()));names.add(name.toLowerCase());
  const kind=(attributes>>>16)&0xf000;need(!(attributes&0x400)&&[0,0x4000,0x8000].includes(kind));cursor+=46+n+extra+comment;
  if(name.endsWith('/')){need(size===0&&kind!==0x8000);continue;}
  need(kind!==0x4000&&size>0&&size<=128*1024**2&&offset+30<=start&&bytes.readUInt32LE(offset)===0x04034b50&&bytes.readUInt16LE(offset+6)===flags&&bytes.readUInt16LE(offset+8)===method);
  const localName=bytes.readUInt16LE(offset+26),localExtra=bytes.readUInt16LE(offset+28),dataAt=offset+30+localName+localExtra;need(dataAt+compressed<=start&&bytes.subarray(offset+30,offset+30+localName).equals(Buffer.from(name,'utf8')));
  const payload=bytes.subarray(dataAt,dataAt+compressed),data=method===0?Buffer.from(payload):zlib.inflateRawSync(payload,{maxOutputLength:size});need(data.length===size&&crc(data)===checksum);
  total+=size;need(total<=128*1024**2);files.push(Object.freeze({path:name,bytes:size,sha256:sha(data),data}));
 }
 need(cursor===end&&files.length===373&&total===96142395,'Observed official MinGit closure differs');
 const byName=new Map(files.map(row=>[row.path,row]));for(const name of REQUIRED)need(byName.has(name),'Official HTTP/HTTPS/native/CA/license closure missing');
 for(const row of files){let parent=path.posix.dirname(row.path);while(parent!=='.'){need(!byName.has(parent));parent=path.posix.dirname(parent);}}
 return Object.freeze({files:Object.freeze(files),bytes:total});
}
function source(value){const env={...process.env,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:process.platform==='win32'?'NUL':'/dev/null',GIT_CONFIG_SYSTEM:process.platform==='win32'?'NUL':'/dev/null',GIT_NO_LAZY_FETCH:'1',GIT_TERMINAL_PROMPT:'0'};
 const git=args=>execFileSync('git',['-C',repo,...args],{env,encoding:'utf8',stdio:['ignore','pipe','ignore'],timeout:15000,maxBuffer:1048576}).trim();need(git(['rev-parse','HEAD'])===value.sourceCommit&&!git(['status','--porcelain','--untracked-files=no']));}
function writeFile(file,bytes){const fd=fs.openSync(file,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_NOFOLLOW,0o400);try{fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}need(read(file,128*1024**2).equals(bytes),'Native vendor output differs');}
function stage(root,closure){custody.createPrivateWindowsDirectory(root);const directories=new Set([root]);
 for(const row of closure.files){const full=path.join(root,...row.path.split('/')),parts=row.path.split('/').slice(0,-1);let parent=root;
  for(const part of parts){parent=path.join(parent,part);if(!directories.has(parent)){custody.createPrivateWindowsDirectory(parent);directories.add(parent);}}
  writeFile(full,row.data);}
 return()=>{for(const directory of directories)custody.admitWindowsDirectory(directory,true);for(const row of closure.files){const bytes=read(path.join(root,...row.path.split('/')),128*1024**2);need(bytes.length===row.bytes&&sha(bytes)===row.sha256,'Actual installed MinGit vendor bytes changed');}};
}

const nativeProbe=String.raw`
$ProgressPreference='SilentlyContinue';$ErrorActionPreference='Stop'
try{
$r=[Console]::In.ReadToEnd()|ConvertFrom-Json
if((@($r.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'gitRoot,nodeBytes,nodeExecutable,nodeSha256,operation,pid,probeRoot,repo,sourceSha256' -or $r.operation -cnotin @('identity','qualify') -or $r.pid -isnot [int] -or $r.pid -lt 2){throw 'Closed native Git probe required'}
foreach($p in @($r.repo)){if($p -isnot [string] -or $p -notmatch '^[A-Za-z]:\\' -or $p -match '[\x00-\x1f\x7f<>"|?*]' -or [IO.Path]::GetFullPath($p) -ine $p){throw 'Canonical reviewed source required'}}
$self=Get-CimInstance Win32_Process -Filter ('ProcessId='+$PID)
$parent=Get-CimInstance Win32_Process -Filter ('ProcessId='+$r.pid)
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
if(!$parent -or $self.ParentProcessId -ne $r.pid -or (Invoke-CimMethod -InputObject $parent -MethodName GetOwnerSid).Sid -cne $sid){throw 'Original native producer required'}
if($r.operation -ceq 'identity'){foreach($n in @('gitRoot','probeRoot','nodeExecutable','nodeSha256','nodeBytes','sourceSha256')){if($null -ne $r.$n){throw 'Closed original builder observation required'}}}else{
 if($r.nodeSha256 -isnot [string] -or $r.nodeSha256 -cnotmatch '^[a-f0-9]{64}$' -or $r.sourceSha256 -isnot [string] -or $r.sourceSha256 -cnotmatch '^[a-f0-9]{64}$' -or $r.nodeBytes -isnot [int] -or $r.nodeBytes -lt 1 -or $r.nodeBytes -gt 134217728){throw 'Native source binding required'}
 foreach($p in @($r.gitRoot,$r.probeRoot,$r.nodeExecutable)){if($p -isnot [string] -or $p.Length -gt 4096 -or $p -notmatch '^[A-Za-z]:\\' -or $p -match '[\x00-\x1f\x7f<>"|?*]' -or [IO.Path]::GetFullPath($p) -ine $p){throw 'Canonical private native probe path required'}}
}
$machine=Get-CimInstance Win32_ComputerSystem
if($machine.Name -cne 'DESKTOP-M7SSBMQ' -or $machine.Model -cne 'MS-7D98'){throw 'Original trusted physical Windows builder required'}
$tailscale='C:\Program Files\Tailscale\tailscale.exe'
if(!(Test-Path -LiteralPath $tailscale -PathType Leaf) -or (Get-AuthenticodeSignature -LiteralPath $tailscale).Status -ne 'Valid'){throw 'Official original builder Tailscale required'}
# A bare native call can be suppressed after the request consumed redirected
# stdin. Own the actual signed status child and drain its bounded pipes instead.
Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.Text;
using System.Diagnostics;
using System.Threading.Tasks;
public static class AglitOriginalBuilderStatus {
 static async Task<byte[]> ReadBounded(Stream stream,int maximum){using(var bytes=new MemoryStream()){byte[] buffer=new byte[4096];while(true){int count=await stream.ReadAsync(buffer,0,buffer.Length).ConfigureAwait(false);if(count==0)return bytes.ToArray();if(bytes.Length+count>maximum)throw new InvalidOperationException("Original status output limit");bytes.Write(buffer,0,count);}}}
 public static string Read(string file){using(var process=new Process()){bool started=false;int pid=0;long birth=0;Task<byte[]> output=null,error=null;var deadline=Stopwatch.StartNew();
  process.StartInfo=new ProcessStartInfo(file,"status --json --peers=false"){UseShellExecute=false,CreateNoWindow=true,RedirectStandardOutput=true,RedirectStandardError=true};
  try{if(!process.Start())throw new InvalidOperationException("Original status child unavailable");started=true;pid=process.Id;birth=process.StartTime.ToUniversalTime().Ticks;
   output=ReadBounded(process.StandardOutput.BaseStream,65536);error=ReadBounded(process.StandardError.BaseStream,4096);
   int remaining=Math.Max(0,10000-(int)deadline.ElapsedMilliseconds);if(remaining==0||!process.WaitForExit(remaining))throw new InvalidOperationException("Original status query timed out");
   remaining=Math.Max(0,10000-(int)deadline.ElapsedMilliseconds);if(remaining==0||!Task.WaitAll(new Task[]{output,error},remaining)||process.Id!=pid||process.StartTime.ToUniversalTime().Ticks!=birth||!process.HasExited||process.ExitCode!=0||error.Result.Length!=0||output.Result.Length==0)throw new InvalidOperationException("Original status child not successfully closed");
   return new UTF8Encoding(false,true).GetString(output.Result);
  }finally{if(started&&!process.HasExited){if(process.Id!=pid||process.StartTime.ToUniversalTime().Ticks!=birth)throw new InvalidOperationException("Original status occurrence changed");process.Kill();if(!process.WaitForExit(5000))throw new InvalidOperationException("Owned readonly status closure not observed");}if(output!=null&&error!=null){try{Task.WaitAll(new Task[]{output,error},1000);}catch{}}}
 }}
}
'@
$status=[AglitOriginalBuilderStatus]::Read($tailscale)|ConvertFrom-Json
if(!$status.Self -or ([string]$status.Self.DNSName).TrimEnd('.').ToLowerInvariant() -cne 'allens-windows.tailnet.ts.net'){throw 'Exact original builder DNS required'}
if($r.operation -ceq 'identity'){[Console]::Write('original-builder');exit 0}
Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.Text;
using System.Threading;
using System.Diagnostics;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public static class AglitPortableGitProbe {
 [StructLayout(LayoutKind.Sequential)] struct SA{public int Length;public IntPtr Descriptor;[MarshalAs(UnmanagedType.Bool)]public bool Inherit;}
 [StructLayout(LayoutKind.Sequential,CharSet=CharSet.Unicode)] struct SI{public int Size;public string Reserved,Desktop,Title;public uint X,Y,XSize,YSize,XChars,YChars,Fill,Flags;public short Show,ReservedSize;public IntPtr ReservedBytes,Input,Output,Error;}
 [StructLayout(LayoutKind.Sequential)] struct SIX{public SI Startup;public IntPtr Attributes;}
 [StructLayout(LayoutKind.Sequential)] struct PI{public IntPtr Process,Thread;public uint Pid,Tid;}
 [StructLayout(LayoutKind.Sequential)] struct BASIC{public long ProcessTime,JobTime;public uint Flags;public UIntPtr MinWorking,MaxWorking;public uint ActiveLimit;public UIntPtr Affinity;public uint Priority,Scheduling;}
 [StructLayout(LayoutKind.Sequential)] struct IO{public ulong ReadOperations,WriteOperations,OtherOperations,ReadBytes,WriteBytes,OtherBytes;}
 [StructLayout(LayoutKind.Sequential)] struct EXTENDED{public BASIC Basic;public IO Io;public UIntPtr ProcessMemory,JobMemory,PeakProcessMemory,PeakJobMemory;}
 [StructLayout(LayoutKind.Sequential)] struct ACCOUNTING{public long User,Kernel,PeriodUser,PeriodKernel;public uint Faults,Total,Active,Terminated;}
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern IntPtr CreateJobObject(IntPtr attributes,string name);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("kernel32.dll",SetLastError=true)] static extern bool SetInformationJobObject(IntPtr job,int type,ref EXTENDED data,uint length);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("kernel32.dll",SetLastError=true)] static extern bool QueryInformationJobObject(IntPtr job,int type,out ACCOUNTING data,uint length,IntPtr returned);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("kernel32.dll",SetLastError=true)] static extern bool AssignProcessToJobObject(IntPtr job,IntPtr process);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("kernel32.dll",SetLastError=true)] static extern bool TerminateJobObject(IntPtr job,uint exit);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("kernel32.dll",SetLastError=true)] static extern bool TerminateProcess(IntPtr process,uint exit);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("kernel32.dll",SetLastError=true)] static extern uint WaitForSingleObject(IntPtr handle,uint timeout);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("kernel32.dll",SetLastError=true)] static extern bool GetExitCodeProcess(IntPtr process,out uint code);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("kernel32.dll",SetLastError=true)] static extern uint ResumeThread(IntPtr thread);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern IntPtr CreateFile(string path,uint access,uint share,ref SA attributes,uint creation,uint flags,IntPtr template);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("kernel32.dll",SetLastError=true)] static extern bool CloseHandle(IntPtr handle);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("kernel32.dll",SetLastError=true)] static extern bool GetFileSizeEx(IntPtr handle,out long length);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("kernel32.dll",SetLastError=true)] static extern bool InitializeProcThreadAttributeList(IntPtr list,int count,uint flags,ref IntPtr size);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("kernel32.dll",SetLastError=true)] static extern bool UpdateProcThreadAttribute(IntPtr list,uint flags,IntPtr attribute,IntPtr value,IntPtr size,IntPtr previous,IntPtr returned);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("kernel32.dll")] static extern void DeleteProcThreadAttributeList(IntPtr list);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern bool CreateProcess(string app,StringBuilder command,IntPtr processSecurity,IntPtr threadSecurity,bool inherit,uint flags,IntPtr environment,string directory,ref SIX startup,out PI process);
 static bool Valid(IntPtr handle){return handle!=IntPtr.Zero&&handle!=new IntPtr(-1);}
 static uint Active(IntPtr job){ACCOUNTING value;if(!QueryInformationJobObject(job,1,out value,(uint)Marshal.SizeOf(typeof(ACCOUNTING)),IntPtr.Zero))throw new InvalidOperationException();return value.Active;}
 static bool Drain(IntPtr job,int milliseconds){Stopwatch time=Stopwatch.StartNew();do{if(Active(job)==0)return true;Thread.Sleep(25);}while(time.ElapsedMilliseconds<milliseconds);return false;}
 public static int Run(string app,string[] args,string directory,string output,string error,Dictionary<string,string> environment){
  IntPtr job=IntPtr.Zero,attributes=IntPtr.Zero,handles=IntPtr.Zero,env=IntPtr.Zero,input=IntPtr.Zero,outFile=IntPtr.Zero,errFile=IntPtr.Zero;PI child=new PI();bool initialized=false,assigned=false,drained=false;
  try{
   job=CreateJobObject(IntPtr.Zero,null);EXTENDED limits=new EXTENDED();limits.Basic.Flags=0x2000;if(!Valid(job)||!SetInformationJobObject(job,9,ref limits,(uint)Marshal.SizeOf(typeof(EXTENDED))))throw new InvalidOperationException();
   SA security=new SA{Length=Marshal.SizeOf(typeof(SA)),Inherit=true};input=CreateFile("NUL",0x80000000,3,ref security,3,0x80,IntPtr.Zero);outFile=CreateFile(output,0x40000000,0,ref security,1,0x80,IntPtr.Zero);errFile=CreateFile(error,0x40000000,0,ref security,1,0x80,IntPtr.Zero);if(!Valid(input)||!Valid(outFile)||!Valid(errFile))throw new InvalidOperationException();
   IntPtr size=IntPtr.Zero;InitializeProcThreadAttributeList(IntPtr.Zero,1,0,ref size);if(size.ToInt64()<1||size.ToInt64()>65536)throw new InvalidOperationException();attributes=Marshal.AllocHGlobal(size);if(!InitializeProcThreadAttributeList(attributes,1,0,ref size))throw new InvalidOperationException();initialized=true;
   handles=Marshal.AllocHGlobal(3*IntPtr.Size);Marshal.WriteIntPtr(handles,0,input);Marshal.WriteIntPtr(handles,IntPtr.Size,outFile);Marshal.WriteIntPtr(handles,2*IntPtr.Size,errFile);
   if(!UpdateProcThreadAttribute(attributes,0,new IntPtr(0x20002),handles,new IntPtr(3*IntPtr.Size),IntPtr.Zero,IntPtr.Zero))throw new InvalidOperationException();
   var keys=new List<string>(environment.Keys);keys.Sort(StringComparer.OrdinalIgnoreCase);StringBuilder block=new StringBuilder();foreach(string key in keys){if(key.IndexOf('=')>=0||key.IndexOf('\0')>=0||environment[key].IndexOf('\0')>=0)throw new InvalidOperationException();block.Append(key).Append('=').Append(environment[key]).Append('\0');}block.Append('\0');env=Marshal.StringToHGlobalUni(block.ToString());
   StringBuilder command=new StringBuilder("\""+app+"\"");foreach(string arg in args){if(arg.IndexOf('"')>=0||arg.IndexOf('\0')>=0||arg.EndsWith("\\",StringComparison.Ordinal))throw new InvalidOperationException();command.Append(" \"").Append(arg).Append("\"");}if(command.Length>16384)throw new InvalidOperationException();
   SIX startup=new SIX();startup.Startup.Size=Marshal.SizeOf(typeof(SIX));startup.Startup.Flags=0x100;startup.Startup.Input=input;startup.Startup.Output=outFile;startup.Startup.Error=errFile;startup.Attributes=attributes;
   if(!CreateProcess(app,command,IntPtr.Zero,IntPtr.Zero,true,0x08080404,env,directory,ref startup,out child))throw new InvalidOperationException();
   if(!AssignProcessToJobObject(job,child.Process))throw new InvalidOperationException();assigned=true;if(ResumeThread(child.Thread)!=1)throw new InvalidOperationException();
   Stopwatch deadline=Stopwatch.StartNew();while(WaitForSingleObject(child.Process,100)!=0){long outSize,errSize;if(deadline.ElapsedMilliseconds>=420000||!GetFileSizeEx(outFile,out outSize)||!GetFileSizeEx(errFile,out errSize)||outSize>65536||errSize>65536)throw new InvalidOperationException();}uint code;if(!GetExitCodeProcess(child.Process,out code))throw new InvalidOperationException();drained=Drain(job,10000);if(!drained)throw new InvalidOperationException();return checked((int)code);
  }finally{
   bool cleanupFailed=false;
   try{if(Valid(child.Process)&&!assigned){if(!TerminateProcess(child.Process,1)||WaitForSingleObject(child.Process,10000)!=0)cleanupFailed=true;}
    if(Valid(job)&&assigned&&!drained){if(!TerminateJobObject(job,1)||!Drain(job,10000))cleanupFailed=true;}}
   catch{cleanupFailed=true;}
   foreach(IntPtr handle in new[]{child.Thread,child.Process,input,outFile,errFile,job})if(Valid(handle)&&!CloseHandle(handle))cleanupFailed=true;
   if(initialized)DeleteProcThreadAttributeList(attributes);if(attributes!=IntPtr.Zero)Marshal.FreeHGlobal(attributes);if(handles!=IntPtr.Zero)Marshal.FreeHGlobal(handles);if(env!=IntPtr.Zero)Marshal.FreeHGlobal(env);
   if(cleanupFailed)throw new InvalidOperationException("Owned native Git process cleanup failed");
  }
 }
}
'@
$environment=New-Object 'Collections.Generic.Dictionary[string,string]'
foreach($entry in @{SystemRoot='C:\Windows';WINDIR='C:\Windows';PATH=($r.gitRoot+'\cmd;'+$r.gitRoot+'\ucrt64\bin;C:\Windows\System32');HOME=($r.probeRoot+'\home');USERPROFILE=($r.probeRoot+'\home');APPDATA=($r.probeRoot+'\appdata');LOCALAPPDATA=($r.probeRoot+'\localappdata');XDG_CONFIG_HOME=($r.probeRoot+'\config');TEMP=($r.probeRoot+'\temp');TMP=($r.probeRoot+'\temp');GIT_CONFIG_NOSYSTEM='1';GIT_CONFIG_SYSTEM='NUL';GIT_CONFIG_GLOBAL='NUL';GIT_TERMINAL_PROMPT='0';GIT_OPTIONAL_LOCKS='0';GIT_SSL_NO_VERIFY='0';GIT_SSL_CAINFO=($r.gitRoot+'\ucrt64\etc\ssl\certs\ca-bundle.crt');GIT_EXEC_PATH=($r.gitRoot+'\ucrt64\bin');GCM_INTERACTIVE='Never'}.GetEnumerator()){$environment.Add([string]$entry.Key,[string]$entry.Value)}
$producer=Join-Path $r.repo 'scripts\deploy\customer-windows-portable-git.cjs'
if($parent.ExecutablePath -ine $r.nodeExecutable -or (Get-Item -LiteralPath $r.nodeExecutable).Length -ne $r.nodeBytes -or (Get-FileHash -LiteralPath $r.nodeExecutable -Algorithm SHA256).Hash.ToLowerInvariant() -cne $r.nodeSha256 -or (Get-FileHash -LiteralPath $producer -Algorithm SHA256).Hash.ToLowerInvariant() -cne $r.sourceSha256){throw 'Exact original interpreter and producer source required'}
$arguments=@($producer,'--qualification-worker',(Join-Path $r.probeRoot 'qualification-input.json'))
$exit=[AglitPortableGitProbe]::Run($r.nodeExecutable,[string[]]$arguments,$r.probeRoot,($r.probeRoot+'\qualification.stdout'),($r.probeRoot+'\qualification.stderr'),$environment)
[pscustomobject]@{exit=$exit;drained=$true}|ConvertTo-Json -Compress
}catch{[Console]::Error.Write('Original Windows portable Git probe denied');exit 1}
`;
function probe(operation,gitRoot=null,probeRoot=null){need(['identity','qualify'].includes(operation)&&process.platform==='win32'&&process.arch==='x64'&&nativeProbe.length<24000);
 const system='C:\\Windows',env={SystemRoot:system,WINDIR:system,PATH:path.win32.join(system,'System32'),PSModulePath:path.win32.join(system,'System32/WindowsPowerShell/v1.0/Modules')};
 for(const name of ['TEMP','TMP'])if(process.env[name])env[name]=canonical(process.env[name]);
 const interpreter=operation==='qualify'?read(canonical(process.execPath),128*1024**2):null;
 const program=operation==='qualify'?read(canonical(__filename),1048576):null;
 if(program)custody.admitWindowsCompilerSnapshot(__filename,program);
 const request={operation,gitRoot,probeRoot,repo,pid:process.pid,nodeExecutable:interpreter?process.execPath:null,nodeSha256:interpreter?sha(interpreter):null,nodeBytes:interpreter?.length??null,sourceSha256:program?sha(program):null};
 need(Object.keys(request).sort().join(',')===schema.$defs.nativeProbe.required.slice().sort().join(','));
 let text;try{text=execFileSync(path.win32.join(system,'System32/WindowsPowerShell/v1.0/powershell.exe'),['-NoLogo','-NoProfile','-NonInteractive','-Command',nativeProbe],{input:JSON.stringify(request),env,encoding:'utf8',stdio:['pipe','pipe','pipe'],windowsHide:true,timeout:450000,maxBuffer:65536});}catch{throw Error('Original scoped Windows Git probe failed; exact partials preserved');}
 if(operation==='identity'){need(text==='original-builder');return;}
 const result=JSON.parse(text);need(result&&Object.keys(result).sort().join(',')==='drained,exit'&&result.drained===true&&result.exit===0,'Actual original Windows Git operation or drain failed');
 need(read(process.execPath,128*1024**2).equals(interpreter)&&read(__filename,1048576).equals(program),'Admitted native producer changed');
}
function parseWorker(value){need(value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).sort().join(',')===schema.$defs.qualificationWorker.required.slice().sort().join(','));
 need(typeof value.sourceCommit==='string'&&/^[a-f0-9]{40}$/.test(value.sourceCommit));canonical(value.gitRoot);
 const relative=path.relative(repo,value.gitRoot);need(relative&&!relative.startsWith('..')&&!path.isAbsolute(relative));return Object.freeze({...value});}
function frozenSource(relative){const bytes=read(canonical(path.join(repo,relative)),1048576);custody.admitWindowsCompilerSnapshot(path.join(repo,relative),bytes);
 const env={...process.env,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'NUL',GIT_CONFIG_SYSTEM:'NUL',GIT_NO_LAZY_FETCH:'1',GIT_TERMINAL_PROMPT:'0'};
 const expected=execFileSync('git',['-C',repo,'show','HEAD:'+relative],{env,stdio:['ignore','pipe','ignore'],timeout:15000,maxBuffer:1048576});need(expected.equals(bytes),'Frozen portable Git source differs');return bytes;}
function qualifier(){
 // Frozen source and its exact imported native manifest validator are admitted
 // before loading either public module. No caller-supplied executor or code.
 frozenSource('packages/desktop-app/scripts/qualify-portable-runtime-git.cjs');
 frozenSource('packages/desktop-app/api/src/services/deploy/portable-runtime-git.cjs');
 return require('../../packages/desktop-app/scripts/qualify-portable-runtime-git.cjs');
}
async function qualificationWorker(input){const value=parseWorker(input);need(process.platform==='win32'&&process.arch==='x64');source(value);
 return qualifier().qualifyPortableGit({root:value.gitRoot,platform:'win32',arch:'x64',gitPath:'cmd/git.exe',execPath:'ucrt64/bin',caPath:'ucrt64/etc/ssl/certs/ca-bundle.crt',
  provenance:{sourceUrl:SOURCE_URL,sourceSha256:SOURCE_SHA,licensePath:'LICENSE.txt'},httpsRepository:HTTPS_REPOSITORY});
}
async function produce(input){const value=parse(input);source(value);const archive=read(value.archive,64*1024**2),closure=vendor(archive);
 if(value.mode==='plan')return Object.freeze({sourceCommit:value.sourceCommit,sourceUrl:SOURCE_URL,sourceSha256:SOURCE_SHA,files:closure.files.length,bytes:closure.bytes,gitPath:'cmd/git.exe',execPath:'ucrt64/bin',caPath:'ucrt64/etc/ssl/certs/ca-bundle.crt',qualified:false});
 need(process.platform==='win32'&&process.arch==='x64');custody.admitCanonicalWindowsQueues(repo);probe('identity');
 frozenSource('packages/desktop-app/scripts/qualify-portable-runtime-git.cjs');frozenSource('packages/desktop-app/api/src/services/deploy/portable-runtime-git.cjs');
 const runtime=canonical(path.join(value.nativeRoot,'dist-electron','runtime'));custody.admitWindowsDirectory(runtime,false);
 const gitRoot=canonical(path.join(runtime,'git'));need(!fs.existsSync(gitRoot),'Fresh portable Git output required');
 const recheck=stage(gitRoot,closure),probeRoot=canonical(path.join(runtime,'git-qualification'));custody.createPrivateWindowsDirectory(probeRoot);
 for(const leaf of ['home','appdata','localappdata','config','temp'])custody.createPrivateWindowsDirectory(path.join(probeRoot,leaf));
 writeFile(path.join(probeRoot,'qualification-input.json'),Buffer.from(JSON.stringify({sourceCommit:value.sourceCommit,gitRoot})+'\n'));
 recheck();custody.admitCanonicalWindowsQueues(repo);probe('qualify',gitRoot,probeRoot);recheck();source(value);probe('identity');
 const receipt=JSON.parse(read(path.join(probeRoot,'qualification.stdout'),65536));
 need(receipt&&Object.keys(receipt).sort().join(',')==='arch,bytes,fileCount,gitVersion,httpsQualified,kind,platform,runtimeGitManifestSha256'&&receipt.kind==='aglit-portable-git-v1'&&receipt.platform==='win32'&&receipt.arch==='x64'&&receipt.gitVersion===GIT_VERSION&&receipt.httpsQualified===true&&receipt.fileCount===closure.files.length&&receipt.bytes===closure.bytes&&/^[a-f0-9]{64}$/.test(receipt.runtimeGitManifestSha256));
 const validator=require('../../packages/desktop-app/api/src/services/deploy/portable-runtime-git.cjs');validator.verifyPortableGit(gitRoot,receipt.runtimeGitManifestSha256,'win32','x64');
 return Object.freeze({sourceCommit:value.sourceCommit,sourceUrl:SOURCE_URL,sourceSha256:SOURCE_SHA,...receipt});
}
// Reuse the original physical-builder observation for other native-only release
// tooling. This performs no Git qualification, guest launch or account change.
function admitOriginalWindowsBuilder(){need(arguments.length===0&&process.platform==='win32'&&process.arch==='x64');custody.admitCanonicalWindowsQueues(repo);probe('identity');}
module.exports={parse,vendor,produce,admitOriginalWindowsBuilder};
if(require.main===module){
 let action,input;
 if(process.argv.length===4&&process.argv[2]==='--qualification-worker'){input=parseWorker(JSON.parse(read(canonical(process.argv[3]),16384)));action=()=>qualificationWorker(input);}
 else{need(process.argv.length===3);input=parse(JSON.parse(read(canonical(process.argv[2]),16384)));action=()=>produce(input);}
 void action().then(value=>console.log(JSON.stringify(value))).catch(()=>{console.error('Windows portable Git production denied; owned partials preserved');process.exitCode=1;});
}
