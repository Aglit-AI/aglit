'use strict';
const customerGuestAccountRotationIntentMaxBytes=8192;

// Pure metadata validation only. Actual native enrollment, private-file
// custody and provider credential validation remain the caller's authority.
// Keep this function self-contained for the fixed authored Host guest program.
function parseCustomerGuestAccountRotationIntent(value,owner,provider,accountId){
  try{
    const keys=(v,expected)=>!!v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).sort().join(',')===expected;
    const uuid=v=>typeof v==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(v);
    const sha=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
    if(!keys(owner,'enrollmentRevision,guestUid,hostBinding,installationId,kind,vmId')||owner.kind!=='customer-local-guest-owner-v1'||
        !uuid(owner.installationId)||!uuid(owner.enrollmentRevision)||!Number.isSafeInteger(owner.guestUid)||owner.guestUid<1||
        typeof owner.hostBinding!=='string'||!/^customer-mac:[a-f0-9]{64}$/.test(owner.hostBinding)||typeof owner.vmId!=='string'||!/^aglit-[0-9a-f-]{36}$/.test(owner.vmId)||
        !['codex','grok'].includes(provider)||!uuid(accountId)||
        !keys(value,'accountId,credentialAccountId,kind,newSha,oldSha,owner,provider,transactionId,version')||
        value.kind!=='customer-guest-account-rotation-v1'||value.version!==1||!uuid(value.transactionId)||value.provider!==provider||value.accountId!==accountId||
        !sha(value.oldSha)||!sha(value.newSha)||value.oldSha===value.newSha||
        !keys(value.owner,'enrollmentRevision,guestUid,hostBinding,installationId,kind,vmId')||Object.keys(owner).some(key=>value.owner[key]!==owner[key])||
        (provider==='codex'?(typeof value.credentialAccountId!=='string'||!value.credentialAccountId||value.credentialAccountId.length>256||/[\x00-\x20\x7f]/.test(value.credentialAccountId)):value.credentialAccountId!==null))throw Error();
    return Object.freeze({...value,owner:Object.freeze({...value.owner})});
  }catch{throw Error('Original guest account rotation unavailable')}
}
module.exports={customerGuestAccountRotationIntentMaxBytes,parseCustomerGuestAccountRotationIntent};
