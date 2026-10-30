'use strict';
// Fixed original-guest SDK reader. Credentials stay in this process's memory;
// neither argv, worker messages nor stdout contain the private SDK configuration.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {execFileSync}=require('node:child_process');
const fail=()=>{throw Error('Enrolled original Host capacity unavailable');};
const exact=(v,keys)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).sort().join(',')===keys.slice().sort().join(',');
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const hash=b=>crypto.createHash('sha256').update(b).digest('hex');
const stamp=s=>[s.dev,s.ino,s.mode,s.uid,s.gid,s.nlink,s.size,s.birthtimeNs,s.mtimeNs,s.ctimeNs].map(String).join(':');
function directory(p){const s=fs.lstatSync(p);if(!s.isDirectory()||s.isSymbolicLink()||s.uid!==process.getuid()||(s.mode&0o077)||fs.realpathSync(p)!==p)fail();}
function held(file){
 const before=fs.lstatSync(file,{bigint:true});
 if(!before.isFile()||before.isSymbolicLink()||before.uid!==BigInt(process.getuid())||before.nlink!==1n||(before.mode&0o777n)!==0o600n||before.size<1n||before.size>16384n||fs.realpathSync(file)!==file)fail();
 const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
 try{
  const bytes=fs.readFileSync(fd),identity=stamp(before);
  const check=()=>{if(stamp(fs.fstatSync(fd,{bigint:true}))!==identity||stamp(fs.lstatSync(file,{bigint:true}))!==identity)fail();};
  check();return{bytes,check,close(){bytes.fill(0);fs.closeSync(fd)}};
 }catch(error){fs.closeSync(fd);throw error;}
}
function discovery(){
 if(process.platform!=='darwin')return null;
 const model=execFileSync('/usr/sbin/sysctl',['-n','hw.model'],{encoding:'utf8',timeout:3000,maxBuffer:256,stdio:['ignore','pipe','ignore']}).trim();
 const parent=path.join(os.userInfo().homedir,'Library/Application Support/Aglit Customer Guest'),profile=path.join(parent,'profile'),file=path.join(profile,'native-local-owner.json');
 let present=true;try{fs.lstatSync(file)}catch(error){if(error.code!=='ENOENT')throw error;present=false;}
 if(!present){
  // An unconfigured/unknown VM is not a standalone physical builder.
  if(/^(?:Mac\d+,\d+|(?:MacBookPro|MacBookAir|MacBook|MacPro|Macmini|MacStudio|iMacPro|iMac|Xserve)\d+,\d+)$/.test(model))return null;
  return fail();
 }
 if(!/^VirtualMac\d+,\d+$/.test(model))fail();directory(parent);directory(profile);
 const input=held(file);
 try{
  const value=JSON.parse(input.bytes);
  if(!exact(value,['kind','installationId','hostBinding','vmId','guestUid','enrollmentRevision'])||value.kind!=='customer-local-guest-owner-v1'||
    value.guestUid!==process.getuid()||!uuid.test(value.installationId)||!uuid.test(value.enrollmentRevision)||
    typeof value.vmId!=='string'||!value.vmId.startsWith('aglit-')||!uuid.test(value.vmId.slice(6))||!/^customer-mac:[a-f0-9]{64}$/.test(value.hostBinding))fail();
  input.check();const {installationId,hostBinding,vmId,enrollmentRevision}=value;
  return{profile,file,owner:{installationId,hostBinding,vmId,enrollmentRevision},ownerSha256:hash(input.bytes)};
 }finally{input.close()}
}
function bindingUnchanged(binding){
 const parent=path.join(os.userInfo().homedir,'Library/Application Support/Aglit Customer Guest'),profile=path.join(parent,'profile');
 if(!binding||binding.profile!==profile||binding.file!==path.join(profile,'native-local-owner.json'))return false;
 directory(parent);directory(profile);const input=held(binding.file);
 try{input.check();return hash(input.bytes)===binding.ownerSha256}finally{input.close()}
}
function validateFrame(frame,binding,initial){
 if(!exact(frame,['kind','owner','leaseId','observedAt','freeBytes','diskIdentity'])||frame.kind!=='aglit-enrolled-host-capacity-frame-v1'||
   !exact(frame.owner,['installationId','hostBinding','vmId','enrollmentRevision'])||JSON.stringify(frame.owner)!==JSON.stringify(binding.owner)||
   !uuid.test(frame.leaseId)||!Number.isSafeInteger(frame.observedAt)||frame.observedAt<=0||!Number.isSafeInteger(frame.freeBytes)||frame.freeBytes<0||
   typeof frame.diskIdentity!=='string'||!/^[a-f0-9]{64}$/.test(frame.diskIdentity))fail();
 if(Date.now()-frame.observedAt>5000||frame.observedAt-Date.now()>2000)fail();
 if(initial&&(frame.leaseId!==initial.leaseId||frame.diskIdentity!==initial.diskIdentity||frame.observedAt<initial.observedAt))fail();
 return frame;
}
async function readCapacity(binding,signal){
 if(!bindingUnchanged(binding))fail();
 const ipc=path.join(binding.profile,'ipc');directory(ipc);
 const input=held(path.join(ipc,'sdk-ipc.json'));
 try{
  const config=JSON.parse(input.bytes),origin=new URL(config.httpBaseUrl);
  if(origin.protocol!=='http:'||!['127.0.0.1','[::1]','localhost'].includes(origin.hostname)||!origin.port||origin.username||origin.password||origin.pathname!=='/'||origin.search||origin.hash||
    typeof config.token!=='string'||config.token.length<16||config.token.length>8192||/[\x00-\x20\x7f]/.test(config.token))fail();
  const nonce=crypto.randomUUID();
  const response=await fetch(new URL('/customer-guest/host-vm-control',origin),{method:'POST',redirect:'error',
    headers:{'content-type':'application/json','x-aglit-sdk-authorization':config.token,'Connection':'close'},
    body:JSON.stringify({version:1,action:'read-capacity',nonce}),signal:signal?AbortSignal.any([signal,AbortSignal.timeout(2000)]):AbortSignal.timeout(2000)});
  if(!response.ok||!response.body)fail();
  const chunks=[];let length=0;
  for await(const chunk of response.body){length+=chunk.length;if(length>8192)fail();chunks.push(Buffer.from(chunk));}
  const value=JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if(!exact(value,['version','action','nonce','owner','lease_id','capacity'])||value.version!==1||value.action!=='read-capacity'||value.nonce!==nonce||
    !exact(value.capacity,['kind','observedAt','freeBytes','diskIdentity'])||value.capacity.kind!=='aglit-enrolled-host-capacity-v1')fail();
  input.check();if(!bindingUnchanged(binding))fail();
  return validateFrame({kind:'aglit-enrolled-host-capacity-frame-v1',owner:value.owner,leaseId:value.lease_id,
    observedAt:value.capacity.observedAt,freeBytes:value.capacity.freeBytes,diskIdentity:value.capacity.diskIdentity},binding);
 }finally{input.close()}
}
module.exports={discovery,bindingUnchanged,validateFrame,readCapacity};
if(require.main===module){
 if(process.argv.length!==2)process.exitCode=1;
 else Promise.resolve().then(()=>{const binding=discovery();if(!binding)fail();return readCapacity(binding)}).then(value=>process.stdout.write(JSON.stringify(value)+'\n'),()=>{process.stderr.write('Original enrolled Host capacity unavailable; keep package work waiting.\n');process.exitCode=75;});
}
