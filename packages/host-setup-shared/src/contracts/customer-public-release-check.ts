/** Selectors only; the native owner independently admits public bytes and its
 * original guest. No commands, paths, credentials, grants or success flags. */
export interface CustomerPublicReleaseCheck {
 kind:'aglit-public-release-check-v1'; package:'desktop-app'|'host-app'; channel:'canary'|'stable';
 sourceCommit:string; version:string; receiptSha256:string; deviceId:string; deviceFingerprint:string;
}
export const CUSTOMER_PUBLIC_RELEASE_CHECK_FLAG='--aglit-public-release-check=';
export function parseCustomerPublicReleaseCheck(value:unknown):Readonly<CustomerPublicReleaseCheck> {
 const v=value as CustomerPublicReleaseCheck;
 if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).sort().join(',')!=='channel,deviceFingerprint,deviceId,kind,package,receiptSha256,sourceCommit,version'||
  v.kind!=='aglit-public-release-check-v1'||!['desktop-app','host-app'].includes(v.package)||!['canary','stable'].includes(v.channel)||
  typeof v.version!=='string'||v.version.length>64||!/^\d+\.\d+\.\d+$/.test(v.version)||
  typeof v.sourceCommit!=='string'||!/^[a-f0-9]{40}$/.test(v.sourceCommit)||typeof v.deviceId!=='string'||!/^[a-f0-9]{16}$/.test(v.deviceId)||
  ![v.receiptSha256,v.deviceFingerprint].every(x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x)))throw Error('Closed public release selector required');
 return Object.freeze({kind:v.kind,package:v.package,channel:v.channel,sourceCommit:v.sourceCommit,version:v.version,receiptSha256:v.receiptSha256,deviceId:v.deviceId,deviceFingerprint:v.deviceFingerprint});
}
export function customerPublicReleaseCheckArgument(argv:readonly string[]):Readonly<CustomerPublicReleaseCheck>|undefined {
 const selected=argv.filter(x=>x.startsWith('--aglit-public-release-check'));
 if(!selected.length)return;
 if(selected.length!==1||!selected[0].startsWith(CUSTOMER_PUBLIC_RELEASE_CHECK_FLAG))throw Error('One fixed public release selector required');
 const encoded=selected[0].slice(CUSTOMER_PUBLIC_RELEASE_CHECK_FLAG.length);
 if(!/^[A-Za-z0-9_-]{1,2048}$/.test(encoded))throw Error('Bounded public release selector required');
 const bytes=Buffer.from(encoded,'base64url');
 if(bytes.toString('base64url')!==encoded)throw Error('Canonical public release selector required');
 return parseCustomerPublicReleaseCheck(JSON.parse(bytes.toString('utf8')));
}

export interface CustomerWindowsPublicReleaseToolsProof {
 requestId:string;deviceId:string;deviceFingerprint:string;vmId:string;ownerSha256:string;
 runtime:{generationId:string;sourceCommit:string;version:string;fingerprint:string;pid:number;birthDigest:string;executableSha256:string};
 agentId:string;sessionId:string;taskId:string;provider:string;model:string;selectionSha256:string;accountSha256:string;
 computerInventorySha256:string;ledgerSha256:string;conversationSha256:string;artifacts:{id:string;filename:string;sha256:string}[];terminalViewId:string;startedAt:number;completedAt:number;
}
export function parseCustomerWindowsPublicReleaseToolsProof(value:unknown):CustomerWindowsPublicReleaseToolsProof {
 const v=value as CustomerWindowsPublicReleaseToolsProof,id=(x:unknown)=>typeof x==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(x),sha=(x:unknown)=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
 const closed=(x:unknown,keys:string)=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).sort().join(',')===keys;
 if(!closed(v,'accountSha256,agentId,artifacts,completedAt,computerInventorySha256,conversationSha256,deviceFingerprint,deviceId,ledgerSha256,model,ownerSha256,provider,requestId,runtime,selectionSha256,sessionId,startedAt,taskId,terminalViewId,vmId')||
  ![v.requestId,v.deviceFingerprint,v.ownerSha256,v.selectionSha256,v.accountSha256,v.computerInventorySha256,v.ledgerSha256,v.conversationSha256].every(sha)||typeof v.deviceId!=='string'||!/^[a-f0-9]{16}$/.test(v.deviceId)||
  ![v.vmId,v.agentId,v.sessionId,v.taskId,v.terminalViewId].every(id)||!['codex','claude','grok','gemini'].includes(v.provider)||typeof v.model!=='string'||!v.model||v.model.length>128||
  !Number.isSafeInteger(v.startedAt)||!Number.isSafeInteger(v.completedAt)||v.completedAt<v.startedAt||
  !closed(v.runtime,'birthDigest,executableSha256,fingerprint,generationId,pid,sourceCommit,version')||!id(v.runtime.generationId)||typeof v.runtime.sourceCommit!=='string'||!/^[a-f0-9]{40}$/.test(v.runtime.sourceCommit)||typeof v.runtime.version!=='string'||!/^\d+\.\d+\.\d+$/.test(v.runtime.version)||![v.runtime.fingerprint,v.runtime.birthDigest,v.runtime.executableSha256].every(sha)||!Number.isSafeInteger(v.runtime.pid)||v.runtime.pid<2||
  !Array.isArray(v.artifacts)||v.artifacts.length!==6||new Set(v.artifacts.map(x=>x.id)).size!==6||v.artifacts.some(x=>!closed(x,'filename,id,sha256')||!id(x.id)||!sha(x.sha256)||typeof x.filename!=='string'||!/^[A-Za-z0-9_.-]{1,384}\.json$/.test(x.filename)||!x.filename.endsWith('_'+x.id+'.json')))throw Error('Closed actual Windows release tools proof required');
 return v;
}
