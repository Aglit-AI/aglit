import {createHash,createPublicKey,sign,type KeyObject} from 'node:crypto';
import {customerGuestReleaseDomain,parseCustomerGuestReleasePayload,parseCustomerGuestReleaseTrust,verifyCustomerGuestRelease,type CustomerGuestReleaseEnvelope,type CustomerGuestReleaseTrust} from '../../packages/host-setup-shared/src/contracts/customer-guest-release-contract';

/** Source-only producer API. Caller supplies its existing native signing capability;
 * this module reads no key files, exports no private key, builds no App and publishes nothing. */
export function sealCustomerGuestRelease(input:unknown,signingKey:KeyObject,installedTrust:unknown,now=Date.now()):CustomerGuestReleaseEnvelope {
 const trust=parseCustomerGuestReleaseTrust(installedTrust),release=parseCustomerGuestReleasePayload(input,now);
 if(signingKey.type!=='private'||signingKey.asymmetricKeyType!=='ed25519'||createHash('sha256').update(createPublicKey(signingKey).export({type:'spki',format:'der'})).digest('hex')!==trust.keyId)throw Error('Original guest release signing capability required');
 const payload=JSON.stringify(release);
 const signature=sign(null,Buffer.concat([Buffer.from(customerGuestReleaseDomain),Buffer.from(payload)]),signingKey).toString('base64');
 const envelope=Object.freeze({kind:'aglit-customer-guest-release-envelope-v1' as const,keyId:trust.keyId,payload,signature});
 verifyCustomerGuestRelease(envelope,trust,release.baseline.platform,now);
 return envelope;
}
/** Explicit initial host enrollment; no generated or fallback private key. */
export function customerGuestReleaseTrust(publicKey:KeyObject,minimumSequence:number):CustomerGuestReleaseTrust {
 if(publicKey.type!=='public'||publicKey.asymmetricKeyType!=='ed25519')throw Error('Existing public guest release key required');
 return parseCustomerGuestReleaseTrust({kind:'aglit-customer-guest-release-trust-v1',protocol:1,minimumSequence,keyId:createHash('sha256').update(publicKey.export({type:'spki',format:'der'})).digest('hex'),publicKey:publicKey.export({type:'spki',format:'pem'}).toString()});
}
