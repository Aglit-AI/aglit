'use strict';
// Bounded signed compilation custody, independent of disposable Pipeline jobs.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {inspectArchive,assertBaseline,regularFile,privateDirectory,sha,MAX_BYTES}=require('../../packages/desktop-app/api/src/services/deploy/runtime-release.cjs');
const {gitFeed}=require('../../packages/desktop-app/api/src/services/deploy/runtime-release-git.cjs');
// Exact signed inputs determine validity; capacity, not age, controls eviction.
const MAX_COUNT=3,MAX_TOTAL_BYTES=192*1024*1024;
const HEX=/^[a-f0-9]{64}$/;
function exact(value,keys){if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(k=>!keys.includes(k))||keys.some(k=>!Object.hasOwn(value,k)))throw Error('Unknown pending archive metadata');}
function validateIdentity(value){
  exact(value,['source','platform','arch','keyId','feedUrl','baselineFingerprint','sourceDigest']);
  if(Object.values(value).some(x=>typeof x!=='string')||!/^[a-f0-9]{40}$/.test(value.source)||!['darwin','linux'].includes(value.platform)||!['arm64','x64'].includes(value.arch)||
      !HEX.test(value.keyId)||!HEX.test(value.baselineFingerprint)||!/^[a-f0-9]{40}$/.test(value.sourceDigest))throw Error('Invalid pending archive identity');
  gitFeed(value.feedUrl);
  return Object.fromEntries(['source','platform','arch','keyId','feedUrl','baselineFingerprint','sourceDigest'].map(k=>[k,value[k]]));
}
function durableWrite(file,bytes){const fd=fs.openSync(file,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_NOFOLLOW,0o400);try{fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}}
function file(file,limit){const s=fs.lstatSync(file);if(s.uid!==process.getuid()||s.mode&0o022)throw Error('Pending archive file custody changed');return regularFile(file,limit);}
function recordId(record){return sha(Buffer.from(JSON.stringify(record.identity)+'\n'+record.archiveSha256));}
function recordAt(root,name){
  if(!HEX.test(name))throw Error('Unknown pending archive owner; preserve it');
  const directory=path.join(root,name);privateDirectory(directory,true);
  if(fs.readdirSync(directory).sort().join(',')!=='archive.gz,metadata.json')throw Error('Unknown pending archive content; preserve it');
  const record=JSON.parse(file(path.join(directory,'metadata.json'),16384));
  exact(record,['version','identity','archiveSha256','archiveBytes','manifestSha256','compiledByJobId','createdAt',...(record.version===1?['expiresAt']:[])]);
  record.identity=validateIdentity(record.identity);
  const validLegacyExpiry=record.version!==1||(Number.isSafeInteger(record.expiresAt)&&
    [2,24].some(hours=>record.expiresAt-record.createdAt===hours*60*60*1000));
  if(![1,2].includes(record.version)||!HEX.test(record.archiveSha256)||!HEX.test(record.manifestSha256)||!Number.isSafeInteger(record.archiveBytes)||record.archiveBytes<1||record.archiveBytes>MAX_BYTES||
      typeof record.compiledByJobId!=='string'||!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(record.compiledByJobId)||
      !Number.isSafeInteger(record.createdAt)||record.createdAt<0||!validLegacyExpiry||record.createdAt>Date.now()+5000||recordId(record)!==name)throw Error('Invalid pending archive provenance');
  const bytes=file(path.join(directory,'archive.gz'),MAX_BYTES);
  if(bytes.length!==record.archiveBytes||sha(bytes)!==record.archiveSha256)throw Error('Pending signed archive changed; preserve for inspection');
  return {directory,record,bytes};
}
async function locked(stateDirectory,fn){
  if(!path.isAbsolute(stateDirectory))throw Error('Absolute protected Pipeline state required');
  privateDirectory(stateDirectory,true);
  const root=path.join(stateDirectory,'runtime-pending');
  if(!fs.existsSync(root))fs.mkdirSync(root,{mode:0o700});
  privateDirectory(root,true);
  const lock=path.join(root,'.lock');fs.mkdirSync(lock,{mode:0o700}); // Never reclaim an unknown/crashed owner.
  try{
    const names=fs.readdirSync(root).filter(name=>name!=='.lock');
    if(names.length>MAX_COUNT||names.some(name=>!HEX.test(name)))throw Error('Pending custody exceeds bounded inventory; owner inspection required');
    let total=0;
    for(const name of names){const stat=fs.lstatSync(path.join(root,name,'archive.gz'));total+=stat.size;if(total>MAX_TOTAL_BYTES)throw Error('Pending custody exceeds its byte budget; preserve for inspection');}
    const entries=names.map(name=>recordAt(root,name));
    // Version-one expiry fields are validated for compatibility but no longer
    // invalidate otherwise verified bytes. Neither reads nor retries refresh age.
    return await fn(root,entries);
  }finally{fs.rmdirSync(lock);}
}
function options(input,retain){
  exact(input,['stateDirectory','identity','publicKey','baseline','archive',...(retain?['compiledByJobId']:[])]);
  const identity=validateIdentity(input.identity),keyId=sha(crypto.createPublicKey(input.publicKey).export({type:'spki',format:'der'}));
  if(identity.keyId!==keyId||input.baseline?.fingerprint!==identity.baselineFingerprint||!path.isAbsolute(input.archive))throw Error('Pending release key or baseline mismatch');
  privateDirectory(path.dirname(input.archive),true);
  return identity;
}
async function verify(archive,input,identity){
  const inspected=await inspectArchive(archive,input.publicKey),m=inspected.envelope.manifest;
  assertBaseline(m,input.baseline,identity.platform,identity.arch);
  if(m.source!==identity.source)throw Error('Pending compilation source mismatch');
  return inspected;
}
async function resumePending(input){
  const identity=options(input,false);
  return locked(input.stateDirectory,async(_root,entries)=>{
    const matches=entries.filter(e=>JSON.stringify(e.record.identity)===JSON.stringify(identity)).sort((a,b)=>a.record.createdAt-b.record.createdAt);
    if(!matches.length)return null;
    const chosen=matches[0],inspected=await verify(path.join(chosen.directory,'archive.gz'),input,identity);
    if(sha(inspected.envelopeBytes)!==chosen.record.manifestSha256)throw Error('Pending signed manifest changed');
    // The copy uses the held/read bytes whose digest was just checked; verify the
    // destination signature again before any external publication/admission.
    fs.writeFileSync(input.archive,chosen.bytes,{flag:'wx',mode:0o444});
    await verify(input.archive,input,identity);
    return chosen.record;
  });
}
async function retainPending(input){
  const identity=options(input,true),inspected=await verify(input.archive,input,identity),bytes=file(input.archive,MAX_BYTES);
  const record={version:2,identity,archiveSha256:sha(bytes),archiveBytes:bytes.length,manifestSha256:sha(inspected.envelopeBytes),compiledByJobId:input.compiledByJobId,createdAt:Date.now()};
  if(typeof input.compiledByJobId!=='string'||!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(input.compiledByJobId)||bytes.length>MAX_TOTAL_BYTES)throw Error('Invalid bounded compilation provenance');
  return locked(input.stateDirectory,async(root,entries)=>{
    const name=recordId(record),existing=entries.find(e=>path.basename(e.directory)===name);
    if(existing)return existing.record; // Never replace immutable bytes/provenance on a hit.
    entries.sort((a,b)=>a.record.createdAt-b.record.createdAt);
    let total=entries.reduce((n,e)=>n+e.record.archiveBytes,0);
    while(entries.length>=MAX_COUNT||total+bytes.length>MAX_TOTAL_BYTES){const old=entries.shift();if(!old)throw Error('Pending archive exceeds budget');fs.rmSync(old.directory,{recursive:true});total-=old.record.archiveBytes;}
    // Do not invent an admitted/active job or use a fictitious PID retention pin.
    const directory=path.join(root,name);fs.mkdirSync(directory,{mode:0o700});
    durableWrite(path.join(directory,'archive.gz'),bytes);
    durableWrite(path.join(directory,'metadata.json'),JSON.stringify(record)+'\n');
    const verified=recordAt(root,name),readback=await verify(path.join(directory,'archive.gz'),input,identity);
    if(sha(readback.envelopeBytes)!==record.manifestSha256)throw Error('Retained manifest changed during copy');
    const fd=fs.openSync(directory,fs.constants.O_RDONLY);try{fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
    return verified.record;
  });
}
module.exports={resumePending,retainPending,MAX_COUNT,MAX_TOTAL_BYTES};
