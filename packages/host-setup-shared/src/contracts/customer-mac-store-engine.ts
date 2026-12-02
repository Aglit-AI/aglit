import {customerMacVendorImageForDigest} from './customer-mac-vendor-image-catalog.cjs';
import {createHash} from 'node:crypto';

export interface MacStoreEnginePackage {
  kind: 'aglit-mac-store-engine-package-v1';
  sourceCommit: string; version: string;
  bundleIdentifier: 'ai.aglit.mobile'; teamIdentifier: 'JXF6MR68Q8';
  codePrefixBytes: number; codePrefixSha256: string;
}
export function parseMacStoreEnginePackage(value: unknown): Readonly<MacStoreEnginePackage> {
  const v = value as MacStoreEnginePackage;
  if (!v || typeof v !== 'object' || Array.isArray(v) ||
      Object.keys(v).sort().join(',') !== 'bundleIdentifier,codePrefixBytes,codePrefixSha256,kind,sourceCommit,teamIdentifier,version' ||
      v.kind !== 'aglit-mac-store-engine-package-v1' || v.bundleIdentifier !== 'ai.aglit.mobile' || v.teamIdentifier !== 'JXF6MR68Q8' ||
      typeof v.sourceCommit !== 'string' || !/^[a-f0-9]{40}$/.test(v.sourceCommit) ||
      typeof v.version !== 'string' || !/^\d+\.\d+\.\d+$/.test(v.version) || v.version.split('.').some(x=>Number(x)>65535) ||
      !Number.isSafeInteger(v.codePrefixBytes) || v.codePrefixBytes < 32 || v.codePrefixBytes > 4*1024**2 ||
      typeof v.codePrefixSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(v.codePrefixSha256))
    throw Error('Signed App Store native engine package required');
  return Object.freeze({...v});
}
/** Source-code custody across Apple's nested-code re-signing. This is never an
 * alternative to actual native signature/team/sandbox admission. */
export function macStoreEngineCodePrefix(bytes: Buffer): Readonly<{bytes:number;sha256:string}> {
  const fail = () => { throw Error('Original arm64 App Store native engine required'); };
  if (bytes.length < 32 || bytes.length > 8*1024**2 || bytes.readUInt32LE(0)!==0xfeedfacf ||
      bytes.readUInt32LE(4)!==0x100000c || bytes.readUInt32LE(8)!==0 || bytes.readUInt32LE(12)!==2) return fail();
  const count=bytes.readUInt32LE(16),length=bytes.readUInt32LE(20),copy=Buffer.from(bytes);
  if (!count || count>128 || length>1024**2 || 32+length>bytes.length) return fail();
  let at=32,signature:number|undefined,linkedit=false;
  for(let i=0;i<count;i++) {
    if(at+8>32+length)return fail();const command=bytes.readUInt32LE(at),size=bytes.readUInt32LE(at+4);
    if(size<8||size%8||at+size>32+length)return fail();
    if(command===0x1d){
      if(signature!==undefined||size!==16)return fail();signature=bytes.readUInt32LE(at+8);
      if(signature<32+length||signature>4*1024**2||signature+bytes.readUInt32LE(at+12)!==bytes.length)return fail();
      copy.writeUInt32LE(0,at+12);
    }
    if(command===0x19&&bytes.subarray(at+8,at+24).equals(Buffer.from('__LINKEDIT\0\0\0\0\0\0'))){
      if(linkedit||size!==72)return fail();linkedit=true;
      copy.writeBigUInt64LE(0n,at+32);copy.writeBigUInt64LE(0n,at+48);
    }
    at+=size;
  }
  if(at!==32+length||signature===undefined||!linkedit)return fail();
  return Object.freeze({bytes:signature,sha256:createHash('sha256').update(copy.subarray(0,signature)).digest('hex')});
}

export interface MacStoreEngineEvent {
  readonly kind:'aglit-mac-store-engine-event-v1';readonly phase:'oauth-library-ready'|'image-recovered'|'image-ready'|'context-ready'|'starting'|'restoring'|'running'|'view-ready'|'view-unavailable'|'suspended'|'stopped'|'failed'|'refused';
  readonly pid:number;readonly code?:string;
}
export function parseMacStoreEngineEvent(value:unknown):Readonly<MacStoreEngineEvent> {
  const v=value as MacStoreEngineEvent,failure=v?.phase==='failed'||v?.phase==='refused';
  if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).sort().join(',')!==(failure?'code,kind,phase,pid':'kind,phase,pid')||
    v.kind!=='aglit-mac-store-engine-event-v1'||!Number.isSafeInteger(v.pid)||v.pid<2||v.pid>2147483647||
    !['oauth-library-ready','image-recovered','image-ready','context-ready','starting','restoring','running','view-ready','view-unavailable','suspended','stopped','failed','refused'].includes(v.phase)||
    (failure&&!(typeof v.code==='string'&&['MAS_VM_INPUT_INVALID','MAS_VM_CONTEXT_REQUIRED','MAS_VM_CUSTODY_REQUIRED','MAS_VM_CONFIGURATION_INVALID','MAS_VM_START_FAILED','MAS_VM_SUSPEND_FAILED','MAS_VM_STORAGE_REQUIRED'].includes(v.code))))
    throw Error('Closed native App Store engine event required');
  return Object.freeze({...v});
}

export function parseMacStoreImageImport(value:unknown):Readonly<{kind:'aglit-mac-store-image-import-v1';vmId:string;vmDirectory:string;imageDigest:string;bootstrapArchiveSha256:string}> {
  const v=value as {kind:'aglit-mac-store-image-import-v1';vmId:string;vmDirectory:string;imageDigest:string;bootstrapArchiveSha256:string};
  if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).sort().join(',')!=='bootstrapArchiveSha256,imageDigest,kind,vmDirectory,vmId'||
    v.kind!=='aglit-mac-store-image-import-v1'||typeof v.vmId!=='string'||!/^([a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12})$/.test(v.vmId)||
    typeof v.vmDirectory!=='string'||!v.vmDirectory.startsWith('/')||v.vmDirectory.length>4096||/[\x00-\x1f\x7f]/.test(v.vmDirectory)||
    typeof v.bootstrapArchiveSha256!=='string'||! /^[a-f0-9]{64}$/.test(v.bootstrapArchiveSha256))throw Error('Closed original App Store image import required');
  customerMacVendorImageForDigest(v.imageDigest);
  return Object.freeze({...v});
}

export function parseMacStoreImageRecovery(value:unknown):Readonly<{kind:'aglit-mac-store-image-recovery-v1';vmId:string;vmDirectory:string;imageDigest:string;closedWitnessSha256:string}> {
  const v=value as {kind:'aglit-mac-store-image-recovery-v1';vmId:string;vmDirectory:string;imageDigest:string;closedWitnessSha256:string};
  if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).sort().join(',')!=='closedWitnessSha256,imageDigest,kind,vmDirectory,vmId'||v.kind!=='aglit-mac-store-image-recovery-v1'||typeof v.closedWitnessSha256!=='string'||! /^[a-f0-9]{64}$/.test(v.closedWitnessSha256))throw Error('Closed failed App Store import recovery required');
  parseMacStoreImageImport({kind:'aglit-mac-store-image-import-v1',vmId:v.vmId,vmDirectory:v.vmDirectory,imageDigest:v.imageDigest,bootstrapArchiveSha256:v.closedWitnessSha256});
  return Object.freeze({...v});
}
