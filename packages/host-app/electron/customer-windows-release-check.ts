import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {parseCustomerPublicReleaseCheck,parseCustomerWindowsPublicReleaseToolsProof,type CustomerPublicReleaseCheck,type CustomerWindowsPublicReleaseToolsProof} from '../../host-setup-shared/src/contracts/customer-public-release-check';
import {readCustomerWindowsNativeFacts} from './customer-windows-native';
import {admitWindowsPublicRelease} from './customer-windows-release-artifact';
import {releaseHash,releaseProcess,releaseStore} from './customer-windows-release-native';
import {parseManagedWindowsPublicReleaseProof,type ManagedWindowsReleaseCheckInput,type ManagedWindowsReleaseCheckResult} from './customer-windows-managed-release';
import {assertCustomerManagedWindowsReleaseCollectorsClosed} from './customer-windows-guest-runtime';

const canonical=(v:unknown)=>JSON.stringify(v,(_k,x)=>x&&typeof x==='object'&&!Array.isArray(x)?Object.fromEntries(Object.keys(x).sort().map(k=>[k,x[k]])):x);
const requestId=(selector:CustomerPublicReleaseCheck)=>releaseHash(JSON.stringify(parseCustomerPublicReleaseCheck(selector)));
function installed(resources:string){
 const hashes:Record<string,string>={};let entry:any;
 for(const [key,file] of Object.entries({executableSha256:process.execPath,asarSha256:path.join(resources,'app.asar'),entrySha256:path.join(resources,'customer-host-entry.json')})){
  const s=fs.lstatSync(file);if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||s.size<1||s.size>1024**3||fs.realpathSync(file).toLowerCase()!==file.toLowerCase())throw Error('Installed native Host bytes required');
  const fd=fs.openSync(file,fs.constants.O_RDONLY);try{const hash=require('node:crypto').createHash('sha256'),buffer=Buffer.alloc(131072);let count;while((count=fs.readSync(fd,buffer,0,buffer.length,null)))hash.update(buffer.subarray(0,count));hashes[key]=hash.digest('hex');const same=(v:fs.Stats)=>[v.dev,v.ino,v.size,v.mtimeMs,v.ctimeMs].join(':')===[s.dev,s.ino,s.size,s.mtimeMs,s.ctimeMs].join(':');if(!same(fs.fstatSync(fd))||!same(fs.lstatSync(file)))throw Error('Installed Host changed');
   if(key==='entrySha256'){if(s.size>16384)throw Error('Bounded Host entry required');entry=JSON.parse(fs.readFileSync(file,'utf8'));if(releaseHash(fs.readFileSync(file))!==hashes[key])throw Error('Host entry changed');}
  }finally{fs.closeSync(fd);}
 }
 if(entry?.kind!=='aglit-customer-controller-entry-v1'||!/^[a-f0-9]{40}$/.test(entry.sourceCommit))throw Error('Installed source-owned Host required');return {sourceCommit:entry.sourceCommit as string,executableSha256:hashes.executableSha256,asarSha256:hashes.asarSha256,entrySha256:hashes.entrySha256};
}
/** No server/pipe and no renderer authority. Electron's existing OS-user-scoped
 * single-instance channel delivers one closed selector to this actual owner. */
export async function mountWindowsReleaseCheck(deps:{profile:string;resources:string;version:string;assertOwner():Promise<void>;available():boolean;
 verify?(data:{selector:CustomerPublicReleaseCheck;requestId:string;buildFingerprint?:string;observe?:true}):Promise<CustomerWindowsPublicReleaseToolsProof>;
 verifyManaged?(data:ManagedWindowsReleaseCheckInput):Promise<ManagedWindowsReleaseCheckResult>}) {
 if(process.platform!=='win32')throw Error('Native Windows release owner required');
 if(Boolean(deps.verify)===Boolean(deps.verifyManaged))throw Error('One native release verification mode required');
 await deps.assertOwner();const store=await releaseStore(deps.profile),facts=await readCustomerWindowsNativeFacts(),native=await releaseProcess(process.pid),files=installed(deps.resources);
 if(!native||native.executableSha256!==files.executableSha256)throw Error('Actual installed Host occurrence required');
 const owner={kind:'aglit-windows-release-check-owner-v1',...native,...files,version:deps.version,sidSha256:releaseHash(facts.sid),hostBinding:facts.hostBinding};
 const custody=async()=>{await deps.assertOwner();const current=await releaseProcess(process.pid);if(!current||canonical(current)!==canonical(native)||JSON.stringify(installed(deps.resources))!==JSON.stringify(files))throw Error('Original release owner changed');};
 await store.write('owner-'+process.pid+'.json',owner);
 const stopped=new AbortController(),managed=Boolean(deps.verifyManaged),proofKind=managed?'aglit-windows-managed-public-release-proof-v1':'aglit-windows-public-release-proof-v1';
 let active:Promise<void>|undefined,disposed=false;
 const run=async(selector:CustomerPublicReleaseCheck,nonce:string)=>{
  await custody();if(fs.readdirSync(store.directory).length>2048)throw Error('Release evidence capacity reached');if(disposed||!deps.available())throw Error('Original ready Host required');
  const id=requestId(selector),intent='intent-'+id+'.json',result='result-'+id+'.json';
  const artifact=await admitWindowsPublicRelease(deps.profile,selector);await custody();
  if('hostFiles' in artifact&&canonical(artifact.hostFiles)!==canonical({executableSha256:files.executableSha256,asarSha256:files.asarSha256,entrySha256:files.entrySha256}))throw Error('Running Host differs from public ZIP');
  const observe=fs.existsSync(path.join(store.directory,result));
  let retained:ManagedWindowsReleaseCheckInput['observe'];
  if(!observe){
   // CREATE_NEW reserves before the first chat/provider mutation. A prior
   // interrupted intent stays unresolved; never resend it as a new attempt.
   await store.write(intent,{kind:managed?'aglit-windows-managed-public-release-intent-v1':'aglit-windows-public-release-intent-v1',selector,requestId:id,host:owner,artifact,startedAt:Date.now()});
  }else{
   const previous=await store.read(result);if(previous.kind!==proofKind||JSON.stringify(previous.selector)!==JSON.stringify(selector)||canonical(previous.host)!==canonical(owner))throw Error('Original completed verification owner differs');
   if(managed){const original=parseManagedWindowsPublicReleaseProof(previous),attemptId=original.guest.attemptId;if(typeof attemptId!=='string')throw Error('Original managed verification attempt required');retained={generationId:original.guest.runtime.generationId,attemptId,proofSha256:releaseHash(JSON.stringify(original.guest))};}
  }
  const startedAt=Date.now();let guest:CustomerWindowsPublicReleaseToolsProof|ManagedWindowsReleaseCheckResult['guest'],native:ManagedWindowsReleaseCheckResult['native']|undefined;
  stopped.signal.throwIfAborted();
  if(deps.verifyManaged){if(observe&&!retained)throw Error('Original retained managed verification required');const response=await deps.verifyManaged({selector,requestId:id,artifact,signal:stopped.signal,...(retained?{observe:retained}:{})});
   if(!response||Object.keys(response).sort().join(',')!=='guest,native')throw Error('Closed managed release result required');guest=response.guest;native=response.native;
  }else guest=parseCustomerWindowsPublicReleaseToolsProof(await deps.verify!({selector,requestId:id,...('buildFingerprint' in artifact?{buildFingerprint:artifact.buildFingerprint}:{}),...(observe?{observe:true as const}:{})}));
  await custody();stopped.signal.throwIfAborted();if(disposed||!deps.available()||(!managed&&(guest as CustomerWindowsPublicReleaseToolsProof).requestId!==id)||guest.deviceId!==selector.deviceId||guest.deviceFingerprint!==selector.deviceFingerprint||!guest.runtime||!Number.isSafeInteger(guest.completedAt))throw Error('Original release proof differs');
  const proof={kind:proofKind,selector,requestId:id,host:owner,artifact,guest,...(managed?{native}:{}),startedAt,completedAt:Date.now()};
  if(managed)parseManagedWindowsPublicReleaseProof(proof);
  if(observe){const previous=await store.read(result);if(JSON.stringify(previous.guest)!==JSON.stringify(guest)||canonical(previous.artifact)!==canonical(artifact)||(managed&&canonical(previous.native)!==canonical(native)))throw Error('Retained actual release proof differs');
   await store.write('observed-'+id+'-'+nonce+'.json',{requestId:id,nonce,proofSha256:releaseHash(JSON.stringify(previous)),ownerBirthDigest:owner.birthDigest,observedAt:Date.now()});return;}
  await store.write(result,proof);
  await store.write('observed-'+id+'-'+nonce+'.json',{requestId:id,nonce,proofSha256:releaseHash(JSON.stringify(proof)),ownerBirthDigest:owner.birthDigest,observedAt:Date.now()});
 };
 return{
  accept(value:unknown){const packet=value as any;if(!packet||Object.keys(packet).sort().join(',')!=='kind,nonce,selector'||packet.kind!=='aglit-public-release-single-instance-v1')return false;
   const selector=parseCustomerPublicReleaseCheck(packet.selector);if(typeof packet.nonce!=='string'||!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(packet.nonce))throw Error('Native read correlation required');if(active||disposed)return true;
   active=run(selector,packet.nonce).catch(()=>{/* Intent remains unresolved; no forged result, reset or replay. */}).finally(()=>{active=undefined;});return true;
  },
  async dispose(){disposed=true;stopped.abort(Error('Original release owner is closing'));if(active)await active;if(managed)assertCustomerManagedWindowsReleaseCollectorsClosed();},
 };
}
/** Preflight BEFORE asking for the existing instance lock. Old hosts with no
 * real protocol owner hold without launching/focusing a substitute instance. */
export async function prepareWindowsReleaseCheckClient(profile:string,resources:string,selector:CustomerPublicReleaseCheck){
 const store=await releaseStore(profile),files=installed(resources),facts=await readCustomerWindowsNativeFacts();
 const names=fs.readdirSync(store.directory);if(names.length>2048)throw Error('Bounded release owner records required');
 const matches:any[]=[];
 for(const name of names.filter(n=>/^owner-[1-9][0-9]{0,9}\.json$/.test(n))){const owner=await store.read(name),native=await releaseProcess(Number(name.slice(6,-5)));if(native&&owner.kind==='aglit-windows-release-check-owner-v1'&&owner.pid===native.pid&&owner.birthDigest===native.birthDigest&&owner.executableSha256===native.executableSha256&&owner.executable.toLowerCase()===process.execPath.toLowerCase()&&owner.sourceCommit===files.sourceCommit&&owner.entrySha256===files.entrySha256&&owner.asarSha256===files.asarSha256&&owner.sidSha256===releaseHash(facts.sid)&&owner.hostBinding===facts.hostBinding)matches.push(owner);}
 if(matches.length!==1)throw Error('One supported original live Windows Host required');
 const owner=matches[0],id=requestId(selector),result='result-'+id+'.json',nonce=randomUUID(),observed='observed-'+id+'-'+nonce+'.json';
 // Original completed work is re-admitted read-only by the actual primary.
 // The fresh correlation acknowledges that observation without restamping or
 // replaying the original provider/tool receipt.
 return {packet:{kind:'aglit-public-release-single-instance-v1',selector,nonce},async wait(){
  const deadline=Date.now()+20*60000;
  while(Date.now()<deadline){
   const native=await releaseProcess(owner.pid,false);if(!native||native.birthDigest!==owner.birthDigest||native.executable.toLowerCase()!==owner.executable.toLowerCase())throw Error('Original Host ended before verification');
   if(fs.existsSync(path.join(store.directory,observed))){const finalNative=await releaseProcess(owner.pid);if(finalNative?.birthDigest!==owner.birthDigest||finalNative?.executableSha256!==owner.executableSha256)throw Error('Original result native owner differs');const proof=await store.read(result),ack=await store.read(observed);if(ack.requestId!==id||ack.nonce!==nonce||ack.ownerBirthDigest!==owner.birthDigest||ack.proofSha256!==releaseHash(JSON.stringify(proof)))throw Error('Actual read-only release observation differs');if(proof.requestId!==id||JSON.stringify(proof.selector)!==JSON.stringify(selector)||canonical(proof.host)!==canonical(owner))throw Error('Actual original release result differs');
    if(proof.kind==='aglit-windows-managed-public-release-proof-v1')return parseManagedWindowsPublicReleaseProof(proof);
    if(proof.kind!=='aglit-windows-public-release-proof-v1'||parseCustomerWindowsPublicReleaseToolsProof(proof.guest).requestId!==id)throw Error('Actual original customer release result differs');return proof;}
   await new Promise(resolve=>setTimeout(resolve,3000));
  }throw Error('Original release verification remains unresolved; preserve its chat and intent');
 }};
}
