import path from 'node:path';
import {Worker} from 'node:worker_threads';
import {AsyncLocalStorage} from 'node:async_hooks';

type ObservationPhase='initialCanary'|'sdkState'|'middleCanary'|'registry'|'processInventory'|'finalCanary'|'jobJoin';
type ProofKind='owner'|'privatePath'|'other';
type ObservationTiming={started:number;startedAtUnixMs:number;timings:Partial<Record<ObservationPhase,number>>;ownerReads:number;ownerReadMs:number;ownerWorkerStarts:number;privatePathReads:number;privatePathReadMs:number;privatePathWorkerStarts:number;otherReads:number;otherReadMs:number;otherWorkerStarts:number};
const observationTiming=new AsyncLocalStorage<ObservationTiming>();
/** One Windows broker observation only. Proofs and their failures are unchanged. */
export async function measureCustomerWindowsRuntimeObservation<T extends {state:string}>(operation:()=>Promise<T>):Promise<T>{
 // Phase offsets are cumulative; proof counters cover this process only.
 // Worker starts count construction, not a claim of native child readiness.
 const measured:ObservationTiming={started:performance.now(),startedAtUnixMs:Date.now(),timings:{},ownerReads:0,ownerReadMs:0,ownerWorkerStarts:0,privatePathReads:0,privatePathReadMs:0,privatePathWorkerStarts:0,otherReads:0,otherReadMs:0,otherWorkerStarts:0};
 return observationTiming.run(measured,async()=>{
  let outcome='unknown';
  try{const result=await operation();if(['active','inactive','revoked','unknown'].includes(result.state))outcome=result.state;return result;}
  finally{try{console.log(JSON.stringify({event:'customer_windows_runtime_observation_timing',startedAtUnixMs:measured.startedAtUnixMs,outcome,timings:measured.timings,durationMs:Math.round(performance.now()-measured.started),ownerReads:measured.ownerReads,ownerReadMs:Math.round(measured.ownerReadMs),ownerWorkerStarts:measured.ownerWorkerStarts,privatePathReads:measured.privatePathReads,privatePathReadMs:Math.round(measured.privatePathReadMs),privatePathWorkerStarts:measured.privatePathWorkerStarts,otherReads:measured.otherReads,otherReadMs:Math.round(measured.otherReadMs),otherWorkerStarts:measured.otherWorkerStarts}));}catch{/* Diagnostics cannot change observation. */}}
 });
}
export function markCustomerWindowsRuntimeObservation(phase:ObservationPhase):void{
 try{const measured=observationTiming.getStore();if(measured)measured.timings[phase]=Math.round(performance.now()-measured.started);}catch{/* Diagnostics cannot change observation. */}
}

// One private worker per API process. Every request rereads the actual SID and
// private ACLs; no request fields, roles or profile paths select the proof.
const program="$ErrorActionPreference='Stop'\n[Console]::InputEncoding=[Text.UTF8Encoding]::new($false,$true);[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)\n$script:measuredAglitHardware=$null\nfunction ReadAglitNativeOwner {\n\n$ErrorActionPreference='Stop'\n$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value\n$guestLocalAppData=[Environment]::GetFolderPath('LocalApplicationData')\n$parent=Join-Path $guestLocalAppData 'Aglit Customer Guest'\n$profile=Join-Path $parent 'profile'\n$file=Join-Path $profile 'native-local-owner.json'\nif(!(Test-Path -LiteralPath $file)){return $null}\nif($script:measuredAglitHardware){$hardware=$script:measuredAglitHardware}else{\n $computer=Get-CimInstance Win32_ComputerSystem -OperationTimeoutSec 3\n $hardware=(Get-CimInstance Win32_ComputerSystemProduct -OperationTimeoutSec 3).UUID.ToLowerInvariant()\n if($computer.Model -cne 'VirtualBox' -and !($computer.Model -ceq 'Virtual Machine' -and $computer.Manufacturer -ceq 'Microsoft Corporation')){throw 'Local Windows guest required'}\n}\nforeach($p in @($parent,$profile,$file)){\n $item=Get-Item -LiteralPath $p -Force\n if($item.Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Canonical native guest profile required'}\n $acl=Get-Acl -LiteralPath $p\n if($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -ne $sid -or !$acl.AreAccessRulesProtected){throw 'Private native guest profile required'}\n foreach($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){\n  if($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -notin @($sid,'S-1-5-18')){throw 'Private native guest profile required'}\n }\n}\n$script:measuredAglitHardware=$hardware\nreturn [pscustomobject]@{sid=$sid;hardware=$hardware;profile=$profile;file=$file}\n\n}\nwhile($null -ne ($line=[Console]::In.ReadLine())){\n try{if($line -cne 'owner'){throw 'Closed native owner request required'};$facts=ReadAglitNativeOwner;if($null -eq $facts){[Console]::Out.WriteLine('null')}else{[Console]::Out.WriteLine((ConvertTo-Json -InputObject $facts -Compress))}}\n catch{[Console]::Out.WriteLine('{\"error\":\"native_owner\"}')}\n [Console]::Out.Flush()\n}\n";
const workerSource=String.raw`
const {parentPort,workerData}=require('node:worker_threads');
const {spawn}=require('node:child_process');
const control=new Int32Array(workerData.control),bytes=new Uint8Array(workerData.bytes);
let waiting=false,broken=false,pending='';
const finish=(status,text='')=>{const data=Buffer.from(text,'utf8');if(data.length>bytes.length)status=-1;if(status===1){bytes.fill(0);bytes.set(data);Atomics.store(control,1,data.length);}else Atomics.store(control,1,0);waiting=false;Atomics.store(control,0,status);Atomics.notify(control,0);};
const env={...process.env};for(const key of Object.keys(env))if(key.toLowerCase()==='psmodulepath')delete env[key];
const child=spawn(workerData.ps,['-NoLogo','-NoProfile','-NonInteractive','-WindowStyle','Hidden','-Command',workerData.program],{windowsHide:true,stdio:['pipe','pipe','ignore'],env});
let stopTimer;const stop=()=>{if(broken)return;broken=true;child.stdin.end();stopTimer=setTimeout(()=>child.kill(),1000);stopTimer.unref();};
const fail=()=>{broken=true;finish(-1);child.stdin.destroy();child.kill();if(stopTimer)clearTimeout(stopTimer);};
child.on('error',fail);child.once('close',()=>{fail();parentPort.close();});child.stdin.on('error',fail);
child.stdout.setEncoding('utf8');child.stdout.on('data',chunk=>{pending+=chunk;if(pending.length>8192){fail();return;}let at;while((at=pending.indexOf('\n'))>=0){const line=pending.slice(0,at).replace(/\r$/,'');pending=pending.slice(at+1);if(!waiting||!line||Buffer.byteLength(line)>4096){fail();return;}finish(1,line);}});
parentPort.on('message',message=>{if(message==='close'){stop();return;}if(typeof message!=='string'||message.length>16384||/[\r\n]/.test(message)||waiting||broken){fail();return;}waiting=true;child.stdin.write(message+'\n');});
parentPort.once('close',stop);
process.on('uncaughtException',fail);process.on('unhandledRejection',fail);
`;
type Verifier={worker:Worker;control:Int32Array;bytes:Uint8Array};
/** Fixed native programs reuse a process, but every message runs their fresh proof. */
export function createCustomerWindowsNativeVerifier(program:string,proofKind:ProofKind='other'){
let verifier:Verifier|undefined;
const dispose=():void=>{
 const current=verifier;verifier=undefined;if(current){current.bytes.fill(0);try{current.worker.postMessage('close');}catch{void current.worker.terminate().catch(()=>{});}}
};
process.once('exit',dispose);
const readProof=(message:string):unknown=>{
 if(typeof message!=='string'||!message||message==='close'||message.length>16384||/[\r\n]/.test(message))throw Error('Closed native Windows proof required');
 const root=process.env.SystemRoot;
 if(process.platform!=='win32'||!root||!/^[A-Za-z]:\\[^\r\n]+$/.test(root))throw Error('Native Windows guest required');
 if(verifier&&Atomics.load(verifier.control,0)<0)dispose();
 if(!verifier){
  const control=new Int32Array(new SharedArrayBuffer(8)),bytes=new Uint8Array(new SharedArrayBuffer(4096));
  const worker=new Worker(workerSource,{eval:true,workerData:{control:control.buffer,bytes:bytes.buffer,program,ps:path.win32.join(root,'System32','WindowsPowerShell','v1.0','powershell.exe')}});
  const measured=observationTiming.getStore();if(measured){if(proofKind==='owner')measured.ownerWorkerStarts++;else if(proofKind==='privatePath')measured.privatePathWorkerStarts++;else measured.otherWorkerStarts++;}
  const current={worker,control,bytes};verifier=current;
  worker.on('error',()=>{Atomics.store(control,0,-1);Atomics.notify(control,0);});
  worker.once('exit',()=>{if(verifier===current)verifier=undefined;bytes.fill(0);});worker.unref();
 }
 const current=verifier;current.bytes.fill(0);Atomics.store(current.control,1,0);Atomics.store(current.control,0,0);current.worker.postMessage(message);
 if(Atomics.wait(current.control,0,0,10000)==='timed-out'||Atomics.load(current.control,0)!==1){dispose();throw Error('Private native Windows guest ownership unavailable');}
 const length=Atomics.load(current.control,1);if(length<1||length>4096){dispose();throw Error('Invalid native Windows guest facts');}
 try{return JSON.parse(Buffer.from(current.bytes.subarray(0,length)).toString('utf8'));}finally{current.bytes.fill(0);}
};
const read=(message:string):unknown=>{
 const measured=observationTiming.getStore();if(!measured)return readProof(message);
 const started=performance.now();if(proofKind==='owner')measured.ownerReads++;else if(proofKind==='privatePath')measured.privatePathReads++;else measured.otherReads++;
 try{return readProof(message);}finally{if(proofKind==='owner')measured.ownerReadMs+=performance.now()-started;else if(proofKind==='privatePath')measured.privatePathReadMs+=performance.now()-started;else measured.otherReadMs+=performance.now()-started;}
};
return {read,dispose};
}
const ownerVerifier=createCustomerWindowsNativeVerifier(program,'owner');
export const disposeCustomerWindowsOwnerVerifier=()=>ownerVerifier.dispose();
export const readCustomerWindowsOwnerFacts=():unknown=>ownerVerifier.read('owner');
