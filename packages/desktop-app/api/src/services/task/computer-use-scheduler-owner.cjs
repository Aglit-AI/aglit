'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {execFileSync}=require('node:child_process');
const desktopEnvironment=require('../../../../shared/desktop-environment.cjs');
let mounted;
function occurrence(pid){
 if(!Number.isSafeInteger(pid)||pid<1)throw Error('Native scheduler process required');
 if(process.platform==='win32'){
  if(pid!==process.pid)throw Error('Original Windows scheduler process required');
  const ps=path.join(process.env.SystemRoot||'C:\\Windows','System32/WindowsPowerShell/v1.0/powershell.exe');
  const script='$ErrorActionPreference="Stop";$p=Get-Process -Id '+pid+';[ordered]@{pid=$p.Id;birth=$p.StartTime.ToUniversalTime().Ticks.ToString();executable=$p.Path;owner=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value}|ConvertTo-Json -Compress';
  return JSON.parse(execFileSync(ps,['-NoProfile','-NonInteractive','-Command',script],{encoding:'utf8',timeout:3000,maxBuffer:8192}));
 }
 const value=execFileSync('/bin/ps',['-ww','-p',String(pid),'-o','uid=,lstart=,comm='],{encoding:'utf8',timeout:2000,maxBuffer:8192,env:{...process.env,LC_ALL:'C'}}).trim();
 const match=/^(\d+)\s+(.{24})\s+(.+)$/.exec(value);
 if(!match||Number(match[1])!==process.getuid())throw Error('Original scheduler process owner required');
 return {pid,birth:match[2],executable:fs.realpathSync(match[3]),owner:Number(match[1])};
}
function directory(file){
 const s=fs.lstatSync(file);if(!s.isDirectory()||s.isSymbolicLink()||fs.realpathSync(file)!==file)throw Error('Private scheduler profile required');
 if(process.platform==='win32')require('../../../../../../scripts/deploy/pipeline-windows-private.cjs').admitPrivateDirectory(file);
 else if(s.uid!==process.getuid()||s.mode&0o077)throw Error('Private scheduler profile owner required');
 return [s.dev,s.ino];
}
/** Read-only native facts, not an execution capability. */
function inspect(profile,executable,pid=process.pid){
 const root=path.dirname(profile),scope=desktopEnvironment.packagedDescriptor();
 if(path.basename(profile)!==(scope?.profileName??'profile')||path.basename(root)!==(scope?.productName??'Aglit Computer Use'))
  throw Error('Dedicated installed profile required');
 if(fs.existsSync(path.join(root,'uninstalling.json')))throw Error('Computer Use is uninstalling');
 const dirs=[directory(root),directory(profile)],file=path.join(root,'installation.json');let bytes,stamp;
 if(process.platform==='win32'){bytes=require('../../../../../../scripts/deploy/pipeline-windows-private.cjs').heldPrivateBytes(file,65536);const s=fs.lstatSync(file);stamp=[s.dev,s.ino,s.size,s.mtimeMs,s.ctimeMs];}
 else {const before=fs.lstatSync(file);if(!before.isFile()||before.isSymbolicLink()||before.uid!==process.getuid()||before.nlink!==1||before.mode&0o077||before.size>65536)throw Error('Private installed selection required');const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);try{const held=fs.fstatSync(fd);if(held.ino!==before.ino||held.dev!==before.dev)throw Error('Installed selection changed');bytes=fs.readFileSync(fd);const after=fs.fstatSync(fd),named=fs.lstatSync(file);if(after.ino!==named.ino||after.dev!==named.dev||after.mtimeMs!==before.mtimeMs||after.ctimeMs!==before.ctimeMs)throw Error('Installed selection changed');stamp=[after.dev,after.ino,after.size,after.mtimeMs,after.ctimeMs];}finally{fs.closeSync(fd);}}
 const selected=JSON.parse(bytes);
 if(selected.kind!=='aglit-computer-use-installation-v1'||selected.root!==root||selected.profile!==profile||
    (selected.environment??'production')!==(scope?.environment??'production')||
    typeof selected.executable!=='string'||fs.realpathSync(selected.executable)!==fs.realpathSync(executable))
  throw Error('Current installed scheduler executable required');
 const native=occurrence(pid);if(native.pid!==pid||fs.realpathSync(native.executable)!==fs.realpathSync(executable))throw Error('Native scheduler executable differs');
 const binary=fs.statSync(executable);if(!binary.isFile())throw Error('Native scheduler binary required');
 return {profile,executable:fs.realpathSync(executable),pid,birth:native.birth,owner:native.owner,stamp:JSON.stringify([dirs,stamp,[binary.dev,binary.ino,binary.size,binary.mtimeMs,binary.ctimeMs],crypto.createHash('sha256').update(bytes).digest('hex')])};
}
function nativeApp(){const app=require('electron').app;if(!app||process.type!=='browser'||!app.isPackaged||!app.isReady()||!app.hasSingleInstanceLock()||!process.argv.includes('--computer-use')||['AGLIT_DEPLOY_GENERATION_ID','AGLIT_SUPERVISED_GENERATION','AGLIT_RUNTIME_SUPERVISOR_PORT','AGLIT_MANAGED_DEVICE_ID','AGLIT_REMOTE_ACCESS_DEVICE_ID'].some(key=>!!process.env[key])||process.env.AGLIT_LOCAL_GUEST==='1'||process.env.AGLIT_MANAGED_DEVICE==='1')throw Error('Verified installed Computer Use primary required');return app;}
/** Called only at the native bootstrap's verified installation boundary. */
function mount(profile){
 if(mounted)throw Error('Computer Use scheduler owner already mounted');
 const app=nativeApp();if(fs.realpathSync(app.getPath('userData'))!==profile)throw Error('Native primary profile differs');
 const facts=inspect(profile,app.getPath('exe'));
 const root=path.dirname(profile);if(!facts.executable.startsWith(root+path.sep))throw Error('Installed native application required');
 const owner={facts,app};mounted=owner;return()=>{if(mounted===owner)mounted=undefined;};
}
function qualifies(profile){
 const owner=mounted;if(!owner||owner.facts.profile!==profile)return false;
 try{const app=nativeApp();if(app!==owner.app||fs.realpathSync(app.getPath('userData'))!==profile||JSON.stringify(inspect(profile,app.getPath('exe')))!==JSON.stringify(owner.facts))throw Error('Native scheduler owner changed');return mounted===owner;}catch{return false;}
}
module.exports={inspect,mount,qualifies};
