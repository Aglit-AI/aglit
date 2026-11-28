'use strict';
// Fixed first-party Worker source; workerData contains only the closed owner
// snapshot below. No caller-supplied source, command, key, or destination exists.
module.exports=String.raw`
'use strict';
const fs=require('node:fs'),path=require('node:path'),net=require('node:net');
const {execFile}=require('node:child_process');
const {workerData:d,parentPort}=require('node:worker_threads');
const {setTimeout:delay}=require('node:timers/promises');
const state=new Int32Array(d.state);
const READY=1,REQUESTED=2,ARMED=3,FAILED=4,CANCELLED=5,DONE=6;
const peerProgram=[
 "$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'",
 "$r=[Console]::In.ReadToEnd()|ConvertFrom-Json",
 "if((@($r.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'clientPort,engine,enginePath,parent,parentPath,port,profile,sid'){throw 'Closed original console request required'}",
 "foreach($name in @('engine','parent','port','clientPort')){if($r.$name -isnot [int]){throw 'Native console bounds required'}}",
 "if($r.engine -lt 2 -or $r.parent -lt 2 -or $r.port -lt 1025 -or $r.port -gt 65535 -or $r.clientPort -lt 0 -or $r.clientPort -gt 65535 -or $r.sid -cnotmatch '^S-1-5-21-(\\d+-){3}\\d+$'){throw 'Native original console identity required'}",
 "foreach($name in @('enginePath','parentPath','profile')){if($r.$name -isnot [string] -or $r.$name.Length -gt 4096 -or [IO.Path]::GetFullPath($r.$name) -ine $r.$name){throw 'Canonical original native path required'}}",
 "if([Security.Principal.WindowsIdentity]::GetCurrent().User.Value -cne $r.sid){throw 'Original console user required'}",
 "$self=Get-CimInstance Win32_Process -Filter ('ProcessId='+$PID);if(!$self -or $self.ParentProcessId -ne $r.parent){throw 'Original native console caller required'}",
 "$engine=Get-CimInstance Win32_Process -Filter ('ProcessId='+$r.engine);$parent=Get-CimInstance Win32_Process -Filter ('ProcessId='+$r.parent)",
 "if(!$engine -or !$parent -or $engine.ParentProcessId -ne $r.parent -or $engine.ExecutablePath -ine $r.enginePath -or $parent.ExecutablePath -ine $r.parentPath){throw 'Original live console process required'}",
 "foreach($p in @($engine,$parent)){if((Invoke-CimMethod -InputObject $p -MethodName GetOwnerSid).Sid -cne $r.sid){throw 'Original console process user required'}}",
 "$profile=Get-Item -LiteralPath $r.profile -Force;$acl=Get-Acl -LiteralPath $r.profile",
 "if(!$profile.PSIsContainer -or ($profile.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -cne $r.sid -or !$acl.AreAccessRulesProtected){throw 'Original private console profile required'}",
 "foreach($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -notin @($r.sid,'S-1-5-18')){throw 'Original private console access required'}}",
 "$security=[Convert]::ToBase64String($acl.GetSecurityDescriptorBinaryForm())",
 "$listener=@(Get-NetTCPConnection -LocalAddress 127.0.0.1 -LocalPort $r.port -State Listen -ErrorAction Stop);if($listener.Count -ne 1 -or $listener[0].OwningProcess -ne $r.engine){throw 'Original kernel console listener required'}",
 "if($r.clientPort -ne 0){$peer=@(Get-NetTCPConnection -LocalAddress 127.0.0.1 -LocalPort $r.port -RemoteAddress 127.0.0.1 -RemotePort $r.clientPort -State Established -ErrorAction Stop);if($peer.Count -ne 1 -or $peer[0].OwningProcess -ne $r.engine){throw 'Original connected kernel peer required'}}",
 "[ordered]@{engine=$engine.ProcessId;parent=$parent.ProcessId;engineBorn=$engine.CreationDate.ToString('o');parentBorn=$parent.CreationDate.ToString('o');security=$security}|ConvertTo-Json -Compress"
].join('\n');
let socket,diskFd,logFd,security,logOffset=0,logIdentity,output='',bootFailed=false,resumedObserved=false,received=0;
const cancel=new AbortController();
const poll=setInterval(()=>{if(Atomics.load(state,0)===CANCELLED)cancel.abort();},20);
const signal=cancel.signal;
const stop=message=>{throw Error(message);};
function current(){
 signal.throwIfAborted();if(Atomics.load(state,0)===CANCELLED)stop('First-boot cancelled');
 if(security!==undefined&&stamp()!==security)stop('Original first-boot security stamp changed');
 const held=fs.fstatSync(diskFd,{bigint:true}),named=fs.lstatSync(disk,{bigint:true});
 if(!held.isFile()||held.nlink!==1n||named.isSymbolicLink()||held.dev!==BigInt(d.diskDev)||held.ino!==BigInt(d.diskIno)||held.dev!==named.dev||held.ino!==named.ino||fs.realpathSync(disk).toLowerCase()!==disk.toLowerCase())stop('Original held first-boot disk changed');
 if(!fs.readFileSync(recordPath).equals(recordBytes)||!fs.readFileSync(settingsPath).equals(settingsBytes))stop('Original first-boot metadata changed');
 const st=fs.fstatSync(logFd,{bigint:true}),name=fs.lstatSync(log,{bigint:true});
 if(st.dev!==logIdentity.dev||st.ino!==logIdentity.ino||st.nlink!==1n||st.dev!==name.dev||st.ino!==name.ino||name.isSymbolicLink()||st.size<BigInt(logOffset)||st.size-BigInt(logOffset)>65536n)stop('Original bounded first-boot log changed');
 const bytes=Number(st.size)-logOffset;
 if(bytes){const b=Buffer.alloc(bytes);if(fs.readSync(logFd,b,0,bytes,logOffset)!==bytes)stop('Original boot log unavailable');logOffset+=bytes;output=(output+b.toString()).slice(-16384);bootFailed=bootFailed||/uefi boot: failure|\[Bds\] Unable to boot!/.test(output);resumedObserved=resumedObserved||output.includes('resumed complete');}
 const blank=held.size===4194304n;
 if(bootFailed){const error=Error('Original blank-disk boot failed; computer preserved');error.bootFailedBlank=blank;throw error;}
 return blank;
}
function stamp(){return[profile,root,machine].map(directory=>{const s=fs.lstatSync(directory,{bigint:true});if(!s.isDirectory()||s.isSymbolicLink()||fs.realpathSync(directory).toLowerCase()!==directory.toLowerCase())stop('Original first-boot profile changed');return[s.dev,s.ino,s.mode,s.birthtimeNs,s.ctimeNs].map(String).join(':');}).join('|');}
// Each ownership check starts PowerShell and queries WMI while the guest is paused.
const nativePeerTimeoutMs=30000;
async function nativePeer(clientPort){
 const packet={clientPort,engine:d.engine,parent:d.parent,enginePath:d.enginePath,parentPath:d.parentPath,port:d.port,profile,sid:d.sid};
 const env={...process.env,COMPUTERNAME:require('node:os').hostname(),windir:process.env.SystemRoot,SystemDrive:path.win32.parse(process.env.SystemRoot).root.slice(0,-1),ComSpec:path.win32.join(process.env.SystemRoot,'System32/cmd.exe'),PATHEXT:process.env.PATHEXT||'.COM;.EXE;.BAT;.CMD'};
 for(const key of Object.keys(env))if(key.toLowerCase()==='psmodulepath')delete env[key];
 const started=performance.now();
 const raw=await new Promise((resolve,reject)=>{const p=execFile(path.win32.join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe'),['-NoLogo','-NoProfile','-NonInteractive','-WindowStyle','Hidden','-Command',peerProgram],{windowsHide:true,env,timeout:nativePeerTimeoutMs,maxBuffer:16384,signal},(error,stdout)=>{if(!error){resolve(stdout);return;}const category=signal.aborted||error.code==='ABORT_ERR'?'cancelled':error.killed?'timeout':typeof error.code==='number'?'exit':'launch';reject(Error('Original first-boot console unavailable ('+category+', '+Math.round(performance.now()-started)+'ms)'));});p.stdin.on('error',()=>{});p.stdin.end(JSON.stringify(packet));});
 const v=JSON.parse(raw);
 if(!v||Object.keys(v).sort().join(',')!=='engine,engineBorn,parent,parentBorn,security'||v.engine!==d.engine||v.parent!==d.parent||typeof v.engineBorn!=='string'||typeof v.parentBorn!=='string'||typeof v.security!=='string'||v.security.length<16||v.security.length>8192)stop('Original native console proof required');
 return JSON.stringify([v.engine,v.parent,v.engineBorn,v.parentBorn,v.security]);
}
let buffer=Buffer.alloc(0),failure,wake;
async function read(size){
 if(!Number.isSafeInteger(size)||size<0||size>4096)stop('Bounded first-boot handshake required');
 while(buffer.length<size){signal.throwIfAborted();if(failure)throw failure;await new Promise(resolve=>{wake=resolve;});wake=undefined;}
 signal.throwIfAborted();const b=buffer.subarray(0,size);buffer=buffer.subarray(size);return b;
}
let profile,root,machine,disk,recordPath,settingsPath,log,recordBytes,settingsBytes;
(async()=>{
 const keys='diskDev,diskIno,engine,enginePath,parent,parentPath,port,profile,record,settings,sid,state';
 if(!d||Object.keys(d).sort().join(',')!==keys||!(d.state instanceof SharedArrayBuffer)||d.state.byteLength!==4||d.parent!==process.pid||!Number.isSafeInteger(d.engine)||d.engine<2||!Number.isSafeInteger(d.port)||d.port<1025||d.port>65535||!/^[0-9]{1,25}$/.test(d.diskDev)||!/^[0-9]{1,25}$/.test(d.diskIno)||typeof d.record!=='string'||typeof d.settings!=='string'||d.record.length>8192||d.settings.length>8192)stop('Closed original first-boot Worker data required');
 for(const name of ['profile','enginePath','parentPath'])if(typeof d[name]!=='string'||d[name].length>4096||!path.win32.isAbsolute(d[name])||path.win32.resolve(d[name]).toLowerCase()!==d[name].toLowerCase()||fs.realpathSync(d[name]).toLowerCase()!==d[name].toLowerCase())stop('Canonical original Worker path required');
 profile=d.profile;root=path.join(profile,'customer-windows-openvmm-v1');recordPath=path.join(root,'current.json');settingsPath=path.join(root,'settings.json');
 recordBytes=Buffer.from(d.record,'base64');settingsBytes=Buffer.from(d.settings,'base64');
 if(recordBytes.toString('base64')!==d.record||settingsBytes.toString('base64')!==d.settings)stop('Canonical original metadata bytes required');
 const r=JSON.parse(recordBytes),s=JSON.parse(settingsBytes);
 if(r.sid!==d.sid||!/^S-1-5-21-(\d+-){3}\d+$/.test(d.sid)||!/^customer-windows:[a-f0-9]{64}$/.test(r.hostBinding)||r.kind!=='customer-windows-guest-v1'||r.phase!=='setup'||![r.vmId,r.installationId].every(v=>typeof v==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(v))||s.prepared!==true||s.installed!==false||s.vncPort!==d.port)stop('Original prepared blank computer required');
 machine=path.join(root,'machines',r.installationId);disk=path.join(machine,'system.vhdx');log=path.join(machine,'engine.log');
 diskFd=fs.openSync(disk,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);logFd=fs.openSync(log,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
 logIdentity=fs.fstatSync(logFd,{bigint:true});if(!logIdentity.isFile()||logIdentity.nlink!==1n||fs.realpathSync(log).toLowerCase()!==log.toLowerCase()||logIdentity.size>67108864n)stop('Original bounded engine log required');logOffset=Number(logIdentity.size);
 const header=Buffer.alloc(8);if(fs.readSync(diskFd,header,0,8,0)!==8||header.toString()!=='vhdxfile'||!current())stop('Original blank VHDX required');
 const budget=setTimeout(()=>cancel.abort(),2*nativePeerTimeoutMs+10000);
 try{
  const proof=await nativePeer(0);if(!current())stop('Original blank disk changed');
  socket=net.createConnection({host:'127.0.0.1',port:d.port});socket.setNoDelay(true);
  socket.on('data',b=>{received+=b.length;if(received>65536){failure=Error('Bounded first-boot console required');socket.destroy();}else buffer=Buffer.concat([buffer,b]);if(wake)wake();});
  socket.on('error',()=>{failure=Error('Original first-boot console closed');if(wake)wake();});socket.on('close',()=>{failure=failure||Error('Original first-boot console closed');if(wake)wake();});
  signal.addEventListener('abort',()=>{socket.destroy();if(wake)wake();},{once:true});
  if((await read(12)).toString('ascii')!=='RFB 003.008\n')stop('Original RFB 3.8 console required');socket.write('RFB 003.008\n','ascii');
  const count=(await read(1))[0];if(count<1||count>16||!(await read(count)).includes(1))stop('Original local console security required');
  socket.write(Buffer.from([1]));if((await read(4)).readUInt32BE()!==0)stop('Original local console admission failed');socket.write(Buffer.from([1]));
  const size=await read(4),width=size.readUInt16BE(),height=size.readUInt16BE(2);if(width<1||height<1||width>4096||height>4096)stop('Bounded original console dimensions required');await read(16);await read((await read(4)).readUInt32BE());
  const before=stamp();if(!socket.localPort||await nativePeer(socket.localPort)!==proof||stamp()!==before||!current())stop('Original connected console changed');security=before;
 }finally{clearTimeout(budget);}
 Atomics.store(state,0,READY);parentPort.postMessage({type:'ready'});
 const readyDeadline=performance.now()+10000;
 while(Atomics.load(state,0)!==ARMED){
  current();if(failure)throw failure;
  if(performance.now()>=readyDeadline){if(Atomics.compareExchange(state,0,READY,FAILED)===READY)stop('Paused first-boot arm expired');if(Atomics.load(state,0)===REQUESTED)stop('Owned first-boot resume remains unconfirmed');}
  await delay(10,undefined,{signal});
 }
 // Native stdout/stderr writes this held log directly, not through Electron.
 // The scan began before READY and retains an acknowledgement preceding ARMED.
 const resumeDeadline=performance.now()+3000;
 while(!resumedObserved){current();if(failure)throw failure;if(performance.now()>=resumeDeadline)stop('Owned first-boot resume unconfirmed; computer preserved');await delay(5,undefined,{signal});}
 let pulses=0;const start=performance.now(),deadline=start+2000;
 while(pulses<8&&performance.now()<deadline){
  if(!current()){Atomics.store(state,0,DONE);parentPort.postMessage({type:'done',pulses,diskWritten:true});return;}
  if(failure)throw failure;if(performance.now()>=deadline)break;
  socket.write(Buffer.from([4,1,0,0,0,0,0,0x20,4,0,0,0,0,0,0,0x20]));pulses++;
  const wait=Math.min(deadline,start+pulses*250)-performance.now();if(wait>0)await delay(wait,undefined,{signal});
 }
 for(let i=0;i<6;i++){if(!current())break;if(failure)throw failure;await delay(250,undefined,{signal});}
 const diskWritten=!current();Atomics.store(state,0,DONE);parentPort.postMessage({type:'done',pulses,diskWritten});
})().catch(error=>{Atomics.store(state,0,FAILED);parentPort.postMessage({type:'error',bootFailedBlank:error.bootFailedBlank===true,message:typeof error.message==='string'?error.message.slice(0,240):'Original first-boot unavailable'});}).finally(()=>{clearInterval(poll);if(socket)socket.destroy();if(diskFd!==undefined)fs.closeSync(diskFd);if(logFd!==undefined)fs.closeSync(logFd);parentPort.close();});
`;
