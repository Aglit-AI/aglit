'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {execFile,execFileSync}=require('node:child_process');
const runFile=require('node:util').promisify(execFile);
const desktopEnvironment=require('../../../../shared/desktop-environment.cjs');
let mounted;
class WindowsProcessProbeUnavailable extends Error {}
async function occurrence(pid){
 if(!Number.isSafeInteger(pid)||pid<1)throw Error('Native scheduler process required');
 if(process.platform==='win32'){
  if(pid!==process.pid)throw Error('Original Windows scheduler process required');
  const ps=path.join(process.env.SystemRoot||'C:\\Windows','System32/WindowsPowerShell/v1.0/powershell.exe');
  const script='$ErrorActionPreference="Stop";$p=Get-Process -Id '+pid+';[ordered]@{pid=$p.Id;birth=$p.StartTime.ToUniversalTime().Ticks.ToString();executable=$p.Path;security=(Get-Acl -LiteralPath $p.Path).Sddl;owner=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value}|ConvertTo-Json -Compress';
  let stdout;
  try {
   ({stdout}=await runFile(ps,['-NoProfile','-NonInteractive','-Command',script],{encoding:'utf8',timeout:15000,maxBuffer:8192,windowsHide:true}));
  } catch (error) {
   if (!error.killed) throw error;
   throw new WindowsProcessProbeUnavailable('Windows scheduler process query timed out');
  }
  try { return JSON.parse(stdout); }
  catch (error) {
   if (!(error instanceof SyntaxError)) throw error;
   throw new WindowsProcessProbeUnavailable('Windows scheduler process query returned incomplete JSON');
  }
 }
 // Asynchronous: a synchronous spawn here stalled every request on the main thread.
 if(process.platform==='linux'){
  // Linux ps truncates comm to 15 characters; /proc/<pid>/exe names the exact binary.
  const value=(await runFile('/bin/ps',['-ww','-p',String(pid),'-o','uid=,lstart='],{encoding:'utf8',timeout:2000,maxBuffer:8192,env:{...process.env,LC_ALL:'C'}})).stdout.trim();
  const match=/^(\d+)\s+(.{24})$/.exec(value);
  if(!match||Number(match[1])!==process.getuid())throw Error('Original scheduler process owner required');
  return {pid,birth:match[2],executable:fs.realpathSync('/proc/'+pid+'/exe'),owner:Number(match[1])};
 }
 const value=(await runFile('/bin/ps',['-ww','-p',String(pid),'-o','uid=,lstart=,comm='],{encoding:'utf8',timeout:2000,maxBuffer:8192,env:{...process.env,LC_ALL:'C'}})).stdout.trim();
 const match=/^(\d+)\s+(.{24})\s+(.+)$/.exec(value);
 if(!match||Number(match[1])!==process.getuid())throw Error('Original scheduler process owner required');
 return {pid,birth:match[2],executable:fs.realpathSync(match[3]),owner:Number(match[1])};
}
function directory(file){
 const s=fs.lstatSync(file);
 if(!s.isDirectory()||s.isSymbolicLink()||fs.realpathSync(file)!==file)throw Error('Private scheduler profile required');
 if(process.platform!=='win32'&&(s.uid!==process.getuid()||s.mode&0o077))throw Error('Private scheduler profile owner required');
 return [s.dev,s.ino];
}
const fileStamp=stat=>[stat.dev,stat.ino,stat.size,stat.mtimeMs,stat.ctimeMs];
let cachedBinary;
async function windowsBinaryIdentity(file,stat,security){
 if(typeof security!=='string'||!security)throw Error('Native scheduler file security required');
 const stamp=JSON.stringify(fileStamp(stat));
 if(cachedBinary?.file!==file||cachedBinary.stamp!==stamp){
  const hash=crypto.createHash('sha256');
  for await(const chunk of fs.createReadStream(file))hash.update(chunk);
  if(JSON.stringify(fileStamp(fs.statSync(file)))!==stamp)throw Error('Native scheduler binary changed during verification');
  cachedBinary={file,stamp,digest:hash.digest('hex')};
 }
 // NTFS assigning an object ID changes ctime even when the loaded executable
 // is identical. Rehash on metadata changes and compare the verified contents.
 return [stat.dev,stat.ino,stat.size,stat.mtimeMs,stat.nlink,security,cachedBinary.digest];
}
/** Read-only native facts, not an execution capability. */
async function inspect(profile,executable,pid=process.pid){
 const root=path.dirname(profile),scope=desktopEnvironment.packagedDescriptor();
 const separateWindowsRuntime=process.platform==='win32'&&!scope&&path.basename(root)==='Aglit Computer Use Runtime';
 if(path.basename(profile)!==(scope?.profileName??'profile')||(path.basename(root)!==(scope?.productName??'Aglit Computer Use')&&!separateWindowsRuntime))
  throw Error('Dedicated installed profile required');
 if(fs.existsSync(path.join(root,'uninstalling.json')))throw Error('Computer Use is uninstalling');
 const dirs=[directory(root),directory(profile)],file=path.join(root,'installation.json');let bytes,stamp;
 if(process.platform==='win32'){
  const custody=require('../../../../../../scripts/deploy/customer-controller-windows-custody.cjs');
  stamp=fileStamp(fs.lstatSync(file));
  bytes=await custody.readSchedulerInstallation(profile);
 }
 else {const before=fs.lstatSync(file);if(!before.isFile()||before.isSymbolicLink()||before.uid!==process.getuid()||before.nlink!==1||before.mode&0o077||before.size>65536)throw Error('Private installed selection required');const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);try{const held=fs.fstatSync(fd);if(held.ino!==before.ino||held.dev!==before.dev)throw Error('Installed selection changed');bytes=fs.readFileSync(fd);const after=fs.fstatSync(fd),named=fs.lstatSync(file);if(after.ino!==named.ino||after.dev!==named.dev||after.mtimeMs!==before.mtimeMs||after.ctimeMs!==before.ctimeMs)throw Error('Installed selection changed');stamp=fileStamp(after);}finally{fs.closeSync(fd);}}
 const selected=JSON.parse(bytes);
 if(selected.kind!=='aglit-computer-use-installation-v1'||selected.root!==root||selected.profile!==profile||
    (selected.environment??'production')!==(scope?.environment??'production')||
    typeof selected.executable!=='string'||fs.realpathSync(selected.executable)!==fs.realpathSync(executable))
  throw Error('Current installed scheduler executable required');
 const native=await occurrence(pid);
 if(native.pid!==pid||fs.realpathSync(native.executable)!==fs.realpathSync(executable))throw Error('Native scheduler executable differs');
 // Windows custody runs off-thread. Reject path replacement while the proof was in flight.
 if(process.platform==='win32'&&(fs.existsSync(path.join(root,'uninstalling.json'))||
    JSON.stringify(dirs)!==JSON.stringify([directory(root),directory(profile)])||
    JSON.stringify(stamp)!==JSON.stringify(fileStamp(fs.lstatSync(file)))))throw Error('Installed scheduler snapshot changed');
 const binary=fs.statSync(executable);if(!binary.isFile())throw Error('Native scheduler binary required');
 const binaryIdentity=process.platform==='win32'?await windowsBinaryIdentity(executable,binary,native.security):fileStamp(binary);
 return {profile,executable:fs.realpathSync(executable),pid,birth:native.birth,owner:native.owner,stamp:JSON.stringify([dirs,stamp,binaryIdentity,crypto.createHash('sha256').update(bytes).digest('hex')])};
}
function nativeApp(){const app=require('electron').app;if(!app||process.type!=='browser'||!app.isPackaged||!app.isReady()||!app.hasSingleInstanceLock()||!process.argv.includes('--computer-use')||['AGLIT_DEPLOY_GENERATION_ID','AGLIT_SUPERVISED_GENERATION','AGLIT_RUNTIME_SUPERVISOR_PORT','AGLIT_REMOTE_ACCESS_DEVICE_ID'].some(key=>!!process.env[key])||process.env.AGLIT_LOCAL_GUEST==='1')throw Error('Verified installed Computer Use primary required');return app;}
/** Called only at the native bootstrap's verified installation boundary. */
async function mount(profile){
 if(mounted)throw Error('Computer Use scheduler owner already mounted');
 const app=nativeApp();if(fs.realpathSync(app.getPath('userData'))!==profile)throw Error('Native primary profile differs');
 let facts;
 try { facts=await inspect(profile,app.getPath('exe')); }
 catch (error) {
  const timedOut = process.platform==='win32' && error?.code==='AGLIT_WINDOWS_CUSTODY_TIMEOUT';
  if (!timedOut && !(error instanceof WindowsProcessProbeUnavailable)) throw error;
  // No owner is mounted, so qualifies() denies all scheduler work.
  console.warn('[Computer Use] Scheduler unavailable:',error.message);
  return ()=>{};
 }
 if(mounted||nativeApp()!==app||fs.realpathSync(app.getPath('userData'))!==profile)throw Error('Native primary profile differs');
 const root=path.dirname(profile);if(!facts.executable.startsWith(root+path.sep))throw Error('Installed native application required');
 const owner={facts,app};mounted=owner;return()=>{if(mounted===owner)mounted=undefined;};
}
// On Windows one proof starts two PowerShell processes (the custody read and
// the process facts): about four seconds on Joe, longer in a VM. The scheduler
// asks on every tick and each chat launch, so an idle computer always had one
// running. The process facts cannot change while this process lives. The
// installed selection and the executable change only together with their NTFS
// stamps, since new content or a new ACL moves size, mtime or ctime. Reuse a
// passed proof for five minutes while those stamps and both directories hold.
// Any difference, or uninstalling.json, runs the full proof again.
const WINDOWS_PROOF_REUSE_MS=300000;
let passed;
function windowsProofStamp(profile,executable){
 const root=path.dirname(profile);
 return JSON.stringify([directory(root),directory(profile),fileStamp(fs.lstatSync(path.join(root,'installation.json'))),
  fileStamp(fs.statSync(executable)),fs.existsSync(path.join(root,'uninstalling.json'))]);
}
async function qualifies(profile){
 const owner=mounted;if(!owner||owner.facts.profile!==profile)return false;
 try{
  const app=nativeApp();
  if(app!==owner.app||fs.realpathSync(app.getPath('userData'))!==profile)return false;
  const executable=app.getPath('exe'),reuse=process.platform==='win32';
  const before=reuse?windowsProofStamp(profile,executable):undefined;
  if(reuse&&passed&&passed.owner===owner&&passed.stamp===before){
   const age=Date.now()-passed.at;
   if(age>=0&&age<WINDOWS_PROOF_REUSE_MS)return true;
  }
  passed=undefined;
  const facts=await inspect(profile,executable);
  const same=mounted===owner&&nativeApp()===app&&fs.realpathSync(app.getPath('userData'))===profile&&
   JSON.stringify(facts)===JSON.stringify(owner.facts);
  if(same&&reuse&&windowsProofStamp(profile,executable)===before)passed={owner,stamp:before,at:Date.now()};
  return same;
 }catch{return false;}
}
module.exports={inspect,mount,qualifies};
