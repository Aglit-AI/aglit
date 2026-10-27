import fs from 'node:fs';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {customerGuestAccountRotationIntentMaxBytes,parseCustomerGuestAccountRotationIntent,type CustomerGuestAccountRotationOwner as Owner,type CustomerGuestAccountRotationIntent as Journal} from '../../host-setup-shared/src/contracts/customer-guest-account-rotation-intent.cjs';

type Provider='codex'|'grok';
type Receipt={version:1;state:'ready';provider:Provider;accountId:string;installationId:string;hostBinding:string;vmId:string;sha:string};
const unavailable=()=>Error('Original guest account rotation unavailable');
const hash=(bytes:Buffer)=>createHash('sha256').update(bytes).digest('hex');
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const digest=/^[a-f0-9]{64}$/;
const stamp=(s:fs.Stats)=>[s.dev,s.ino,s.size,s.mtimeMs,s.ctimeMs,s.uid,s.mode,s.nlink].join(':');
const keys=(value:unknown,expected:string)=>!!value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).sort().join(',')===expected;

/** Native-only transaction over the existing credential and copy receipt. The
 * fixed pending intent is committed before either original file changes. Only
 * its exact owner, account, payload and old/new digest pair may finish it. */
export function customerGuestAccountRotation(deps:{home:string;profile:string;owner:Readonly<Owner>;provider:Provider;accountId:string;
  assertOwner():void;read(file:string,maximum:number):Buffer;credentialAccountId(bytes:Buffer,expected?:string):string|null}) {
  if(process.platform!=='darwin'||!['codex','grok'].includes(deps.provider)||typeof deps.accountId!=='string'||!uuid.test(deps.accountId)||
      !path.isAbsolute(deps.home)||!path.isAbsolute(deps.profile)||deps.owner.guestUid!==process.getuid?.())throw unavailable();
  const owner:Owner={kind:deps.owner.kind,installationId:deps.owner.installationId,hostBinding:deps.owner.hostBinding,
    vmId:deps.owner.vmId,guestUid:deps.owner.guestUid,enrollmentRevision:deps.owner.enrollmentRevision};
  if(!keys(deps.owner,'enrollmentRevision,guestUid,hostBinding,installationId,kind,vmId')||owner.kind!=='customer-local-guest-owner-v1'||
      typeof owner.installationId!=='string'||!uuid.test(owner.installationId)||typeof owner.enrollmentRevision!=='string'||!uuid.test(owner.enrollmentRevision)||
      typeof owner.hostBinding!=='string'||!/^customer-mac:[a-f0-9]{64}$/.test(owner.hostBinding)||typeof owner.vmId!=='string'||!/^aglit-[0-9a-f-]{36}$/.test(owner.vmId))throw unavailable();
  const authDirectory=path.join(deps.home,'.'+deps.provider),receiptDirectory=path.join(deps.profile,'provider-account-copies');
  const file=path.join(authDirectory,'auth.json'),receiptFile=path.join(receiptDirectory,deps.provider+'.json');
  const pending=path.join(receiptDirectory,deps.provider+'.rotation.json'),lockFile=path.join(receiptDirectory,deps.provider+'.rotation.lock');
  const directory=(value:string)=>{const st=fs.lstatSync(value);if(!st.isDirectory()||st.isSymbolicLink()||st.uid!==owner.guestUid||(st.mode&0o077)||fs.realpathSync(value)!==value)throw unavailable();return st};
  const authStamp=directory(authDirectory),receiptStamp=directory(receiptDirectory);
  const assertDirectories=()=>{for(const [value,original] of [[authDirectory,authStamp],[receiptDirectory,receiptStamp]] as const){const st=directory(value);if(st.dev!==original.dev||st.ino!==original.ino||st.uid!==original.uid||st.mode!==original.mode)throw unavailable()}};
  const syncDirectory=(value:string)=>{directory(value);const fd=fs.openSync(value,fs.constants.O_RDONLY|fs.constants.O_DIRECTORY|fs.constants.O_NOFOLLOW);try{const held=fs.fstatSync(fd),named=fs.lstatSync(value);if(held.dev!==named.dev||held.ino!==named.ino)throw unavailable();fs.fsyncSync(fd)}finally{fs.closeSync(fd)}};
  const readReceipt=()=>{const bytes=deps.read(receiptFile,4096);try{const value=JSON.parse(bytes.toString('utf8')) as Receipt;
    if(!keys(value,'accountId,hostBinding,installationId,provider,sha,state,version,vmId')||value.version!==1||value.state!=='ready'||value.provider!==deps.provider||
        value.accountId!==deps.accountId||value.installationId!==owner.installationId||value.hostBinding!==owner.hostBinding||value.vmId!==owner.vmId||typeof value.sha!=='string'||!digest.test(value.sha))throw unavailable();
    return{value,sha:hash(bytes)};
  }finally{bytes.fill(0)}};
  const remove=(target:string,expected:string)=>{const before=fs.lstatSync(target),bytes=deps.read(target,target===pending?customerGuestAccountRotationIntentMaxBytes:1048576);try{if(hash(bytes)!==expected)throw unavailable()}finally{bytes.fill(0)}deps.assertOwner();assertDirectories();if(stamp(fs.lstatSync(target))!==stamp(before))throw unavailable();fs.unlinkSync(target);syncDirectory(path.dirname(target))};
  const write=(target:string,bytes:Buffer)=>{deps.assertOwner();assertDirectories();const fd=fs.openSync(target,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_NOFOLLOW,0o600);
    try{fs.writeFileSync(fd,bytes);fs.fsyncSync(fd)}finally{fs.closeSync(fd)}syncDirectory(path.dirname(target));
  };
  const replace=(target:string,bytes:Buffer,expected:string)=>{
    const before=fs.lstatSync(target),previous=deps.read(target,target===file?1048576:4096);
    try{if(hash(previous)!==expected||stamp(fs.lstatSync(target))!==stamp(before))throw unavailable()}finally{previous.fill(0)}
    const temp=target+'.rotation-'+randomUUID()+'.tmp';let owned:fs.Stats|undefined;
    try{write(temp,bytes);owned=fs.lstatSync(temp);if(stamp(fs.lstatSync(target))!==stamp(before))throw unavailable();
      deps.assertOwner();assertDirectories();fs.renameSync(temp,target);syncDirectory(path.dirname(target));
    }finally{if(owned){try{const st=fs.lstatSync(temp);if(st.dev!==owned.dev||st.ino!==owned.ino)throw unavailable();fs.unlinkSync(temp);syncDirectory(path.dirname(temp))}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error}}}
  };
  const syncFile=(target:string)=>{const before=fs.lstatSync(target),fd=fs.openSync(target,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);try{if(stamp(fs.fstatSync(fd))!==stamp(before))throw unavailable();fs.fsyncSync(fd);if(stamp(fs.lstatSync(target))!==stamp(before))throw unavailable()}finally{fs.closeSync(fd)}syncDirectory(path.dirname(target))};
  const readPending=():{journal:Journal;sha:string}|null=>{
    let bytes:Buffer;try{bytes=deps.read(pending,customerGuestAccountRotationIntentMaxBytes)}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return null;throw error}
    try{const value=parseCustomerGuestAccountRotationIntent(JSON.parse(bytes.toString('utf8')),owner,deps.provider,deps.accountId);
      return{journal:value,sha:hash(bytes)};
    }finally{bytes.fill(0)}
  };
  const payloadPath=(journal:Journal)=>path.join(receiptDirectory,deps.provider+'.rotation-'+journal.transactionId+'.credential');
  const recover=()=>{
    const intent=readPending();if(!intent)return;const journal=intent.journal;
    const payload=deps.read(payloadPath(journal),1048576);let current:Buffer|undefined;
    try{
      current=deps.read(file,1048576);
      if(hash(payload)!==journal.newSha||deps.credentialAccountId(payload,journal.credentialAccountId??undefined)!==journal.credentialAccountId)throw unavailable();
      const receipt=readReceipt(),currentSha=hash(current);
      if(deps.credentialAccountId(current,journal.credentialAccountId??undefined)!==journal.credentialAccountId||
          !(receipt.value.sha===journal.oldSha&&(currentSha===journal.oldSha||currentSha===journal.newSha)||receipt.value.sha===journal.newSha&&currentSha===journal.newSha))throw unavailable();
      if(currentSha===journal.oldSha)replace(file,payload,journal.oldSha);
      if(receipt.value.sha===journal.oldSha){const bytes=Buffer.from(JSON.stringify({...receipt.value,sha:journal.newSha}));try{replace(receiptFile,bytes,receipt.sha)}finally{bytes.fill(0)}}
      // Retry an earlier fsync failure before discarding the durable intent.
      syncFile(file);syncFile(receiptFile);assertDirectories();deps.assertOwner();
      const saved=deps.read(file,1048576);try{if(hash(saved)!==journal.newSha||readReceipt().value.sha!==journal.newSha)throw unavailable()}finally{saved.fill(0)}
      remove(pending,intent.sha);remove(payloadPath(journal),journal.newSha);
    }finally{payload.fill(0);current?.fill(0)}
  };
  const withLock=<T>(action:()=>T):T=>{
    deps.assertOwner();assertDirectories();
    // Short independent transaction lock; never acquire the upstream session
    // lock here, so a refresh holder can persist without lock-order inversion.
    const fd=fs.openSync(lockFile,fs.constants.O_RDWR|fs.constants.O_CREAT|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK|0x20,0o600);
    try{const held=fs.fstatSync(fd),named=fs.lstatSync(lockFile);if(!held.isFile()||held.uid!==owner.guestUid||held.nlink!==1||(held.mode&0o777)!==0o600||held.size!==0||held.dev!==named.dev||held.ino!==named.ino||fs.realpathSync(lockFile)!==lockFile)throw unavailable();
      deps.assertOwner();assertDirectories();return action();
    }finally{fs.closeSync(fd)}
  };
  const readCredential=()=>{const receipt=readReceipt(),bytes=deps.read(file,1048576);try{if(hash(bytes)!==receipt.value.sha)throw unavailable();deps.credentialAccountId(bytes);return bytes}catch(error){bytes.fill(0);throw error}};
  return{
    credential(){try{return withLock(()=>{recover();return readCredential()})}catch{throw unavailable()}},
    rotate(input:Buffer){
      if(!Buffer.isBuffer(input)||!input.length||input.length>1048576)throw unavailable();const next=Buffer.from(input);
      try{withLock(()=>{
        recover();const old=readCredential();let credentialAccountId:string|null;
        try{credentialAccountId=deps.credentialAccountId(old);if(deps.credentialAccountId(next,credentialAccountId??undefined)!==credentialAccountId)throw unavailable();
          const oldSha=hash(old),newSha=hash(next);if(oldSha===newSha)return;
          const journal:Journal={kind:'customer-guest-account-rotation-v1',version:1,transactionId:randomUUID(),owner,provider:deps.provider,accountId:deps.accountId,credentialAccountId,oldSha,newSha};
          parseCustomerGuestAccountRotationIntent(journal,owner,deps.provider,deps.accountId);
          write(payloadPath(journal),next);
          const temp=pending+'.'+journal.transactionId+'.tmp',metadata=Buffer.from(JSON.stringify(journal));
          try{write(temp,metadata);if(readPending())throw unavailable();deps.assertOwner();assertDirectories();fs.renameSync(temp,pending);syncDirectory(receiptDirectory)}finally{metadata.fill(0)}
          recover();
        }finally{old.fill(0)}
      })}catch{throw unavailable()}finally{next.fill(0)}
    },
  };
}
