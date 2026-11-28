import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { isPrivateCustomerProfile, customerHostConfiguredProfile } from '../../desktop-app/electron/customer-host-package';

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const rejected = () => new Error('Native adopted host update handoff unavailable');

/** Local Windows pipe uses an explicit native owner ACL and rejects network
 * clients before authentication. The helper receives capabilities only through
 * its private anonymous stdin; no credential is in argv/environment or a log. */
const windowsPipe = String.raw`
$ErrorActionPreference='Stop'
try{
$controlReader=New-Object IO.StreamReader([Console]::OpenStandardInput(),(New-Object Text.UTF8Encoding($false,$true)),4096,$true)
$c=$controlReader.ReadLine()|ConvertFrom-Json
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User
if($sid.Value -cnotmatch '^S-1-5-21-(\d+-){3}\d+$' -or $c.endpoint -cnotmatch '^\\\\\.\\pipe\\aglit-host-update-[a-f0-9]{64}$'){throw 'Native pipe required'}
$acl=New-Object System.IO.Pipes.PipeSecurity
$acl.SetOwner($sid);$acl.SetAccessRuleProtection($true,$false)
foreach($who in @($sid,(New-Object Security.Principal.SecurityIdentifier('S-1-5-18')))){$acl.AddAccessRule((New-Object System.IO.Pipes.PipeAccessRule($who,[System.IO.Pipes.PipeAccessRights]::FullControl,[Security.AccessControl.AccessControlType]::Allow)))}
Add-Type -TypeDefinition @'
using System; using System.ComponentModel; using System.Runtime.InteropServices; using System.IO.Pipes; using Microsoft.Win32.SafeHandles;
public static class AglitPrivateUpdatePipe {
 [StructLayout(LayoutKind.Sequential)] private struct Attributes { public int Length; public IntPtr Descriptor; [MarshalAs(UnmanagedType.Bool)] public bool Inherit; }
 [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] private static extern SafePipeHandle CreateNamedPipe(string name,uint open,uint mode,uint instances,uint output,uint input,uint timeout,ref Attributes attributes);
 public static async System.Threading.Tasks.Task<string> ReadBounded(NamedPipeServerStream pipe) {
  var bytes=new System.Collections.Generic.List<byte>();var one=new byte[1];
  while(await pipe.ReadAsync(one,0,1)>0){if(one[0]==10)return new System.Text.UTF8Encoding(false,true).GetString(bytes.ToArray()).TrimEnd('\r');if(bytes.Count>=4096)throw new System.IO.IOException();bytes.Add(one[0]);}
  return null;
 }
 public static NamedPipeServerStream Create(string name,byte[] descriptor) {
  var pin=GCHandle.Alloc(descriptor,GCHandleType.Pinned);
  try { var attributes=new Attributes { Length=Marshal.SizeOf(typeof(Attributes)),Descriptor=pin.AddrOfPinnedObject(),Inherit=false };
   var handle=CreateNamedPipe(name,0x40080003,8,1,4096,4096,0,ref attributes);
   if(handle.IsInvalid)throw new Win32Exception(Marshal.GetLastWin32Error());
   return new NamedPipeServerStream(PipeDirection.InOut,true,false,handle);
  } finally { pin.Free(); }
 }
}
'@
$pipe=[AglitPrivateUpdatePipe]::Create($c.endpoint,$acl.GetSecurityDescriptorBinaryForm())
try{
 [Console]::Out.WriteLine(([pscustomobject]@{kind='ready';sid=$sid.Value;pid=$PID;creationTicks=([Diagnostics.Process]::GetCurrentProcess().StartTime.ToUniversalTime().Ticks.ToString());executable=([Diagnostics.Process]::GetCurrentProcess().MainModule.FileName)}|ConvertTo-Json -Compress));[Console]::Out.Flush()
 $control=$controlReader.ReadLineAsync()
 while($true){
  $waiting=$pipe.WaitForConnectionAsync()
  while(!$waiting.IsCompleted){if($control.IsCompleted){return};Start-Sleep -Milliseconds 50}
  $waiting.GetAwaiter().GetResult()
  $proof=@{ok=$false};$pipe.RunAsClient([System.IO.Pipes.PipeStreamImpersonationWorker]{$proof.ok=([Security.Principal.WindowsIdentity]::GetCurrent().User.Value -ceq $sid.Value)})
  if(!$proof.ok){$pipe.Disconnect();continue}
  $read=[AglitPrivateUpdatePipe]::ReadBounded($pipe)
  if(!$read.Wait(5000)){$pipe.Disconnect();continue}
  $line=$read.Result
  if(!$line -or [Text.Encoding]::UTF8.GetByteCount($line) -gt 4096){$pipe.Disconnect();continue}
  [Console]::Out.WriteLine($line);[Console]::Out.Flush()
  if(!$control.Wait(15000)){return}
  $reply=$control.Result
  if(!$reply -or [Text.Encoding]::UTF8.GetByteCount($reply) -gt 4096){return}
  if($reply -ceq 'reject'){$pipe.Disconnect();$control=$controlReader.ReadLineAsync();continue}
  $writer=New-Object IO.StreamWriter($pipe,(New-Object Text.UTF8Encoding($false)),4096,$true)
  $writer.WriteLine($reply);$writer.Flush();$writer.Dispose();return
 }
}finally{$pipe.Dispose()}
}catch{exit 1}
`;

/** Main-only native owner handoff. This owns viewer/connection shutdown only;
 * currentCustomer is admitted only by the main-owned settled VBox custody reader. */
export async function mountCustomerHostUpdateCustody(deps: {
  profile: string; appData: string; resourcesPath: string; adopted: boolean;
  currentCustomer?: { inspect(): Promise<unknown> };
  factoryCustomer?:{inspect():Promise<unknown>};
  assertRuntime(): void; prepare(target?:{sourceCommit:string;version:string}): Promise<unknown>; exitAfterAcknowledgement(): Promise<void>;
}): Promise<{ dispose(): Promise<void> }> {
  deps.assertRuntime();
  if ((!deps.adopted && !deps.currentCustomer&&!deps.factoryCustomer) || (deps.currentCustomer && (deps.adopted || process.platform !== 'win32')) || (deps.factoryCustomer&&(deps.adopted||deps.currentCustomer||process.platform!=='darwin')) || !['darwin','win32'].includes(process.platform) ||
      path.resolve(deps.profile) !== customerHostConfiguredProfile() || !isPrivateCustomerProfile(deps.profile)) throw rejected();
  const entryFile = path.join(deps.resourcesPath,'customer-host-entry.json');
  const bytes = fs.readFileSync(entryFile); if (bytes.length > 16384) throw rejected();
  const entry = JSON.parse(bytes.toString('utf8'));
  if (entry.kind !== 'aglit-customer-controller-entry-v1' || !/^[a-f0-9]{40}$/.test(entry.sourceCommit)) throw rejected();
  const entryDigest = createHash('sha256').update(bytes).digest('hex');
  const installedSource = entry.sourceCommit as string, executable = fs.realpathSync(process.execPath), instanceId = randomUUID();
  const capability = randomBytes(32); let capabilityText = capability.toString('hex');
  const recordFile = path.join(deps.profile,'managed-update-owner.json');
  let active = true, preparing = false, recordBytes: Buffer | undefined, socketDirectory: string | undefined;
  let server: net.Server | undefined, helper: ChildProcessWithoutNullStreams | undefined;
  const sockets = new Set<net.Socket>();
  const assertBinding = () => {
    deps.assertRuntime();
    if (!active || !isPrivateCustomerProfile(deps.profile) || fs.realpathSync(process.execPath) !== executable ||
        createHash('sha256').update(fs.readFileSync(entryFile)).digest('hex') !== entryDigest) throw rejected();
    if (recordBytes) { const stat = fs.lstatSync(recordFile);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || (process.platform === 'darwin' && (stat.uid !== process.getuid?.() || (stat.mode & 0o077))) ||
          !fs.readFileSync(recordFile).equals(recordBytes)) throw rejected(); }
  };
  const request = async (raw: string) => {
    assertBinding();
    if (preparing || Buffer.byteLength(raw) > 4096) throw rejected();
    const data = JSON.parse(raw);
    if (!data || typeof data !== 'object' || Array.isArray(data) ||
        Object.keys(data).sort().join(',') !== (deps.factoryCustomer?'action,capability,installedSource,instanceId,nextSourceCommit,nextVersion,requestId':'action,capability,installedSource,instanceId,requestId') ||
        (raw.match(/"(?:[^"\\]|\\.)*"\s*:/g) ?? []).length !== (deps.factoryCustomer?7:5) ||
        data.action !== 'prepare-update' || data.installedSource !== installedSource || data.instanceId !== instanceId ||
        typeof data.requestId !== 'string' || !uuid.test(data.requestId) || typeof data.capability !== 'string' || !/^[a-f0-9]{64}$/.test(data.capability)) throw rejected();
    const supplied = Buffer.from(data.capability,'hex'); const authentic = timingSafeEqual(supplied,capability); supplied.fill(0);
    if (!authentic) throw rejected();
    if(deps.factoryCustomer&&(typeof data.nextSourceCommit!=='string'||!/^[a-f0-9]{40}$/.test(data.nextSourceCommit)||typeof data.nextVersion!=='string'||!/^\d+\.\d+\.\d+$/.test(data.nextVersion)))throw rejected();
    preparing = true;
    let preservation: unknown;
    try { if (deps.currentCustomer) await deps.currentCustomer.inspect();if(deps.factoryCustomer)await deps.factoryCustomer.inspect(); preservation = await deps.prepare(deps.factoryCustomer?{sourceCommit:data.nextSourceCommit,version:data.nextVersion}:undefined); assertBinding(); } catch (error) { preparing=false; throw error; }
    return JSON.stringify({kind:'aglit-host-update-ack-v1',status:'quiescent',installedSource,instanceId,requestId:data.requestId,pid:process.pid,
      ...(deps.currentCustomer ? {mode:'current-customer',preservation} : deps.factoryCustomer?{mode:'factory-customer',preservation}:{})});
  };
  const publish = (endpoint: string, owner: {uid:number}|{sid:string}, broker?: {pid:number;executable:string;creationTicks:string}) => {
    assertBinding(); recordBytes = Buffer.from(JSON.stringify({kind:'aglit-host-update-owner-v1',endpoint,capability:capabilityText,pid:process.pid,owner,installedSource,executable,instanceId,...(broker?{broker}:{}),...(deps.currentCustomer?{mode:'current-customer'}:deps.factoryCustomer?{mode:'factory-customer'}:{})})+'\n');
    const fd = fs.openSync(recordFile,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_NOFOLLOW,0o600);
    try { fs.writeFileSync(fd,recordBytes); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    assertBinding();
  };
  const dispose = async () => {
    if (!active) return; active = false; capability.fill(0); capabilityText='';
    let failed = false;
    if (recordBytes) { try { if (fs.readFileSync(recordFile).equals(recordBytes)) fs.unlinkSync(recordFile); } catch { failed=true; } finally { recordBytes.fill(0); recordBytes=undefined; } }
    for (const socket of sockets) socket.destroy(); sockets.clear();
    if (server) { const owned = server; server=undefined; await new Promise<void>((resolve,reject)=>owned.close(error=>error?reject(rejected()):resolve())).catch(()=>{failed=true;}); }
    if (helper) { const owned=helper; helper=undefined; owned.stdin.end();
      await new Promise<void>((resolve,reject)=>{ if(owned.exitCode!==null){resolve();return;}const timer=setTimeout(()=>reject(rejected()),6000);owned.once('close',code=>{clearTimeout(timer);code===0?resolve():reject(rejected());}); }).catch(()=>{failed=true;}); }
    if (socketDirectory) { try { fs.rmdirSync(socketDirectory); } catch { failed=true; } socketDirectory=undefined; }
    if(failed)throw rejected();
  };
  try {
    if (process.platform === 'darwin') {
      const uid = process.getuid?.(); if (!uid) throw rejected();
      socketDirectory = fs.mkdtempSync('/private/tmp/aglit-host-update-'); fs.chmodSync(socketDirectory,0o700);
      const endpoint = path.join(socketDirectory,'owner.sock'); if (Buffer.byteLength(endpoint)>103 || fs.realpathSync(socketDirectory)!==socketDirectory) throw rejected();
      server = net.createServer({allowHalfOpen:true},socket=>{
        let transportFailed=false;socket.once('error',()=>{transportFailed=true;socket.destroy();});
        sockets.add(socket);socket.once('close',()=>sockets.delete(socket));socket.setTimeout(5000,()=>socket.destroy());
        let raw='',handled=false;
        socket.on('data',chunk=>{ if(handled)return;raw+=chunk.toString('utf8');if(Buffer.byteLength(raw)>4096){socket.destroy();return;}
          const at=raw.indexOf('\n');if(at<0)return;handled=true;socket.setTimeout(deps.factoryCustomer?90000:20000,()=>socket.destroy());
          if(raw.slice(at+1).trim()){socket.destroy();return;}
          void request(raw.slice(0,at)).then(ack=>{if(socket.destroyed)return;socket.end(ack+'\n',()=>{if(transportFailed)return;void dispose().then(()=>deps.exitAfterAcknowledgement()).catch(()=>undefined);});}).catch(()=>socket.destroy());
        });
      });
      await new Promise<void>((resolve,reject)=>server!.once('error',()=>reject(rejected())).listen(endpoint,resolve)); fs.chmodSync(endpoint,0o600);
      publish(endpoint,{uid});
    } else {
      const root=process.env.SystemRoot; if(!root||!path.win32.isAbsolute(root))throw rejected();
      const endpoint='\\\\.\\pipe\\aglit-host-update-'+randomBytes(32).toString('hex');
      const env:NodeJS.ProcessEnv={SystemRoot:root,PATH:path.win32.join(root,'System32')};
      helper=spawn(path.win32.join(root,'System32','WindowsPowerShell','v1.0','powershell.exe'),['-NoLogo','-NoProfile','-NonInteractive','-Command',windowsPipe],{stdio:['pipe','pipe','pipe'],windowsHide:true,env});
      const child=helper;child.stderr.on('data',chunk=>chunk.fill(0));child.stdin.on('error',()=>{});
      let raw='',ready=false;
      await new Promise<void>((resolve,reject)=>{
        const timer=setTimeout(()=>reject(rejected()),15000);child.once('error',()=>{clearTimeout(timer);reject(rejected());});
        child.once('close',()=>{if(!ready){clearTimeout(timer);reject(rejected());}});
        child.stdout.on('data',chunk=>{raw+=chunk.toString('utf8');chunk.fill(0);if(Buffer.byteLength(raw)>8192){child.stdin.end();clearTimeout(timer);reject(rejected());return;}
          let index:number;while((index=raw.indexOf('\n'))>=0){const line=raw.slice(0,index).replace(/\r$/,'');raw=raw.slice(index+1);
            if(!ready){try{const proof=JSON.parse(line);if(Object.keys(proof).sort().join(',')!=='creationTicks,executable,kind,pid,sid'||proof.kind!=='ready'||!/^S-1-5-21-(\d+-){3}\d+$/.test(proof.sid)||proof.pid!==child.pid||typeof proof.creationTicks!=='string'||!/^\d{15,20}$/.test(proof.creationTicks)||typeof proof.executable!=='string'||proof.executable.toLowerCase()!==path.win32.join(root,'System32','WindowsPowerShell','v1.0','powershell.exe').toLowerCase())throw rejected();publish(endpoint,{sid:proof.sid},{pid:proof.pid,creationTicks:proof.creationTicks,executable:proof.executable});ready=true;clearTimeout(timer);resolve();}catch{clearTimeout(timer);reject(rejected());}}
            else void request(line).then(ack=>{child.stdin.end(ack+'\n');child.once('close',code=>{if(code===0)void dispose().then(()=>deps.exitAfterAcknowledgement()).catch(()=>undefined);});}).catch(()=>child.stdin.write('reject\n'));
          }
        });child.stdin.write(JSON.stringify({endpoint})+'\n');
      });
    }
    return {dispose};
  } catch (error) { await dispose().catch(()=>undefined); throw error; }
}
