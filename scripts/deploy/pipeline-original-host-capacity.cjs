'use strict';
// Guest free blocks do not establish capacity on the original VM backing disk.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {spawnSync}=require('node:child_process');
const {isIP}=require('node:net');
const cache=new Map();
const quote=s=>"'"+s.replace(/'/g,"'\\''")+"'";
const failureReasons=new Set(['low-space','stale-frame','future-frame','malformed-frame','disk-identity','trust-pin','ssh-error','ssh-exit','ssh-stderr','route-unavailable']);
function capacityError(reason){
 const code=failureReasons.has(reason)?reason:'malformed-frame',error=Error('Original physical host disk reserve reached or unavailable ['+code+']; stopping owned build work');
 error.capacityReason=code;return error;
}
function profile(config){
 if(process.platform!=='darwin')return null;
 const bindings=Object.entries(config.devices||{}).filter(([,d])=>d?.transport==='local'&&['physicalHost','physicalHostSshUser','vmName','guestDns'].some(key=>d[key]!==undefined));
 if(!bindings.length)return null;
 if(bindings.length!==1)throw Error('Unique original physical host binding required');
 const [deviceId,d]=bindings[0],host=d.physicalHost,user=d.physicalHostSshUser,vmName=d.vmName;
 if(!/^[a-f0-9]{16}$/.test(deviceId)||typeof host!=='string'||!/^[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?$/.test(host)||
    typeof user!=='string'||!/^[a-z_][a-z0-9_-]{0,31}$/.test(user)||typeof vmName!=='string'||!/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(vmName)||
    typeof d.guestDns!=='string'||!/^[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?$/.test(d.guestDns)||!path.isAbsolute(config.stateDirectory))throw Error('Original physical host binding unavailable');
 const pin=path.join(config.stateDirectory,'physical-host-capacity-known-hosts'),s=fs.lstatSync(pin);
 if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||s.uid!==process.getuid()||(s.mode&0o077)||s.size>4096||fs.realpathSync(pin)!==pin)throw Error('Verified private original host key pin required');
 const fd=fs.openSync(pin,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);let bytes;
 try{const held=fs.fstatSync(fd),buffer=Buffer.alloc(4097);if(held.ino!==s.ino||held.dev!==s.dev||held.size!==s.size)throw Error('Original host key pin changed');const count=fs.readSync(fd,buffer,0,buffer.length,0),after=fs.fstatSync(fd),named=fs.lstatSync(pin);if(count!==s.size||count>4096||after.ino!==s.ino||after.mtimeMs!==s.mtimeMs||after.ctimeMs!==s.ctimeMs||named.ino!==s.ino||named.dev!==s.dev)throw Error('Original host key pin changed');bytes=buffer.subarray(0,count);}finally{fs.closeSync(fd);}
 const text=bytes.toString('utf8');
 const match=/^([^\s]+) ssh-ed25519 [A-Za-z0-9+/=]+\n$/.exec(text);
 if(!match||match[1]!==host)throw Error('Exact verified original host key pin required');
 const key=crypto.createHash('sha256').update(JSON.stringify({pin,deviceId,host,user,vmName,guestDns:d.guestDns})).update(bytes).digest('hex');
 return{pin,key,pinSha256:crypto.createHash('sha256').update(bytes).digest('hex'),deviceId,host,user,vmName};
}
function defaultGateway(){
 const r=spawnSync('/sbin/route',['-n','get','default'],{encoding:'utf8',timeout:3000,maxBuffer:4096,stdio:['ignore','pipe','pipe']});
 const gateways=[...(r.stdout??'').matchAll(/^\s*gateway:\s+(\S+)\s*$/gm)].map(match=>match[1]);
 if(r.error||r.status!==0||r.stderr.trim()||gateways.length!==1||isIP(gateways[0])!==4)throw capacityError('route-unavailable');
 return gateways[0];
}
function command(p,nonce,stream){
 const gateway=defaultGateway();
 const python=`import json,os,stat,time\np=os.path.expanduser('~/.tart/vms/${p.vmName}/disk.img')\ns=os.lstat(p)\nassert os.getuid()==501 and stat.S_ISREG(s.st_mode) and s.st_uid==501 and os.path.realpath(p)==p\nidentity=[s.st_dev,s.st_ino,s.st_size]\nwhile True:\n s=os.lstat(p)\n assert [s.st_dev,s.st_ino,s.st_size]==identity and stat.S_ISREG(s.st_mode)\n v=os.statvfs(p)\n print(json.dumps({'kind':'aglit-original-host-capacity-v1','nonce':${JSON.stringify(nonce)},'deviceId':'${p.deviceId}','physicalHost':'${p.host}','vmName':'${p.vmName}','observedAt':int(time.time()*1000),'freeBytes':v.f_bavail*v.f_frsize,'diskIdentity':identity}),flush=True)\n if not ${stream?'True':'False'}: break\n time.sleep(1)\n`;
 // The gateway is transport only: authenticate the original physical host's
 // existing pinned key under its original DNS identity, never the discovered IP.
 return['-F','/dev/null','-T','-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o','ForwardAgent=no','-o','ClearAllForwardings=yes','-o','PermitLocalCommand=no','-o','ConnectTimeout=5','-o','ConnectionAttempts=1','-o','ServerAliveInterval=3','-o','ServerAliveCountMax=2','-o','ControlMaster=no','-o','ControlPath=none','-o','GlobalKnownHostsFile=/dev/null','-o','UserKnownHostsFile='+p.pin,'-o','HostKeyAlias='+p.host,'-o','CheckHostIP=no','-o','UpdateHostKeys=no','-o','VerifyHostKeyDNS=no','-o','HostKeyAlgorithms=ssh-ed25519',p.user+'@'+gateway,'exec /usr/bin/nice -n 15 /usr/bin/python3 -u -c '+quote(python)];
}
function coldArchiveCommand(config){
 const p=profile(config);if(!p)throw Error('Existing original physical host archive binding unavailable');
 const helper=path.join(__dirname,'pipeline-original-host-archive.py'),s=fs.lstatSync(helper,{bigint:true});
 if(!s.isFile()||s.isSymbolicLink()||fs.realpathSync(helper)!==helper||s.nlink!==1n||s.size<1n||s.size>65536n||s.mode&0o022n||(process.getuid&&s.uid!==BigInt(process.getuid())))throw Error('Authored original-host archive helper unavailable');
 const sameHelper=value=>['dev','ino','mode','uid','gid','nlink','size','birthtimeNs','mtimeNs','ctimeNs'].every(key=>s[key]===value[key]);
 const fd=fs.openSync(helper,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);let source;
 try{
  if(!sameHelper(fs.fstatSync(fd,{bigint:true})))throw Error('Archive helper inode changed');
  source=fs.readFileSync(fd);
  if(!sameHelper(fs.fstatSync(fd,{bigint:true}))||!sameHelper(fs.lstatSync(helper,{bigint:true})))throw Error('Archive helper changed');
 }finally{fs.closeSync(fd);}
 // Reuse the exact existing pinned, noninteractive route. Only this fixed
 // source-owned receiver is admitted; no remote path or shell is caller input.
 const args=command(p,crypto.randomUUID(),false);
 args[args.length-1]='exec /usr/bin/nice -n 15 /usr/bin/python3 -u -c '+quote(source.toString('utf8'))+' '+quote(p.deviceId)+' '+quote(p.host)+' '+quote(p.vmName);
 return {args,binding:{deviceId:p.deviceId,physicalHost:p.host,vmName:p.vmName,sha256:p.key},helperSha256:crypto.createHash('sha256').update(source).digest('hex')};
}
function decode(line,nonce,p,requireFresh=true){
 const v=JSON.parse(line),keys=['kind','nonce','deviceId','physicalHost','vmName','observedAt','freeBytes','diskIdentity'];
 if(!v||Object.keys(v).sort().join(',')!==keys.sort().join(',')||v.kind!=='aglit-original-host-capacity-v1'||v.nonce!==nonce||v.deviceId!==p.deviceId||v.physicalHost!==p.host||v.vmName!==p.vmName||!Number.isSafeInteger(v.freeBytes)||v.freeBytes<0||!Number.isSafeInteger(v.observedAt)||!Array.isArray(v.diskIdentity)||v.diskIdentity.length!==3||v.diskIdentity.some(n=>!Number.isSafeInteger(n)||n<=0))throw capacityError('malformed-frame');
 if(requireFresh&&Date.now()-v.observedAt>5000)throw capacityError('stale-frame');
 if(v.observedAt-Date.now()>2000)throw capacityError('future-frame');
 return v;
}
function inspect(config){
 const p=profile(config);if(!p)return null;
 const old=cache.get(p.key);if(old&&Date.now()-old.observedAt>=-2000&&Date.now()-old.observedAt<2000)return old;
 const nonce=crypto.randomUUID(),r=spawnSync('/usr/bin/ssh',command(p,nonce,false),{encoding:'utf8',timeout:10000,maxBuffer:8192,stdio:['ignore','pipe','pipe']});
 if(r.error||r.status!==0||r.stderr.trim()||r.stdout.trim().split('\n').length!==1)throw Error('Authenticated original host capacity probe unavailable; keep build queued');
 const value=decode(r.stdout.trim(),nonce,p);if(profile(config)?.key!==p.key)throw Error('Original host trust pin changed during capacity probe');cache.set(p.key,value);return value;
}
function watch(config,onPressure,minimum){
 if(typeof onPressure!=='function'||!Number.isSafeInteger(minimum)||minimum<require('./pipeline-disk-budget.cjs').RUNNING_RESERVE_BYTES)throw Error('Bounded original-host reserve and pressure handler required');
 const p=profile(config);if(!p)return Object.assign(()=>Promise.resolve(),{ready:Promise.resolve()});
 return watchIndependent(config,p,onPressure,minimum);
}
// Keep sampling independent of synchronous source/custody operations in callers.
// The literal is self-contained so the same worker runs in the public bundle.
const monitorSource=String.raw`
'use strict';
const {parentPort,workerData:d}=require('node:worker_threads');
const fs=require('node:fs'),crypto=require('node:crypto'),{spawn}=require('node:child_process'),{performance}=require('node:perf_hooks');
let last=d.initial,buffer='',closed=false,failed=false,streamReady=false,receivedStreamFrame=false,killTimer,closeDeadline,pendingCheck;
const started=performance.now(),boundedMs=value=>Math.max(-86400000,Math.min(86400000,Math.round(value)));
let frameCount=0,lastReceive,lastFrameGapMs=null,lastReceiveGapMs=null,lastCheck=started,lastCheckDelayMs=0,maxCheckDelayMs=0;
const diagnostics=observed=>({watchElapsedMs:boundedMs(performance.now()-started),frameCount,
 frameAgeMs:observed?boundedMs(Date.now()-observed.observedAt):null,receiveAgeMs:lastReceive===undefined?null:boundedMs(performance.now()-lastReceive),
 lastFrameGapMs,lastReceiveGapMs,checkDelayMs:boundedMs(Math.max(lastCheckDelayMs,performance.now()-lastCheck-1000)),
 maxCheckDelayMs:boundedMs(Math.max(maxCheckDelayMs,performance.now()-lastCheck-1000)),lastFreeBytes:observed?.freeBytes??null,minimumBytes:d.minimum});
const child=spawn('/usr/bin/ssh',d.args,{stdio:['ignore','pipe','pipe']});
const close=()=>{if(closed)return;closed=true;clearInterval(timer);if(pendingCheck)clearImmediate(pendingCheck);child.kill('SIGTERM');killTimer=setTimeout(()=>child.kill('SIGKILL'),5000);closeDeadline=setTimeout(()=>parentPort.postMessage({type:'close-failed'}),8000);};
const fail=(reason,observed=last)=>{if(closed||failed)return;failed=true;parentPort.postMessage({type:'pressure',reason,diagnostics:diagnostics(observed)});close();};
const pinUnchanged=()=>{
 const s=fs.lstatSync(d.pin);if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||s.uid!==process.getuid()||(s.mode&0o077)||s.size>4096||fs.realpathSync(d.pin)!==d.pin)return false;
 const fd=fs.openSync(d.pin,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
 try{const held=fs.fstatSync(fd);if(held.ino!==s.ino||held.dev!==s.dev||held.size!==s.size)return false;const bytes=Buffer.alloc(4097),count=fs.readSync(fd,bytes,0,bytes.length,0),after=fs.fstatSync(fd),named=fs.lstatSync(d.pin);return count===s.size&&count<=4096&&after.ino===s.ino&&after.mtimeMs===s.mtimeMs&&after.ctimeMs===s.ctimeMs&&named.ino===s.ino&&named.dev===s.dev&&crypto.createHash('sha256').update(bytes.subarray(0,count)).digest('hex')===d.pinSha256;}finally{fs.closeSync(fd);}
};
const check=()=>{if(closed||failed)return;try{
 const checkedAt=performance.now();lastCheckDelayMs=Math.max(0,checkedAt-lastCheck-1000);maxCheckDelayMs=Math.max(maxCheckDelayMs,lastCheckDelayMs);lastCheck=checkedAt;
 if(!last||Date.now()-last.observedAt>5000)return fail('stale-frame');
 if(last.observedAt-Date.now()>2000)return fail('future-frame');
 if(last.freeBytes<d.minimum)return fail('low-space');
 if(!pinUnchanged())return fail('trust-pin');
 if(receivedStreamFrame&&!streamReady){streamReady=true;parentPort.postMessage({type:'ready'});}
}catch{fail('trust-pin');}};
const queueCheck=()=>{if(closed||failed||pendingCheck)return;pendingCheck=setImmediate(()=>{pendingCheck=undefined;check();});};
const timer=setInterval(queueCheck,1000);
child.stdout.on('data',bytes=>{try{
 buffer+=bytes.toString('utf8');if(buffer.length>8192)return fail('malformed-frame');
 let end;while((end=buffer.indexOf('\n'))>=0){const line=buffer.slice(0,end);buffer=buffer.slice(end+1);const next=JSON.parse(line);
  const keys=['kind','nonce','deviceId','physicalHost','vmName','observedAt','freeBytes','diskIdentity'];
  if(!next||Object.keys(next).sort().join(',')!==keys.sort().join(',')||next.kind!=='aglit-original-host-capacity-v1'||next.nonce!==d.nonce||next.deviceId!==d.initial.deviceId||next.physicalHost!==d.initial.physicalHost||next.vmName!==d.initial.vmName||!Number.isSafeInteger(next.freeBytes)||next.freeBytes<0||!Number.isSafeInteger(next.observedAt)||!Array.isArray(next.diskIdentity)||next.diskIdentity.length!==3||next.diskIdentity.some(n=>!Number.isSafeInteger(n)||n<=0))return fail('malformed-frame');
  if(next.observedAt-Date.now()>2000)return fail('future-frame');
  if(JSON.stringify(next.diskIdentity)!==JSON.stringify(last.diskIdentity))return fail('disk-identity');
  if(next.observedAt<last.observedAt)return fail('malformed-frame');
  const receivedAt=performance.now();lastFrameGapMs=boundedMs(next.observedAt-last.observedAt);lastReceiveGapMs=lastReceive===undefined?null:boundedMs(receivedAt-lastReceive);lastReceive=receivedAt;frameCount=Math.min(Number.MAX_SAFE_INTEGER,frameCount+1);
  if(next.freeBytes<d.minimum)return fail('low-space',next);last=next;receivedStreamFrame=true;
 }
 queueCheck();
}catch{fail('malformed-frame');}});
child.stderr.on('data',()=>fail('ssh-stderr'));child.on('error',()=>fail('ssh-error'));child.on('exit',()=>{if(!closed)fail('ssh-exit');});
child.once('close',()=>{closed=true;clearInterval(timer);if(pendingCheck)clearImmediate(pendingCheck);clearTimeout(killTimer);clearTimeout(closeDeadline);parentPort.postMessage({type:'closed'});parentPort.close();});
parentPort.on('message',message=>{if(message?.type==='close')close();});parentPort.once('close',close);
check();
`;
function watchIndependent(config,p,onPressure,minimum){
 const initial=inspect(config),nonce=crypto.randomUUID();
 if(profile(config)?.key!==p.key)throw capacityError('trust-pin');
 const {Worker}=require('node:worker_threads');
 let closed=false,failed=false,streamReady=false,nativeClosed=false,resolveReady,rejectReady,resolveClosed,rejectClosed;
 const ready=new Promise((resolve,reject)=>{resolveReady=resolve;rejectReady=reject;});ready.catch(()=>{});
 const settled=new Promise((resolve,reject)=>{resolveClosed=resolve;rejectClosed=reject;});settled.catch(()=>{});
 const worker=new Worker(monitorSource,{eval:true,workerData:{args:command(p,nonce,true),nonce,initial,minimum,pin:p.pin,pinSha256:p.pinSha256}});
 const close=()=>{if(!closed){closed=true;clearInterval(bindingTimer);if(!streamReady)rejectReady(capacityError('ssh-exit'));worker.postMessage({type:'close'});}return settled;};
 const fail=(reason,diagnostics)=>{if(failed||closed)return;failed=true;const error=capacityError(reason);if(diagnostics)error.capacityDiagnostics=Object.freeze(diagnostics);rejectReady(error);close();
  try{onPressure(error);}finally{if(diagnostics)try{process.stderr.write(JSON.stringify({kind:'aglit-original-host-capacity-failure-v1',reason:error.capacityReason,...diagnostics})+'\n');}catch{}}
 };
 const bindingTimer=setInterval(()=>{if(closed)return;try{if(profile(config)?.key!==p.key)fail('trust-pin');}catch{fail('trust-pin');}},1000);bindingTimer.unref?.();
 worker.on('message',message=>{
  if(message?.type==='closed'){nativeClosed=true;return;}
  if(message?.type==='close-failed'){rejectClosed(Error('Original host capacity SSH close unconfirmed'));return;}
  if(message?.type==='pressure'){fail(message.reason,message.diagnostics);return;}
  if(message?.type==='ready'&&!closed){try{if(profile(config)?.key!==p.key)return fail('trust-pin');streamReady=true;resolveReady();}catch{fail('trust-pin');}}
 });
 worker.on('error',()=>fail('ssh-error'));
 worker.once('exit',code=>{if(!closed)fail('ssh-exit');if(code===0&&nativeClosed)resolveClosed();else rejectClosed(Error('Original host capacity SSH close unconfirmed'));});
 return Object.assign(close,{ready});
}
module.exports={inspect,watch,coldArchiveCommand};
