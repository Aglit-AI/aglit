'use strict';
// The current OS user block a fresh original scheduled task receives. This is
// explicitly not an unavailable historical process-environment capture.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {execFileSync}=require('node:child_process');
const files=require('../../../scripts/deploy/pipeline-windows-private.cjs');
const {writePrivateWindowsFile}=require('../../../scripts/deploy/customer-controller-windows-custody.cjs');
const sha=value=>crypto.createHash('sha256').update(typeof value==='string'||Buffer.isBuffer(value)?value:JSON.stringify(value)).digest('hex');
const SID='S-1-5-21-1778931381-4266543411-850914771-1001';
const root='C:\\Users\\shiki\\.aglit-ai\\package-cd-eglit-fc33c45b-a533-4736-8a9a-8ed342c41f41\\state\\launch-contexts';
const need=(v,m)=>{if(!v)throw Error(m);};
const nativeScript=String.raw`
$ErrorActionPreference='Stop';[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false);[Console]::InputEncoding=[Text.UTF8Encoding]::new($false);$r=[Console]::In.ReadToEnd()|ConvertFrom-Json
$i=[Security.Principal.WindowsIdentity]::GetCurrent();$p=[Security.Principal.WindowsPrincipal]::new($i)
if($i.User.Value -cne 'S-1-5-21-1778931381-4266543411-850914771-1001' -or $p.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator) -or (Get-CimInstance Win32_ComputerSystemProduct).UUID.ToLowerInvariant() -cne '89a8789a-a446-7914-ad3d-d843ae4e4089'){throw 'Original Limited physical task user required'}
Add-Type -TypeDefinition @'
using System;using System.Runtime.InteropServices;using System.Collections.Generic;
public static class AglitOriginalUserEnvironment {
 [DllImport("userenv.dll",SetLastError=true)]static extern bool CreateEnvironmentBlock(out IntPtr block,IntPtr token,bool inherit);
 [DllImport("userenv.dll")]static extern bool DestroyEnvironmentBlock(IntPtr block);
 public static Dictionary<string,string> Read(IntPtr token){IntPtr block;if(!CreateEnvironmentBlock(out block,token,false))throw new Exception("Original user block unavailable");
  try{var result=new Dictionary<string,string>(StringComparer.OrdinalIgnoreCase);long offset=0;int bytes=0;
   while(Marshal.ReadInt16(block,(int)offset)!=0){if(result.Count>=512||offset>=262144)throw new Exception("Bounded user block required");
    string item=Marshal.PtrToStringUni(IntPtr.Add(block,(int)offset));if(item==null||item.Length>32768)throw new Exception("Invalid user entry");offset+=(item.Length+1)*2;bytes+=item.Length*2;if(bytes>262144)throw new Exception("Bounded user block required");
    int split=item.IndexOf('=');if(split<=0)throw new Exception("Unexpected task user environment name");string key=item.Substring(0,split);if(result.ContainsKey(key))throw new Exception("Duplicate user environment name");result.Add(key,item.Substring(split+1));
   }return result;
  }finally{DestroyEnvironmentBlock(block);}}
}
'@
$environment=[AglitOriginalUserEnvironment]::Read($i.Token)
[pscustomobject]@{sid=$i.User.Value;environment=$environment}|ConvertTo-Json -Depth 4 -Compress
`;
function assertOriginalWindowsLimitedHost(){
 need(process.platform==='win32'&&process.arch==='x64','Original Limited physical host required');
 const script=String.raw`$ErrorActionPreference='Stop';$i=[Security.Principal.WindowsIdentity]::GetCurrent();$p=[Security.Principal.WindowsPrincipal]::new($i);if($i.User.Value -cne 'S-1-5-21-1778931381-4266543411-850914771-1001' -or $p.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator) -or (Get-CimInstance Win32_ComputerSystemProduct).UUID.ToLowerInvariant() -cne '89a8789a-a446-7914-ad3d-d843ae4e4089'){throw 'Original Limited physical host required'};[Console]::Write('limited-original')`;
 const raw=execFileSync('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],{stdio:['ignore','pipe','pipe'],timeout:15000,maxBuffer:4096,env:{SystemRoot:'C:\\Windows',WINDIR:'C:\\Windows',PATH:'C:\\Windows\\System32',PSModulePath:'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\Modules'}});
 need(raw.toString('utf8').trim()==='limited-original','Original Limited physical host required');return true;
}
function baseline({path:taskPath,node,taskBindingSha256}){
 need(process.platform==='win32'&&process.arch==='x64'&&typeof taskPath==='string'&&!/[\0\r\n]/.test(taskPath)&&taskPath.length<=32768&&typeof node==='string'&&path.isAbsolute(node)&&/^[a-f0-9]{64}$/.test(taskBindingSha256||''),'Original task action context required');
 const raw=execFileSync('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(nativeScript,'utf16le').toString('base64')],{input:'{}',stdio:['pipe','pipe','pipe'],timeout:30000,maxBuffer:1048576,env:{USERPROFILE:'C:\\Users\\shiki',TEMP:'C:\\Users\\shiki\\AppData\\Local\\Temp',TMP:'C:\\Users\\shiki\\AppData\\Local\\Temp',SystemRoot:'C:\\Windows',WINDIR:'C:\\Windows',PATH:'C:\\Windows\\System32',PSModulePath:'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\Modules'}});
 let value;try{value=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(raw).replace(/^\uFEFF/,''));}finally{raw.fill(0);}
 need(value.sid===SID&&value.environment&&typeof value.environment==='object'&&!Array.isArray(value.environment),'Actual original user environment required');
 const entries=Object.entries(value.environment),names=new Set();need(entries.length>0&&entries.length<=512,'Bounded task user environment required');
 for(const [key,text] of entries){need(/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(key)&&typeof text==='string'&&!text.includes('\0')&&text.length<=32768&&!names.has(key.toUpperCase()),'Unexpected task user environment');names.add(key.toUpperCase());}
 const withoutPath=entries.filter(([key])=>key.toUpperCase()!=='PATH');const environment=Object.fromEntries([...withoutPath,['PATH',taskPath]].sort(([a],[b])=>a.localeCompare(b,'en')));
 need(Buffer.byteLength(JSON.stringify(environment))<=49152,'Bounded private task environment required');
 const environmentNames=Object.keys(environment),namesSha256=sha(environmentNames);
 return {packet:{version:1,kind:'aglit-original-windows-task-user-context-v1',sid:SID,taskBindingSha256,executable:node,environment,namesSha256},summary:{kind:'current-original-task-user-environment',historicalProcessCapture:false,executable:node,environmentNames,namesSha256,environmentSha256:sha(environment),taskBindingSha256}};
}
function inspectOriginalWindowsTaskContext(input){return baseline(input).summary;}
async function captureOriginalWindowsTaskContext(input){
 const {packet,summary}=baseline(input);await files.ensurePrivateDirectory(root);const bytes=Buffer.from(JSON.stringify(packet));
 try{const digest=sha(bytes),file=path.join(root,digest+'.json');if(fs.existsSync(file))need(files.heldPrivateBytes(file,65536).equals(bytes),'Original task context collision');else{writePrivateWindowsFile(file,bytes);files.heldPrivateBytes(file,65536);}
 return {...summary,reference:{path:file,sha256:digest,namesSha256:packet.namesSha256,deviceId:'ecc0ab8810cb1ebf'}};
 }finally{bytes.fill(0);}
}
function readOriginalWindowsTaskContext(reference,{reviewedNamesSha256}={}){
 need(process.platform==='win32'&&reference?.deviceId==='ecc0ab8810cb1ebf'&&/^[a-f0-9]{64}$/.test(reference.sha256||'')&&reference.path===path.join(root,reference.sha256+'.json')&&reference.namesSha256===reviewedNamesSha256,'Reviewed original physical task context required');files.admitPrivateDirectory(root);
 const bytes=files.heldPrivateBytes(reference.path,65536);try{need(sha(bytes)===reference.sha256,'Original task private context changed');const value=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
 need(value.version===1&&value.kind==='aglit-original-windows-task-user-context-v1'&&value.sid===SID&&sha(Object.keys(value.environment||{}))===reviewedNamesSha256,'Original task context binding differs');
 const current=baseline({path:value.environment.PATH,node:value.executable,taskBindingSha256:value.taskBindingSha256});need(sha(current.packet)===reference.sha256,'Current original task user environment changed; review a new native handoff');
 return {executable:value.executable,environment:current.packet.environment,environmentSha256:current.summary.environmentSha256,reference:{...reference}};
 }finally{bytes.fill(0);}
}
module.exports={inspectOriginalWindowsTaskContext,captureOriginalWindowsTaskContext,readOriginalWindowsTaskContext,assertOriginalWindowsLimitedHost};
