/** Closed, historical guest proof. This result never grants computer access. */
export interface CustomerWindowsNativeReadiness {
  local_installation_id:string;
  state:'waiting-for-native-onboarding'|'validating'|'validated'|'revoked';
  reason:'start-chat'|'choose-one-chat'|'browser-action-pending'|'browser-frame-pending'|'browser-action-rejected'|'verified'|'owner-or-invocation-changed'|'expired';
  sessionId?:string;
  validatedAt?:number;
  imageAssetUri?:string;
}

export function readCustomerWindowsNativeReadiness(value:unknown,installationId:string):Readonly<CustomerWindowsNativeReadiness>{
  if(!value||typeof value!=='object'||Array.isArray(value))throw new Error('Native readiness response required');
  const v=value as Record<string,unknown>;
  const keys=new Set(['local_installation_id','state','reason','sessionId','validatedAt','imageAssetUri']);
  if(Object.keys(v).some(key=>!keys.has(key))||v.local_installation_id!==installationId||
    !['waiting-for-native-onboarding','validating','validated','revoked'].includes(v.state as string)||
    !['start-chat','choose-one-chat','browser-action-pending','browser-frame-pending','browser-action-rejected','verified','owner-or-invocation-changed','expired'].includes(v.reason as string)||
    (v.sessionId!==undefined&&(typeof v.sessionId!=='string'||! /^[A-Za-z0-9_-]{1,128}$/.test(v.sessionId))))throw new Error('Closed owner-bound native readiness required');
  if(v.state==='validated'){
    const asset=typeof v.imageAssetUri==='string'?/^\/session-assets\/([A-Za-z0-9_-]+)\/([A-Za-z0-9_-]+)\/native-control\/browser\/([1-9][0-9]{0,15})\/[a-f0-9]{64}\.(png|jpg)$/.exec(v.imageAssetUri):null;
    if(v.reason!=='verified'||!v.sessionId||!asset||asset[2]!==v.sessionId||!Number.isSafeInteger(Number(asset[3]))||!Number.isSafeInteger(v.validatedAt)||Number(v.validatedAt)<0)throw new Error('Actual native browser proof required');
  }else if(v.reason==='verified'||v.validatedAt!==undefined||v.imageAssetUri!==undefined)throw new Error('Unverified readiness cannot contain browser proof');
  return Object.freeze({...v}) as unknown as Readonly<CustomerWindowsNativeReadiness>;
}
