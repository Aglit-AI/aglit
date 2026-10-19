import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
import { inspectManagedExtensionNative } from '../../chrome-extension/managed-unpacked.cjs';
import type { ManagedExtensionLiveObservation } from './desktop-webauthn-bridge';

type Runtime = {deviceId:string;generationId:string;sourceCommit:string;pid:number};
const sha = (value: string) => crypto.createHash('sha256').update(value).digest('hex');
// Same stable native birth representation is re-read by the admitted reader.
function nativeBirth(): string {
  if (process.platform === 'win32') return execFileSync(
    'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
    ['-NoProfile','-NonInteractive','-Command',
      "$ErrorActionPreference='Stop';$p=Get-CimInstance Win32_Process -Filter ('ProcessId='+$env:AGLIT_EXTENSION_PID);if(!$p){exit 1};[Console]::Out.Write($p.CreationDate.ToUniversalTime().ToString('o'))"],
    {env:{...process.env,AGLIT_EXTENSION_PID:String(process.pid)},encoding:'utf8',timeout:5000,maxBuffer:4096,windowsHide:true}).trim();
  return execFileSync('/bin/ps',['-p',String(process.pid),'-o','lstart='],
    {env:{...process.env,LC_ALL:'C'},encoding:'utf8',timeout:5000,maxBuffer:4096}).trim();
}

/** Only the promoted managed runtime publishes. No SDK route or renderer command. */
export function startManagedExtensionObservation(options: {
  resourcesPath:string;userDataPath:string;
  activeRuntime:()=>Promise<Runtime|null>;
  observe:()=>Promise<ManagedExtensionLiveObservation>;
}):()=>void {
  const destination = path.join(options.userDataPath,'ipc','managed-extension-observation.json');
  let stopped = false, running = false, ownedGeneration: string | null = null, birthDigest: string | null = null;
  const removeOwned = () => {
    try {
      const st=fs.lstatSync(destination);
      if (!st.isFile() || st.isSymbolicLink() || st.size>16384) return;
      const prior=JSON.parse(fs.readFileSync(destination,'utf8'));
      const current=fs.lstatSync(destination);
      if (current.ino===st.ino && current.dev===st.dev && current.mtimeMs===st.mtimeMs &&
          prior.runtimePid===process.pid && prior.runtimeBirthDigest===birthDigest && prior.generationId===ownedGeneration) fs.unlinkSync(destination);
    } catch { /* Never remove another generation's observation. */ }
  };
  const poll = async () => {
    if (stopped || running) return;
    running=true;
    let temporary: string | null = null;
    try {
      const runtime=await options.activeRuntime();
      if (!runtime || runtime.pid!==process.pid || stopped) { removeOwned(); return; }
      ownedGeneration=runtime.generationId;
      if (!birthDigest) { const birth=nativeBirth(); if (!birth) throw Error('Native birth unavailable'); birthDigest=sha(birth); }
      const packaged=inspectManagedExtensionNative({mode:'package',resourcesPath:options.resourcesPath,userDataPath:options.userDataPath});
      const live=await options.observe();
      const after=await options.activeRuntime();
      if (stopped || JSON.stringify(after)!==JSON.stringify(runtime) || live.extensionId!==packaged.extensionId ||
          live.extensionVersion!==packaged.version || Date.now()-live.checkedAt>10000 ||
          JSON.stringify(inspectManagedExtensionNative({mode:'package',resourcesPath:options.resourcesPath,userDataPath:options.userDataPath}))!==JSON.stringify(packaged)) throw Error('Native owner or package changed');
      const envelope={kind:'aglit-managed-extension-native-observation-v1',checkedAt:Date.now(),
        deviceId:runtime.deviceId,generationId:runtime.generationId,sourceCommit:runtime.sourceCommit,
        runtimePid:process.pid,runtimeBirthDigest:birthDigest,package:packaged,live,profileAuthority:'unproven'};
      const ipc=path.dirname(destination), st=fs.lstatSync(ipc);
      if (!st.isDirectory() || st.isSymbolicLink() || fs.realpathSync(ipc)!==ipc ||
          process.platform!=='win32' && (st.uid!==process.getuid!() || (st.mode&0o077)!==0)) throw Error('Private native IPC required');
      temporary=destination+'.'+crypto.randomUUID()+'.tmp';
      const fd=fs.openSync(temporary,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|(fs.constants.O_NOFOLLOW||0),0o600);
      try { fs.writeFileSync(fd,JSON.stringify(envelope)+'\n');fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
      if (stopped) throw Error('Native observer stopped');
      fs.renameSync(temporary,destination); temporary=null;
    } catch { removeOwned(); }
    finally { if (temporary) { try {fs.unlinkSync(temporary);} catch {} } running=false; }
  };
  const timer=setInterval(()=>{void poll();},30000);timer.unref();
  void poll();
  return ()=>{stopped=true;clearInterval(timer);removeOwned();};
}
