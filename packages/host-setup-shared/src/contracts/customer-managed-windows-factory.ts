/** Closed protocol metadata. Only the original-host native reader admits file
 * custody; these parsers never mint device, account, SDK or licensing authority. */
export interface CustomerManagedWindowsFactorySelector {
 readonly version:1;readonly kind:'aglit-managed-windows-employee-prepare-selector-v1';readonly operationId:string;readonly requestSha256:string;
}
export interface CustomerManagedWindowsFactoryPlan {
 readonly version:1;readonly kind:'aglit-managed-windows-employee-prepare-plan-v1';readonly operationId:string;
 readonly deviceId:string;readonly hostBinding:string;readonly runtimeSid:string;readonly originalHostDns:string;
 readonly originalVmId:string;readonly originalVmName:string;readonly retiredEnrollmentSha256:string;readonly registrySha256:string;readonly publicKeyFingerprint:string;
 readonly image:Readonly<{sha256:string;bytes:number}>;
}
export interface CustomerManagedWindowsFactoryWindowsLicenseAcknowledgment {
 readonly version:1;readonly kind:'aglit-managed-windows-employee-windows-license-acknowledgment-v1';readonly operationId:string;readonly imageSha256:string;readonly windowsLicenseConfirmed:true;
}
const sha256=/^[a-f0-9]{64}$/,uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/,operation=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
function need(value:unknown):asserts value {if(!value)throw Error('Closed original Windows employee preparation required');}
function closed(value:unknown,keys:string):Record<string,unknown>{need(value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).sort().join(',')===keys);return value as Record<string,unknown>;}
function text(value:unknown,pattern:RegExp,maximum=Infinity):value is string {return typeof value==='string'&&value.length<=maximum&&pattern.test(value);}
export function parseCustomerManagedWindowsFactorySelector(value:unknown):Readonly<CustomerManagedWindowsFactorySelector>{
 const v=closed(value,'kind,operationId,requestSha256,version');need(v.version===1&&v.kind==='aglit-managed-windows-employee-prepare-selector-v1'&&text(v.operationId,operation)&&text(v.requestSha256,sha256));
 return Object.freeze({...v}) as unknown as Readonly<CustomerManagedWindowsFactorySelector>;
}
export function parseCustomerManagedWindowsFactoryPlan(value:unknown):Readonly<CustomerManagedWindowsFactoryPlan>{
 const v=closed(value,'deviceId,hostBinding,image,kind,operationId,originalHostDns,originalVmId,originalVmName,publicKeyFingerprint,registrySha256,retiredEnrollmentSha256,runtimeSid,version');
 need(v.version===1&&v.kind==='aglit-managed-windows-employee-prepare-plan-v1'&&text(v.operationId,operation)&&text(v.deviceId,/^[a-f0-9]{16}$/)&&text(v.hostBinding,/^customer-windows:[a-f0-9]{64}$/)&&text(v.runtimeSid,/^S-1-5-21-(?:[0-9]+-){3}[0-9]+$/,128)&&
  text(v.originalHostDns,/^[a-z0-9-]+\.tail[a-z0-9]+\.ts\.net$/,253)&&text(v.originalVmId,uuid)&&text(v.originalVmName,/^[A-Za-z0-9][A-Za-z0-9 ._-]{0,99}$/,100)&&text(v.retiredEnrollmentSha256,sha256)&&text(v.registrySha256,sha256)&&text(v.publicKeyFingerprint,sha256));
 const image=closed(v.image,'bytes,sha256');need(text(image.sha256,sha256)&&Number.isSafeInteger(image.bytes)&&Number(image.bytes)>=1024**3&&Number(image.bytes)<=16*1024**3);
 return Object.freeze({...v,image:Object.freeze({...image})}) as unknown as Readonly<CustomerManagedWindowsFactoryPlan>;
}
/** Called only on the held, admin-protected fixed acknowledgment after the
 * human operator actually confirms the Windows terms/license prerequisite. */
export function parseCustomerManagedWindowsFactoryWindowsLicenseAcknowledgment(value:unknown,plan:Readonly<Pick<CustomerManagedWindowsFactoryPlan,'operationId'|'image'>>):Readonly<CustomerManagedWindowsFactoryWindowsLicenseAcknowledgment>{
 const v=closed(value,'imageSha256,kind,operationId,version,windowsLicenseConfirmed');need(v.version===1&&v.kind==='aglit-managed-windows-employee-windows-license-acknowledgment-v1'&&v.operationId===plan.operationId&&v.imageSha256===plan.image.sha256&&v.windowsLicenseConfirmed===true);
 return Object.freeze({...v}) as unknown as Readonly<CustomerManagedWindowsFactoryWindowsLicenseAcknowledgment>;
}
