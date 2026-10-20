import path from 'node:path';
import {createHash} from 'node:crypto';
import {parseReceipt} from '../../../scripts/deploy/github-package-contract.cjs';
import {parseCustomerPublicReleaseCheck,type CustomerPublicReleaseCheck} from '../../host-setup-shared/src/contracts/customer-public-release-check';
import {parseCustomerManagedWindowsVBoxEnrollment,type CustomerManagedWindowsVBoxEnrollment} from '../../host-setup-shared/src/contracts/customer-managed-windows-vbox';
import {parseManagedPublicReleaseToolsInput,completeManagedPublicReleaseToolsProof,type ManagedPublicReleaseToolsInput,type ManagedPublicReleaseToolsProof} from '../../host-setup-shared/src/contracts/managed-public-release-tools.cjs';
import schema from '../../host-setup-shared/src/contracts/customer-managed-windows-public-release-proof.schema.json';
import type {CustomerManagedWindowsVBoxBinding} from './customer-windows-managed-vbox';
import {assertCustomerManagedWindowsVBoxBinding} from './customer-windows-managed-vbox';
import type {CustomerWindowsGuestRuntime} from './customer-windows-guest-runtime';
import type {admitWindowsPublicRelease} from './customer-windows-release-artifact';

type Artifact=Awaited<ReturnType<typeof admitWindowsPublicRelease>>;
export type ManagedWindowsReleaseCheckInput={selector:CustomerPublicReleaseCheck;requestId:string;artifact:Artifact;observe?:ManagedPublicReleaseToolsInput['observe'];signal:AbortSignal};
export type ManagedWindowsReleaseCheckResult={guest:ManagedPublicReleaseToolsProof;native:Readonly<CustomerManagedWindowsVBoxEnrollment>};
export type ManagedWindowsPublicReleaseProof={kind:'aglit-windows-managed-public-release-proof-v1';selector:CustomerPublicReleaseCheck;requestId:string;host:Record<string,any>;artifact:Artifact;native:Readonly<CustomerManagedWindowsVBoxEnrollment>;guest:ManagedPublicReleaseToolsProof;startedAt:number;completedAt:number};
const hash=(v:string)=>createHash('sha256').update(v).digest('hex');
const canonical=(v:unknown)=>JSON.stringify(v,(_k,x)=>x&&typeof x==='object'&&!Array.isArray(x)?Object.fromEntries(Object.keys(x).sort().map(k=>[k,x[k]])):x);
function need(v:unknown):asserts v{if(!v)throw Error('Actual native managed public release proof required');}
const closed=(v:any,keys:readonly string[])=>need(v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).sort().join(',')===[...keys].sort().join(','));
const sha=(v:unknown)=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);

/** The installed Host admits the real public ZIP first. A selector cannot
 * substitute a build fingerprint or a native guest scope. */
function toolsInput(native:CustomerManagedWindowsVBoxEnrollment,selectorValue:CustomerPublicReleaseCheck,artifact:Artifact,observe?:ManagedPublicReleaseToolsInput['observe']):Readonly<ManagedPublicReleaseToolsInput>{
 const selector=parseCustomerPublicReleaseCheck(selectorValue),receipt=parseReceipt(artifact.receipt);
 const definition=selector.package==='desktop-app'?schema.$defs.desktopArtifact:schema.$defs.hostArtifact;
 closed(artifact,definition.required);
 need(receipt.package===selector.package&&receipt.platform==='win'&&receipt.sourceCommit===selector.sourceCommit&&receipt.version===selector.version&&hash(JSON.stringify(receipt))===selector.receiptSha256);
 need(native.deviceId===selector.deviceId&&native.publicKeyFingerprint===selector.deviceFingerprint);
 const asset=receipt.assets.find((v:{name:string})=>v.name.endsWith('.zip'));
 need(asset&&artifact.zipSha256===asset.sha256&&artifact.zipBytes===asset.size);
 const zip={zipName:asset.name,zipBytes:artifact.zipBytes,zipSha256:artifact.zipSha256};
 const publicBuild=selector.package==='desktop-app'&&'buildFingerprint' in artifact
  ?{...zip,buildInfoSha256:artifact.buildInfoSha256,buildFingerprint:artifact.buildFingerprint}
  :selector.package==='host-app'&&'hostFiles' in artifact
   ?{kind:'aglit-public-windows-host-build-v1' as const,sourceCommit:selector.sourceCommit,version:selector.version,...zip,hostFiles:artifact.hostFiles}
   :undefined;
 need(publicBuild);
 return parseManagedPublicReleaseToolsInput({package:selector.package,channel:selector.channel,source:selector.sourceCommit,version:selector.version,receiptSha256:selector.receiptSha256,publicBuild,deviceId:selector.deviceId,fingerprint:selector.deviceFingerprint,expectedGuest:{sid:native.guestSid,hardwareId:native.guestHardwareId},...(observe!==undefined?{observe}:{})});
}
function assertGuest(guest:unknown,input:ManagedPublicReleaseToolsInput):asserts guest is ManagedPublicReleaseToolsProof{
 need(completeManagedPublicReleaseToolsProof(guest,'win32'));const proof=guest as ManagedPublicReleaseToolsProof;
 need(proof.package===input.package&&proof.channel===input.channel&&proof.receiptSha256===input.receiptSha256&&proof.deviceId===input.deviceId&&proof.deviceFingerprint===input.fingerprint&&canonical(proof.publicBuild)===canonical(input.publicBuild));
 const r=proof.runtime;
 need(r&&typeof r.generationId==='string'&&r.generationId.length>0&&r.generationId.length<=256&&Number.isSafeInteger(r.pid)&&r.pid>1&&Number.isSafeInteger(r.mainPort)&&r.mainPort>0&&r.mainPort<=65535&&/^[a-f0-9]{40}$/.test(r.sourceCommit)&&sha(r.buildFingerprint));
 if(input.package==='desktop-app')need(r.sourceCommit===input.source&&r.version===input.version&&'buildFingerprint' in input.publicBuild&&r.buildFingerprint===input.publicBuild.buildFingerprint);
 need(Number.isSafeInteger(proof.startedAt)&&Number.isSafeInteger(proof.completedAt)&&(proof.completedAt as number)>=(proof.startedAt as number));
}

/** No customer-local provider selection, account import or receipt is read. */
export async function verifyManagedWindowsPublicRelease(runtime:CustomerWindowsGuestRuntime,binding:CustomerManagedWindowsVBoxBinding,data:ManagedWindowsReleaseCheckInput):Promise<ManagedWindowsReleaseCheckResult>{
 closed(data,['selector','requestId','artifact','signal',...(Object.hasOwn(data,'observe')?['observe']:[])]);
 const selector=parseCustomerPublicReleaseCheck(data.selector);
 need(data.requestId===hash(JSON.stringify(selector))&&data.signal instanceof AbortSignal);
 data.signal.throwIfAborted();await assertCustomerManagedWindowsVBoxBinding(binding);
 if(Object.hasOwn(data,'observe'))need(data.observe!==undefined);
 const native=parseCustomerManagedWindowsVBoxEnrollment(binding.enrollment),input=toolsInput(native,selector,data.artifact,data.observe);
 const guest=await runtime.verifyManagedPublicReleaseTools(binding,input,data.signal);
 data.signal.throwIfAborted();await assertCustomerManagedWindowsVBoxBinding(binding);assertGuest(guest,input);
 // These are observed admitted pins; they never mint a native capability.
 return Object.freeze({native,guest});
}

/** Schema-first strict outer envelope. Nested receipt, native enrollment and
 * selector use their existing authoritative parsers, not copied allowlists. */
export function parseManagedWindowsPublicReleaseProof(value:unknown):ManagedWindowsPublicReleaseProof{
 const v=value as ManagedWindowsPublicReleaseProof;closed(v,schema.required);need(v.kind===schema.properties.kind.const);
 const selector=parseCustomerPublicReleaseCheck(v.selector),native=parseCustomerManagedWindowsVBoxEnrollment(v.native),input=toolsInput(native,selector,v.artifact);
 need(v.requestId===hash(JSON.stringify(selector))&&Number.isSafeInteger(v.startedAt)&&v.startedAt>0&&Number.isSafeInteger(v.completedAt)&&v.completedAt>=v.startedAt);
 closed(v.host,schema.$defs.host.required);
 const h=v.host;need(h.kind===schema.$defs.host.properties.kind.const&&Number.isSafeInteger(h.pid)&&h.pid>1&&[h.birthDigest,h.executableSha256,h.asarSha256,h.entrySha256,h.sidSha256].every(sha)&&typeof h.sourceCommit==='string'&&/^[a-f0-9]{40}$/.test(h.sourceCommit)&&typeof h.version==='string'&&/^\d+\.\d+\.\d+$/.test(h.version)&&typeof h.executable==='string'&&h.executable.length<=32760&&path.win32.isAbsolute(h.executable)&&h.hostBinding===native.hostBinding&&h.sidSha256===hash(native.runtimeSid));
 assertGuest(v.guest,input);
 if(selector.package==='host-app')need('hostFiles' in v.artifact&&h.sourceCommit===selector.sourceCommit&&h.version===selector.version&&canonical(v.artifact.hostFiles)===canonical({executableSha256:h.executableSha256,asarSha256:h.asarSha256,entrySha256:h.entrySha256}));
 return v;
}
