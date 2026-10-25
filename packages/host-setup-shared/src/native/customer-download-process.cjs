'use strict';
// Native process selectors only. A PID/birth digest is not an execution grant.
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process'),crypto=require('node:crypto');
const hash=b=>crypto.createHash('sha256').update(b).digest('hex');
function processIdentity(pid){
 if(!Number.isSafeInteger(pid)||pid<1)throw Error('Original native process required');
 let record;
 if(process.platform==='darwin'){
  const query=field=>cp.execFileSync('/bin/ps',['-p',String(pid),'-o',field+'='],{encoding:'utf8',timeout:5000,maxBuffer:4096,env:{...process.env,LC_ALL:'C'}}).trim();
  // ps comm may be a mutable short name (for example Node's process title).
  // Query the selected PID's kernel image; never infer another PID from this process.
  const image=()=>cp.execFileSync('/usr/bin/python3',['-I','-B','-c',String.raw`import ctypes,sys
query=ctypes.CDLL('/usr/lib/libproc.dylib',use_errno=True).proc_pidpath
query.argtypes=[ctypes.c_int,ctypes.c_void_p,ctypes.c_uint32];query.restype=ctypes.c_int
buffer=ctypes.create_string_buffer(4096);count=query(int(sys.argv[1]),buffer,len(buffer))
if not 0<count<len(buffer):raise RuntimeError('Original native process image required')
sys.stdout.write(buffer.value.decode('utf8'))`,String(pid)],{encoding:'utf8',timeout:5000,maxBuffer:4096});
  const birth=query('lstart'),executable=image(),uid=Number(query('uid')),ppid=Number(query('ppid'));
  if(birth!==query('lstart')||executable!==image()||uid!==Number(query('uid'))||ppid!==Number(query('ppid'))||!birth||!path.isAbsolute(executable)||!Number.isSafeInteger(uid)||uid!==process.getuid()||!Number.isSafeInteger(ppid))throw Error('Original native process owner required');
  record={platform:'darwin',pid,ppid,birth,executable:fs.realpathSync(executable),owner:String(uid)};
 }else if(process.platform==='win32'){
  if(!process.env.SystemRoot||! /^[A-Za-z]:\\[^\r\n]+$/.test(process.env.SystemRoot))throw Error('Native Windows process required');
  const source=String.raw`$ErrorActionPreference='Stop';$r=[Console]::In.ReadToEnd()|ConvertFrom-Json;$p=Get-CimInstance Win32_Process -Filter ('ProcessId='+[int]$r.pid);if(!$p){throw 'Original native process required'};$o=Invoke-CimMethod -InputObject $p -MethodName GetOwnerSid;$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value;$again=Get-CimInstance Win32_Process -Filter ('ProcessId='+[int]$r.pid);if(!$again -or $again.CreationDate.ToUniversalTime().ToString('o') -cne $p.CreationDate.ToUniversalTime().ToString('o') -or $again.ExecutablePath -cne $p.ExecutablePath){throw 'Original native process changed'};if($o.ReturnValue -ne 0 -or $o.Sid -ne $sid -or !$p.ExecutablePath){throw 'Original native owner required'};[pscustomobject]@{platform='win32';pid=[int]$p.ProcessId;ppid=[int]$p.ParentProcessId;birth=$p.CreationDate.ToUniversalTime().ToString('o');executable=$p.ExecutablePath;owner=$sid}|ConvertTo-Json -Compress`;
  record=JSON.parse(cp.execFileSync(path.win32.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'),['-NoLogo','-NoProfile','-NonInteractive','-Command',source],{encoding:'utf8',input:JSON.stringify({pid}),timeout:10000,maxBuffer:4096,windowsHide:true}));
  if(record.pid!==pid||!Number.isSafeInteger(record.ppid)||typeof record.birth!=='string'||!path.win32.isAbsolute(record.executable))throw Error('Original native process identity required');
  record.executable=fs.realpathSync(record.executable);
 }else throw Error('Native customer platform required');
 return Object.freeze({...record,birthDigest:hash(record.birth)});
}
function hashFile(file){
 const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW),hash=crypto.createHash('sha256'),buffer=Buffer.alloc(1024*1024);
 const stamp=s=>[s.dev,s.ino,s.nlink,s.size,s.mtimeMs,s.ctimeMs].join(':');
 try{const s=fs.fstatSync(fd);if(!s.isFile()||s.nlink!==1||fs.realpathSync(file)!==path.resolve(file))throw Error('Original native file required');let n;while((n=fs.readSync(fd,buffer,0,buffer.length,null)))hash.update(buffer.subarray(0,n));if(stamp(s)!==stamp(fs.fstatSync(fd))||stamp(s)!==stamp(fs.lstatSync(file)))throw Error('Native file changed');return hash.digest('hex');}finally{buffer.fill(0);fs.closeSync(fd);}
}
module.exports={processIdentity,hashFile};
