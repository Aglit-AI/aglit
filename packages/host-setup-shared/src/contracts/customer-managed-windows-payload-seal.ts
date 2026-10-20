import {parseCustomerManagedWindowsVBoxEnrollment,type CustomerManagedWindowsVBoxEnrollment} from './customer-managed-windows-vbox';

/** Private protocol data only. Native ownership and same-operation copy custody
 * are established by the main-owned transport, never by these fields. */
export interface CustomerManagedWindowsPayloadSealRequest {
  readonly binding:Readonly<CustomerManagedWindowsVBoxEnrollment>;
  readonly slot:'payload'|'signer';
  readonly bytes:number;
  readonly sha256:string;
}
export function parseCustomerManagedWindowsPayloadSealRequest(value:unknown):Readonly<CustomerManagedWindowsPayloadSealRequest>{
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).sort().join(',')!=='binding,bytes,sha256,slot')throw Error('Closed managed payload seal request required');
  const v=value as Record<string,unknown>;
  if((v.slot!=='payload'&&v.slot!=='signer')||typeof v.bytes!=='number'||!Number.isSafeInteger(v.bytes)||v.bytes<1||v.bytes>(v.slot==='signer'?4*1024**2:1024**4)||typeof v.sha256!=='string'||!/^[a-f0-9]{64}$/.test(v.sha256))throw Error('Exact copied managed slot pins required');
  return Object.freeze({binding:parseCustomerManagedWindowsVBoxEnrollment(v.binding),slot:v.slot,bytes:v.bytes,sha256:v.sha256});
}
