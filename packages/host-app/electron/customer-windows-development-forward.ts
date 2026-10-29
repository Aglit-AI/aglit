import net from 'node:net';
import {randomUUID} from 'node:crypto';
import type {ChildProcess} from 'node:child_process';
import type {CustomerWindowsGuestLocalOwner} from '../../host-setup-shared/src/contracts/customer-windows-guest-local-owner';
import {customerWindowsPrivateFilePrelude} from './customer-windows-private-file';
import {customerWindowsGuestStdin} from './customer-windows-guest-stdin';

// Fixed reverse byte streams over the original native guest transport. Neither
// side accepts arbitrary destination hosts, ports, programs or public listeners.
export const customerWindowsDevelopmentForwardNodeProgram=String.raw`
'use strict';
const net=require('node:net'),http=require('node:http'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const channels=new Map(),servers=[],uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const ownerKeys='enrollmentRevision,guestHardwareId,guestSid,hostBinding,installationId,kind,vmId';
const closed=(v,keys)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).sort().join(',')===keys;
let scope,pending='',ended=false,queued=0,expires=Date.now()+900000,probes=0,announced=false;const retired=new Set();
function remember(id){retired.add(id);if(retired.size>128)retired.delete(retired.values().next().value);}
function stop(){if(ended)return;ended=true;for(const s of servers)s.close();for(const s of channels.values())s.destroy();channels.clear();process.stdin.destroy();process.stdout.end();}
function owner(){const file=path.join(process.env.LOCALAPPDATA,'Aglit Customer Guest','profile','native-local-owner.json'),s=fs.lstatSync(file);if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||s.size<1||s.size>4096||fs.realpathSync(file).toLowerCase()!==file.toLowerCase())throw Error();const value=JSON.parse(fs.readFileSync(file,'utf8'));if(!closed(value,ownerKeys)||Object.keys(scope.owner).some(k=>value[k]!==scope.owner[k]))throw Error();}
function send(v){if(ended)return;const line=JSON.stringify(v)+'\n';queued+=Buffer.byteLength(line);if(queued>8*1024**2){stop();return;}if(!process.stdout.write(line,()=>{queued-=Buffer.byteLength(line)}))for(const s of channels.values())s.pause();}
function data(s,b){for(let at=0;at<b.length;at+=32768)send({kind:'data',channel:s.channel,data:b.subarray(at,at+32768).toString('base64')});}
function start(){for(const port of[8787,5174]){const server=net.createServer({allowHalfOpen:true},s=>{try{owner();if(channels.size>=32)throw Error();s.channel=crypto.randomUUID();s.remotePaused=false;s.opened=false;s.pause();s.setNoDelay(true);channels.set(s.channel,s);s.on('data',b=>data(s,b));s.on('end',()=>send({kind:'end',channel:s.channel}));s.on('error',()=>s.destroy());s.on('close',()=>{channels.delete(s.channel);remember(s.channel);send({kind:'close',channel:s.channel})});s.on('drain',()=>send({kind:'resume',channel:s.channel}));send({kind:'open',channel:s.channel,port});}catch{s.destroy();stop();}});servers.push(server);server.on('error',stop);server.listen({host:'127.0.0.1',port,exclusive:true},()=>{if(!announced&&servers.length===2&&servers.every(s=>s.listening)){announced=true;send({kind:'aglit-windows-development-forward-ready-v1',sourceSessionId:scope.sourceSessionId,ports:[8787,5174]});}});}}
function probe(v){if(++probes>2)throw Error();owner();const chunks=[];let count=0;const request=http.get({host:'127.0.0.1',port:v.port,path:v.port===8787?'/health':'/@vite/client',agent:false,headers:{Connection:'close'}},response=>{response.on('data',b=>{count+=b.length;if(count>2*1024**2){request.destroy();stop();}else chunks.push(b)});response.on('error',stop);response.on('end',()=>{const body=Buffer.concat(chunks);let valid=false;try{valid=response.statusCode===200&&(v.port===8787?JSON.parse(body.toString('utf8')).status==='healthy':body.toString('utf8').includes('createHotContext'));}catch{}send({kind:'probe-result',channel:v.channel,port:v.port,status:response.statusCode,bytes:body.length,sha256:crypto.createHash('sha256').update(body).digest('hex'),valid});});});request.setTimeout(20000,()=>request.destroy());request.on('error',stop);}
function frame(v){
 if(!scope){if(!closed(v,'owner,sourceSessionId')||!uuid.test(v.sourceSessionId)||!closed(v.owner,ownerKeys)||v.owner.kind!=='customer-windows-local-guest-owner-v1'||!uuid.test(v.owner.installationId)||!uuid.test(v.owner.guestHardwareId)||!uuid.test(v.owner.enrollmentRevision)||v.owner.vmId!=='aglit-'+v.owner.guestHardwareId||!/^S-1-5-21-(\d+-){3}\d+$/.test(v.owner.guestSid)||!/^customer-windows:[a-f0-9]{64}$/.test(v.owner.hostBinding))throw Error();scope=v;owner();start();return;}
 if(closed(v,'kind')&&v.kind==='shutdown'){stop();return;}
 if(!v||!uuid.test(v.channel)||!closed(v,v.kind==='data'?'channel,data,kind':v.kind==='probe'?'channel,kind,port':'channel,kind'))throw Error();
 if(v.kind==='renew-lease'){if(Date.now()>=expires)throw Error();owner();expires=Date.now()+900000;send({kind:'renewed',channel:v.channel});return;}
 if(v.kind==='probe'){if(![8787,5174].includes(v.port))throw Error();probe(v);return;}
 const s=channels.get(v.channel);if(!s){if(retired.has(v.channel)||['close','end','pause','resume'].includes(v.kind))return;throw Error();}
 if(v.kind==='opened'){if(s.opened)throw Error();s.opened=true;if(!s.remotePaused&&!process.stdout.writableNeedDrain)s.resume();return;}
 if(v.kind==='data'){if(typeof v.data!=='string'||v.data.length>43692||! /^[A-Za-z0-9+/]+={0,2}$/.test(v.data))throw Error();const b=Buffer.from(v.data,'base64');if(b.length>32768||b.toString('base64')!==v.data||s.writableLength+b.length>1024**2)throw Error();if(!s.write(b))send({kind:'pause',channel:v.channel});return;}
 if(v.kind==='pause'){s.remotePaused=true;s.pause();}else if(v.kind==='resume'){s.remotePaused=false;if(!process.stdout.writableNeedDrain)s.resume();}else if(v.kind==='end')s.end();else if(v.kind==='close')s.destroy();else throw Error();
}
process.stdout.on('drain',()=>{for(const s of channels.values())if(s.opened&&!s.remotePaused)s.resume()});process.stdout.on('error',stop);process.stdin.on('error',stop);process.stdin.on('end',stop);
process.stdin.setEncoding('utf8');process.stdin.on('data',chunk=>{try{pending+=chunk;let at;while((at=pending.indexOf('\n'))>=0){if(at>65536)throw Error();const line=pending.slice(0,at);pending=pending.slice(at+1);frame(JSON.parse(line));}if(pending.length>65536)throw Error();}catch{stop();}});
setInterval(()=>{try{if(scope)owner();if(Date.now()>=expires)stop();}catch{stop();}},5000).unref();
`;

export const customerWindowsDevelopmentForwardGuestProgram=customerWindowsPrivateFilePrelude+String.raw`
$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'
${customerWindowsGuestStdin}
$child=$null
try{
 $bytes=[Collections.Generic.List[byte]]::new();$one=New-Object byte[] 1
 while($true){if($nativeStdin.Read($one,0,1) -ne 1){throw 'Original development scope unavailable'};if($one[0] -eq 10){break};$bytes.Add($one[0]);if($bytes.Count -gt 8192){throw 'Bounded development scope required'}}
 $r=[Text.UTF8Encoding]::new($false,$true).GetString($bytes.ToArray())|ConvertFrom-Json
 if((@($r.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'nodeSha256,owner,sourceSessionId' -or $r.nodeSha256 -cnotmatch '^[a-f0-9]{64}$' -or $r.sourceSessionId -cnotmatch '^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$'){throw 'Closed development scope required'}
 $sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value;$owner=$r.owner
 if((@($owner.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'enrollmentRevision,guestHardwareId,guestSid,hostBinding,installationId,kind,vmId' -or $owner.kind -cne 'customer-windows-local-guest-owner-v1' -or $owner.guestSid -cne $sid -or (Get-CimInstance Win32_ComputerSystemProduct).UUID.ToLowerInvariant() -cne $owner.guestHardwareId){throw 'Original native development guest required'}
 $machine=Get-CimInstance Win32_ComputerSystem;if($machine.Model -cne 'VirtualBox' -and !($machine.Model -ceq 'Virtual Machine' -and $machine.Manufacturer -ceq 'Microsoft Corporation')){throw 'Original native VM required'}
 $root=Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Aglit Customer Guest'
 $marker=Join-Path $root 'profile\native-local-owner.json';[AglitPrivateGuestFile]::Verify($marker,$sid,$true)
 $actual=Get-Content -LiteralPath $marker -Raw|ConvertFrom-Json
 if((@($actual.PSObject.Properties.Name|Sort-Object)-join ',') -cne (@($owner.PSObject.Properties.Name|Sort-Object)-join ',')){throw 'Original development owner changed'}
 foreach($name in $owner.PSObject.Properties.Name){if($actual.$name -cne $owner.$name){throw 'Original development owner changed'}}
 $node=Join-Path $root 'host-transport-v1\node.exe';[AglitPrivateGuestFile]::Verify($node,$sid,$true)
 if((Get-FileHash -LiteralPath $node -Algorithm SHA256).Hash.ToLowerInvariant() -cne $r.nodeSha256){throw 'The admitted original guest Node is required'}
 $info=[Diagnostics.ProcessStartInfo]::new();$info.FileName=$node;$info.Arguments='-e "eval(Buffer.from(''${Buffer.from(customerWindowsDevelopmentForwardNodeProgram).toString('base64')}'',''base64'').toString())"';$info.UseShellExecute=$false;$info.CreateNoWindow=$true;$info.RedirectStandardInput=$true;$info.RedirectStandardOutput=$true;$info.RedirectStandardError=$true
 $child=[Diagnostics.Process]::new();$child.StartInfo=$info;if(!$child.Start()){throw 'Original development forward unavailable'}
 $child.StandardInput.WriteLine((@{owner=$owner;sourceSessionId=$r.sourceSessionId}|ConvertTo-Json -Compress));$child.StandardInput.Flush()
 $inputCopy=$nativeStdin.CopyToAsync($child.StandardInput.BaseStream);$outputCopy=$child.StandardOutput.BaseStream.CopyToAsync([Console]::OpenStandardOutput());$errors=$child.StandardError.BaseStream.CopyToAsync([IO.Stream]::Null);$inputClosed=$false
 while(!$child.WaitForExit(50)){if($inputCopy.IsCompleted -and !$inputClosed){$inputClosed=$true;$child.StandardInput.Close()}}
 if(!$outputCopy.Wait(5000) -or !$errors.Wait(5000) -or $child.ExitCode -ne 0){throw 'Original development forward closure unconfirmed'}
}finally{if($child){if(!$child.HasExited){$child.Kill();if(!$child.WaitForExit(5000)){throw 'Owned development forward remains open'}};$child.Dispose()}}
`;

type Scope={relay:ChildProcess;owner:Readonly<CustomerWindowsGuestLocalOwner>;sourceSessionId:string;nodeSha256:string;signal:AbortSignal;assertLive():Promise<void>|void;assertLease():void};
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const closed=(v:any,keys:string)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).sort().join(',')===keys;

const ownerFields=['enrollmentRevision','guestHardwareId','guestSid','hostBinding','installationId','kind','vmId'] as const;
const ownedDevelopmentRelays=new Map<ChildProcess,{owner:Readonly<CustomerWindowsGuestLocalOwner>;sourceSessionId:string;close():Promise<void>}>();
const closurePending=()=>Object.assign(Error('The original development relay has not finished closing'),{code:'AGLIT_SOURCE_FORWARD_CLOSURE_UNCONFIRMED'});
export function assertWindowsDevelopmentForwardsClosed(){if(ownedDevelopmentRelays.size)throw Error('An original development relay has not finished closing');}
function ownDevelopmentRelay(relay:ChildProcess,owner:Readonly<CustomerWindowsGuestLocalOwner>,sourceSessionId:string){
  const stopAtExit=()=>{relay.stdin?.end();};process.once('exit',stopAtExit);
  const exit=new Promise<void>(resolve=>{
    const closed=()=>{ownedDevelopmentRelays.delete(relay);process.removeListener('exit',stopAtExit);resolve();};
    relay.once('close',closed);
    // A relay may have closed while its native caller was returning it. A PID
    // exit alone does not establish closure of its remaining standard streams.
    if((relay.exitCode!==null||relay.signalCode!==null)&&relay.stdio.every(stream=>!stream||(stream as any).destroyed))closed();
  });
  const owned={owner:Object.freeze({...owner}),sourceSessionId,async close(){relay.stdin?.end();let timer:ReturnType<typeof setTimeout>|undefined;
    try{await Promise.race([exit,new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(closurePending()),30000);})]);}
    finally{if(timer)clearTimeout(timer);}
  }};
  if(!ownedDevelopmentRelays.has(relay)&&!((relay.exitCode!==null||relay.signalCode!==null)&&relay.stdio.every(stream=>!stream||(stream as any).destroyed)))ownedDevelopmentRelays.set(relay,owned);return owned;
}

export async function closeWindowsCustomerDevelopmentForwards(owner:Readonly<CustomerWindowsGuestLocalOwner>,sourceSessionId:string){
  if(!closed(owner,'enrollmentRevision,guestHardwareId,guestSid,hostBinding,installationId,kind,vmId')||!uuid.test(sourceSessionId))throw Error('The original development forward owner is required');
  await Promise.all([...ownedDevelopmentRelays.values()].filter(record=>record.sourceSessionId===sourceSessionId&&ownerFields.every(key=>record.owner[key]===owner[key])).map(record=>record.close()));
}

export async function startWindowsCustomerDevelopmentForward(deps:Scope){
  const ownership=ownDevelopmentRelay(deps.relay,deps.owner,deps.sourceSessionId);
  try{
  if(!uuid.test(deps.sourceSessionId)||!/^[a-f0-9]{64}$/.test(deps.nodeSha256)||!deps.relay.stdin||!deps.relay.stdout||deps.signal.aborted||typeof deps.assertLease!=='function'||deps.relay.exitCode!==null||deps.relay.signalCode!==null)throw Error('The original development relay is required');
  const relay=deps.relay,input=relay.stdin!,output=relay.stdout!,channels=new Map<string,net.Socket>(),proofs=new Map<string,{port:number;resolve(v:any):void;reject(e:Error):void}>();
  let pending='',closing=false,queued=0,ready=false,renewal:string|undefined;const retired=new Set<string>();
  let frameTail=Promise.resolve(),frameCount=0,renewOperation:Promise<void>|undefined;
  const remember=(id:string)=>{retired.add(id);if(retired.size>128)retired.delete(retired.values().next().value!);};
  let resolveReady!:()=>void,rejectReady!:(e:Error)=>void;const started=new Promise<void>((resolve,reject)=>{resolveReady=resolve;rejectReady=reject;});void started.catch(()=>{});
  let closeOperation:Promise<void>|undefined;
  const close=()=>closeOperation??=(async()=>{closing=true;clearInterval(renewTimer);output.resume();for(const s of channels.values())s.destroy();channels.clear();const error=Error('The original development forward closed');rejectReady(error);for(const p of proofs.values())p.reject(error);proofs.clear();try{await ownership.close();await Promise.allSettled([frameTail,...(renewOperation?[renewOperation]:[])]);}finally{deps.signal.removeEventListener('abort',abort);}})();
  const fail=()=>{void close().catch(()=>{});};const abort=()=>fail();deps.signal.addEventListener('abort',abort,{once:true});
  const send=(v:any)=>{if(closing)return;const line=JSON.stringify(v)+'\n';queued+=Buffer.byteLength(line);if(queued>8*1024**2){fail();return;}if(!input.write(line,()=>{queued-=Buffer.byteLength(line)}))for(const s of channels.values())s.pause();};
  input.on('error',fail);input.on('drain',()=>{for(const s of channels.values())if(!(s as any).remotePaused)s.resume()});relay.once('error',fail);relay.once('exit',()=>{if(!closing)fail()});
  const frame=async(v:any)=>{
    if(!ready){if(!closed(v,'kind,ports,sourceSessionId')||v.kind!=='aglit-windows-development-forward-ready-v1'||v.sourceSessionId!==deps.sourceSessionId||JSON.stringify(v.ports)!=='[8787,5174]')throw Error();await deps.assertLive();ready=true;resolveReady();return;}
    if(!v||!uuid.test(v.channel))throw Error();
    if(v.kind==='probe-result'){const proof=proofs.get(v.channel);if(!proof||!closed(v,'bytes,channel,kind,port,sha256,status,valid')||v.port!==proof.port||v.status!==200||v.valid!==true||!Number.isSafeInteger(v.bytes)||v.bytes<1||v.bytes>2*1024**2||!/^[a-f0-9]{64}$/.test(v.sha256))throw Error();proofs.delete(v.channel);proof.resolve(Object.freeze({port:v.port,status:v.status,bytes:v.bytes,sha256:v.sha256}));return;}
    if(v.kind==='renewed'){if(!closed(v,'channel,kind')||v.channel!==renewal)throw Error();renewal=undefined;return;}
    if(!closed(v,v.kind==='open'?'channel,kind,port':v.kind==='data'?'channel,data,kind':'channel,kind'))throw Error();
    if(v.kind==='open'){
      if(![8787,5174].includes(v.port)||channels.has(v.channel)||channels.size>=32)throw Error();
      const s=new net.Socket({allowHalfOpen:true});channels.set(v.channel,s);(s as any).remotePaused=false;
      s.setNoDelay(true);s.on('connect',()=>send({kind:'opened',channel:v.channel}));s.on('data',b=>{for(let at=0;at<b.length;at+=32768)send({kind:'data',channel:v.channel,data:b.subarray(at,at+32768).toString('base64')})});s.on('end',()=>send({kind:'end',channel:v.channel}));s.on('error',()=>s.destroy());s.on('close',()=>{channels.delete(v.channel);remember(v.channel);send({kind:'close',channel:v.channel})});s.on('drain',()=>send({kind:'resume',channel:v.channel}));
      deps.assertLease();if(deps.signal.aborted||relay.exitCode!==null||relay.signalCode!==null)throw Error();if(channels.get(v.channel)===s&&!s.destroyed&&!closing)s.connect({host:'127.0.0.1',port:v.port});return;
    }
    const s=channels.get(v.channel);if(!s){if(retired.has(v.channel)||['close','end','pause','resume'].includes(v.kind))return;throw Error();}
    if(v.kind==='data'){if(typeof v.data!=='string'||v.data.length>43692||!/^[A-Za-z0-9+/]+={0,2}$/.test(v.data))throw Error();const b=Buffer.from(v.data,'base64');if(b.length>32768||b.toString('base64')!==v.data||s.writableLength+b.length>1024**2)throw Error();if(!s.write(b))send({kind:'pause',channel:v.channel});return;}
    if(v.kind==='pause'){(s as any).remotePaused=true;s.pause();}else if(v.kind==='resume'){(s as any).remotePaused=false;if(!input.writableNeedDrain)s.resume();}else if(v.kind==='end')s.end();else if(v.kind==='close')s.destroy();else throw Error();
  };
  output.setEncoding('utf8');output.on('data',chunk=>{if(closing)return;pending+=chunk;let at:number;while((at=pending.indexOf('\n'))>=0){if(at>65536||++frameCount>128){fail();return;}const line=pending.slice(0,at);pending=pending.slice(at+1);if(frameCount>=64)output.pause();frameTail=frameTail.then(async()=>{if(!closing)await frame(JSON.parse(line));}).catch(fail).finally(()=>{frameCount--;if(frameCount<32&&!closing)output.resume();});}if(pending.length>65536)fail();});
  const renewTimer=setInterval(()=>{renewOperation=(async()=>{if(!ready||closing)return;if(renewal)throw Error();await deps.assertLive();if(closing)return;renewal=randomUUID();send({kind:'renew-lease',channel:renewal});})().catch(fail);},300000);renewTimer.unref();
  const timeout=setTimeout(fail,60000);
  try{
    await deps.assertLive();deps.assertLease();if(deps.signal.aborted)throw Error('The original development source was canceled');
    send({nodeSha256:deps.nodeSha256,owner:deps.owner,sourceSessionId:deps.sourceSessionId});
    await started;
    const results=await Promise.all([8787,5174].map(port=>new Promise<any>((resolve,reject)=>{const channel=randomUUID();proofs.set(channel,{port,resolve,reject});send({kind:'probe',channel,port});})));
    await deps.assertLive();return {proof:Object.freeze(results),async assertCurrent(){if(closing||!ready||relay.exitCode!==null||relay.signalCode!==null||deps.signal.aborted)throw Error('The original development forward ended');await deps.assertLive();if(closing||relay.exitCode!==null||relay.signalCode!==null)throw Error('The original development forward ended');},close};
  }catch(error){await close();throw error;}finally{clearTimeout(timeout);}
  }catch(error){if((error as any)?.code==='AGLIT_SOURCE_FORWARD_CLOSURE_UNCONFIRMED')throw error;await ownership.close();throw error;}
}
