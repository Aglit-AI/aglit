import {createHash,createPublicKey,verify} from 'node:crypto';
import {parseCustomerGuestBaseline,type CustomerGuestBaseline} from './customer-guest-baseline-contract';
import {parseCustomerWindowsGuestBaseline,type CustomerWindowsGuestBaseline} from './customer-windows-guest-baseline-contract';

export const customerGuestReleaseProtocol=1 as const;
export const customerGuestReleaseDomain='aglit-customer-guest-release-v1\n';
export type CustomerGuestReleaseTrust=Readonly<{kind:'aglit-customer-guest-release-trust-v1';protocol:1;keyId:string;publicKey:string;minimumSequence:number}>;
export type CustomerGuestReleasePayload=Readonly<{kind:'aglit-customer-guest-release-v1';protocol:1;sequence:number;expiresAt:number;baseline:CustomerGuestBaseline|CustomerWindowsGuestBaseline}>;
export type CustomerGuestReleaseEnvelope=Readonly<{kind:'aglit-customer-guest-release-envelope-v1';keyId:string;payload:string;signature:string}>;
const closed=(value:unknown,keys:string):value is Record<string,unknown>=>Boolean(value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).sort().join(',')===keys);
const sha=(value:unknown):value is string=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
export function parseCustomerGuestReleaseTrust(value:unknown):CustomerGuestReleaseTrust {
 if(!closed(value,'keyId,kind,minimumSequence,protocol,publicKey')||value.kind!=='aglit-customer-guest-release-trust-v1'||value.protocol!==customerGuestReleaseProtocol||!sha(value.keyId)||typeof value.publicKey!=='string'||value.publicKey.length>256||!/^-----BEGIN PUBLIC KEY-----\r?\n[A-Za-z0-9+/]{59}=\r?\n-----END PUBLIC KEY-----(?:\r?\n)?$/.test(value.publicKey)||!Number.isSafeInteger(value.minimumSequence)||Number(value.minimumSequence)<1)throw Error('Pinned guest release trust required');
 const key=createPublicKey(value.publicKey);if(key.asymmetricKeyType!=='ed25519'||createHash('sha256').update(key.export({type:'spki',format:'der'})).digest('hex')!==value.keyId)throw Error('Actual guest release verification key required');
 return Object.freeze({...value}) as CustomerGuestReleaseTrust;
}
export function parseCustomerGuestReleasePayload(value:unknown,now=Date.now()):CustomerGuestReleasePayload {
 if(!closed(value,'baseline,expiresAt,kind,protocol,sequence')||value.kind!=='aglit-customer-guest-release-v1'||value.protocol!==customerGuestReleaseProtocol||!Number.isSafeInteger(value.sequence)||Number(value.sequence)<1||!Number.isSafeInteger(value.expiresAt)||Number(value.expiresAt)<=now||Number(value.expiresAt)>now+90*86400000)throw Error('Current compatible guest release required');
 const input=value.baseline as {platform?:unknown};
 const baseline=input?.platform==='darwin'?parseCustomerGuestBaseline(input):parseCustomerWindowsGuestBaseline(input);
 if(!['aglit-customer-native-guest-archive-v2','aglit-customer-windows-native-archive-v2'].includes(baseline.kind))throw Error('Independent guest releases require archives, never Git feeds');
 return Object.freeze({...value,baseline}) as CustomerGuestReleasePayload;
}
/** Detached signature covers exact UTF-8 payload bytes. No caller role, URL or source claim grants trust. */
export function verifyCustomerGuestRelease(value:unknown,installedTrust:unknown,platform:'darwin'|'win32',now=Date.now()):CustomerGuestReleasePayload {
 const trust=parseCustomerGuestReleaseTrust(installedTrust);
 if(!closed(value,'keyId,kind,payload,signature')||value.kind!=='aglit-customer-guest-release-envelope-v1'||value.keyId!==trust.keyId||typeof value.payload!=='string'||value.payload.length<16||value.payload.length>4*1024*1024||typeof value.signature!=='string'||!/^[A-Za-z0-9+/]{86}==$/.test(value.signature))throw Error('Closed signed guest release envelope required');
 const bytes=Buffer.from(value.payload,'utf8'),signature=Buffer.from(value.signature,'base64');
 if(signature.length!==64||signature.toString('base64')!==value.signature||!verify(null,Buffer.concat([Buffer.from(customerGuestReleaseDomain),bytes]),createPublicKey(trust.publicKey),signature))throw Error('Guest release signature rejected');
 const release=parseCustomerGuestReleasePayload(JSON.parse(bytes.toString('utf8')),now);
 if(release.sequence<trust.minimumSequence||release.baseline.platform!==platform)throw Error('Guest release protocol/platform/sequence rejected');
 return release;
}
