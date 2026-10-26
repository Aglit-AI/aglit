import net from 'node:net';
import fs from 'node:fs';
import {execFile,type ChildProcessWithoutNullStreams} from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';
import {customerWindowsPowerShell,customerWindowsPowerShellEnvironment} from './customer-windows-native';

const peerProgram=String.raw`
$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'
$r=[Console]::In.ReadToEnd()|ConvertFrom-Json
if((@($r.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'clientPort,engine,enginePath,parent,parentPath,port,profile,sid'){throw 'Closed original console request required'}
foreach($name in @('engine','parent','port','clientPort')){if($r.$name -isnot [int]){throw 'Native original console identity required'}}
if($r.engine -lt 2 -or $r.parent -lt 2 -or $r.port -lt 1025 -or $r.port -gt 65535 -or $r.clientPort -lt 0 -or $r.clientPort -gt 65535 -or $r.sid -cnotmatch '^S-1-5-21-(\d+-){3}\d+$'){throw 'Native original console bounds required'}
foreach($name in @('enginePath','parentPath','profile')){if($r.$name -isnot [string] -or $r.$name.Length -gt 4096 -or [IO.Path]::GetFullPath($r.$name) -ine $r.$name){throw 'Canonical original native path required'}}
if([Security.Principal.WindowsIdentity]::GetCurrent().User.Value -cne $r.sid){throw 'Original console user required'}
$self=Get-CimInstance Win32_Process -Filter ('ProcessId='+$PID)
if(!$self -or $self.ParentProcessId -ne $r.parent){throw 'Original native console caller required'}
$engine=Get-CimInstance Win32_Process -Filter ('ProcessId='+$r.engine)
$parent=Get-CimInstance Win32_Process -Filter ('ProcessId='+$r.parent)
if(!$engine -or !$parent -or $engine.ParentProcessId -ne $r.parent -or $engine.ExecutablePath -ine $r.enginePath -or $parent.ExecutablePath -ine $r.parentPath){throw 'Original live console process required'}
foreach($p in @($engine,$parent)){if((Invoke-CimMethod -InputObject $p -MethodName GetOwnerSid).Sid -cne $r.sid){throw 'Original console process user required'}}
$profile=Get-Item -LiteralPath $r.profile -Force;$acl=Get-Acl -LiteralPath $r.profile
if(!$profile.PSIsContainer -or ($profile.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -cne $r.sid -or !$acl.AreAccessRulesProtected){throw 'Original private console profile required'}
foreach($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -notin @($r.sid,'S-1-5-18')){throw 'Original private console access required'}}
$security=[Convert]::ToBase64String($acl.GetSecurityDescriptorBinaryForm())
$listener=@(Get-NetTCPConnection -LocalAddress 127.0.0.1 -LocalPort $r.port -State Listen -ErrorAction Stop)
if($listener.Count -ne 1 -or $listener[0].OwningProcess -ne $r.engine){throw 'Original kernel console listener required'}
if($r.clientPort -ne 0){$peer=@(Get-NetTCPConnection -LocalAddress 127.0.0.1 -LocalPort $r.port -RemoteAddress 127.0.0.1 -RemotePort $r.clientPort -State Established -ErrorAction Stop);if($peer.Count -ne 1 -or $peer[0].OwningProcess -ne $r.engine){throw 'Original connected kernel console peer required'}}
@{engine=$engine.ProcessId;parent=$parent.ProcessId;engineBorn=$engine.CreationDate.ToString('o');parentBorn=$parent.CreationDate.ToString('o');security=$security}|ConvertTo-Json -Compress
`;

type Context={child:ChildProcessWithoutNullStreams;enginePath:string;profile:string;sid:string;port:number;signal?:AbortSignal;
 /** BigInt native identity/change-time stamps around the fresh native ACL proof. */
 securityStamp():string;
 /** Checks held disk identity and original metadata; false means Windows wrote it. */
 assertBlank():boolean};

async function nativePeer(context:Context,clientPort:number,signal:AbortSignal){
 const {child,enginePath,profile,sid,port}=context;
 if(!Number.isSafeInteger(child.pid)||(child.pid??0)<2||!Number.isSafeInteger(port)||port<1025||port>65535)throw Error('Original first-boot process required');
 const packet={clientPort,engine:child.pid,parent:process.pid,enginePath:fs.realpathSync(enginePath),parentPath:fs.realpathSync(process.execPath),port,profile:fs.realpathSync(profile),sid};
 const raw=await new Promise<string>((resolve,reject)=>{
  const p=execFile(customerWindowsPowerShell(),['-NoLogo','-NoProfile','-NonInteractive','-WindowStyle','Hidden','-Command',peerProgram],
   {windowsHide:true,env:customerWindowsPowerShellEnvironment(),timeout:5000,maxBuffer:4096,signal},(error,stdout)=>error?reject(Error('Original first-boot console unavailable')):resolve(stdout));
  p.stdin!.on('error',()=>{});p.stdin!.end(JSON.stringify(packet));
 });
 const v=JSON.parse(raw);
 if(!v||Object.keys(v).sort().join(',')!=='engine,engineBorn,parent,parentBorn,security'||v.engine!==child.pid||v.parent!==process.pid||typeof v.engineBorn!=='string'||typeof v.parentBorn!=='string'||typeof v.security!=='string'||v.security.length<16||v.security.length>8192)throw Error('Original first-boot kernel proof required');
 return JSON.stringify(v);
}

class RfbBytes {
 private buffer=Buffer.alloc(0);private received=0;private wake:(()=>void)|undefined;private failure:Error|undefined;
 constructor(readonly socket:net.Socket,private readonly signal:AbortSignal){
  socket.on('data',(bytes:Buffer)=>{this.received+=bytes.length;if(this.received>65536){this.failure=Error('Bounded first-boot console required');socket.destroy();}else this.buffer=Buffer.concat([this.buffer,bytes]);this.wake?.();});
  socket.on('error',()=>{this.failure=Error('Original first-boot console closed');this.wake?.();});
  socket.on('close',()=>{this.failure??=Error('Original first-boot console closed');this.wake?.();});
  signal.addEventListener('abort',()=>{socket.destroy();this.wake?.();},{once:true});
 }
 async read(size:number):Promise<Buffer>{
  if(!Number.isSafeInteger(size)||size<0||size>4096)throw Error('Bounded first-boot handshake required');
  while(this.buffer.length<size){this.signal.throwIfAborted();if(this.failure)throw this.failure;await new Promise<void>(resolve=>{this.wake=resolve;});this.wake=undefined;}
  this.signal.throwIfAborted();const out=this.buffer.subarray(0,size);this.buffer=this.buffer.subarray(size);return out;
 }
}

/** One owned blank-disk boot. The native listener is bound before guest execution,
 * so Windows' short DVD confirmation cannot race a late console connection.
 * This is never called for an installed or partly written Windows disk. */
export async function bootCustomerWindowsOpenVmmBlankDisk(context:Context):Promise<{pulses:number;diskWritten:boolean}>{
 const timeout=AbortSignal.timeout(15000),signal=context.signal?AbortSignal.any([context.signal,timeout]):timeout;
 const {child}=context;let socket:net.Socket|undefined;let output='';let failed=false;let resumeRequested=false;let securityStamp:string|undefined;
 const readLog=(bytes:Buffer)=>{output=(output+bytes.toString('utf8')).slice(-16384);if(/uefi boot: failure|\[Bds\] Unable to boot!/.test(output))failed=true;};
 const current=()=>{signal.throwIfAborted();if(child.exitCode!==null||child.signalCode!==null||failed)throw Error('Original blank-disk boot failed; computer preserved');if(securityStamp!==undefined&&context.securityStamp()!==securityStamp)throw Error('Original first-boot security stamp changed');return context.assertBlank();};
 child.stdout.on('data',readLog);child.stderr.on('data',readLog);
 const onExit=()=>socket?.destroy();child.once('close',onExit);
 try{
  if(!current())throw Error('Original blank first-boot disk required');
  const proof=await nativePeer(context,0,signal);if(!current())throw Error('Original blank first-boot disk changed');
  socket=net.createConnection({host:'127.0.0.1',port:context.port});
  socket.setNoDelay(true);
  const reader=new RfbBytes(socket,signal);
  if((await reader.read(12)).toString('ascii')!=='RFB 003.008\n')throw Error('Original RFB 3.8 console required');
  socket.write('RFB 003.008\n','ascii');const count=(await reader.read(1))[0];
  if(count<1||count>16||!(await reader.read(count)).includes(1))throw Error('Original local console security required');
  socket.write(Buffer.from([1]));if((await reader.read(4)).readUInt32BE()!==0)throw Error('Original local console admission failed');
  socket.write(Buffer.from([1])); // Shared ClientInit preserves another operator's viewer.
  const dimensions=await reader.read(4),width=dimensions.readUInt16BE(),height=dimensions.readUInt16BE(2);
  if(width<1||height<1||width>4096||height>4096)throw Error('Bounded original console dimensions required');
  await reader.read(16);const nameBytes=(await reader.read(4)).readUInt32BE();await reader.read(nameBytes);
  const beforeSecurity=context.securityStamp();
  if(!socket.localPort||await nativePeer(context,socket.localPort,signal)!==proof||context.securityStamp()!==beforeSecurity||!current())throw Error('Original connected first-boot console changed');
  securityStamp=beforeSecurity;
  resumeRequested=true;
  await new Promise<void>((resolve,reject)=>{child.stdin.write('resume\n',error=>error?reject(Error('Owned first-boot resume unavailable')):resolve());});
  const resumed=performance.now();
  while(!output.includes('resumed complete')){current();if(performance.now()-resumed>3000)throw Error('Owned first-boot resume unconfirmed; computer preserved');await delay(20,undefined,{signal});}
  let pulses=0;const pulseStart=performance.now(),pulseDeadline=pulseStart+2000;
  while(pulses<8&&performance.now()<pulseDeadline){
   if(!current())return{pulses,diskWritten:true};
   if(performance.now()>=pulseDeadline)break;
   // RFB KeyEvent: exactly Space down/up, never pointer/clipboard/other keys.
   if(socket.destroyed)throw Error('Original first-boot console disconnected');
   socket.write(Buffer.from([4,1,0,0,0,0,0,0x20,4,0,0,0,0,0,0,0x20]));pulses++;
   const wait=Math.min(pulseDeadline,pulseStart+pulses*250)-performance.now();
   if(wait>0)await delay(wait,undefined,{signal});
  }
  // The DVD timeout can be reported just after the two-second input budget.
  // Observe it without sending more keys, so a failed blank boot is recoverable.
  for(let i=0;i<6;i++){if(!current())return{pulses,diskWritten:true};await delay(250,undefined,{signal});}
  return{pulses,diskWritten:!current()};
 }catch(error){
  // The owned REPL's pinned Quit branch drops SCSI state and asks its native
  // controller to quit. Never terminate a process or tear down an unknown guest.
  let safeToQuit=!resumeRequested;
  if(resumeRequested&&failed){try{safeToQuit=context.assertBlank();}catch{safeToQuit=false;}}
  if(safeToQuit&&child.exitCode===null&&child.signalCode===null){
   await new Promise<void>((resolve,reject)=>{
    const finish=(failure?:Error)=>{clearTimeout(timer);child.off('close',closed);failure?reject(failure):resolve();};
    const closed=()=>finish(output.includes('quitting')?undefined:Error('Owned first-boot quit was not acknowledged; computer preserved'));
    const timer=setTimeout(()=>finish(Error('Owned first-boot cleanup remains unconfirmed; computer preserved')),5000);
    child.once('close',closed);child.stdin.write('quit\n',writeError=>{if(writeError)finish(Error('Owned first-boot cleanup unavailable; computer preserved'));});
   });
  }
  throw error;
 }finally{socket?.destroy();child.stdout.off('data',readLog);child.stderr.off('data',readLog);child.off('close',onExit);}
}
