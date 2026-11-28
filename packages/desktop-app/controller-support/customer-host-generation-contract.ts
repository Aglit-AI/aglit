import schema from '../../host-app/schema/host-generation.schema.json';

interface HostGenerationTicketV1 {
  kind:'aglit-host-generation-ticket-v1';mode:'adopted'|'current-customer'|'factory-customer';requestId:string;capability:string;sourceCommit:string;version:string;
  receiptSha256:string;resourcesSha256:string;previousSource:string;previousPid:number;previousBirth:string;identitySha256:string;accountSha256:string;accountState:'signed-in'|'signed-out';
}
export type HostGenerationTicket=HostGenerationTicketV1|(Omit<HostGenerationTicketV1,'kind'|'mode'>&{kind:'aglit-host-generation-ticket-v2';mode:'vendor-customer'});
export interface HostGenerationCurrent {
  kind:'aglit-host-generation-current-v1'|'aglit-host-generation-current-v2';requestId:string;sourceCommit:string;version:string;receiptSha256:string;
  resourcesSha256:string;previousSource:string;identitySha256:string;accountSha256:string;accountState:'signed-in'|'signed-out';pid:number;birth:string;
}
export interface HostGenerationReady {
  kind:'aglit-host-generation-ready-v1'|'aglit-host-generation-ready-v2';requestId:string;capability:string;sourceCommit:string;receiptSha256:string;
  resourcesSha256:string;identitySha256:string;accountSha256:string;accountState:'signed-in'|'signed-out';pid:number;birth:string;phase:'standby'|'active';
}
export interface HostGenerationDecision {kind:'aglit-host-generation-decision-v1'|'aglit-host-generation-decision-v2';requestId:string;capability:string;action:'commit'|'abort'}
export const hostGenerationDenied=()=>Error('Original Host generation handoff remains unresolved');
type Rule={type?:string;$ref?:string;oneOf?:Rule[];const?:unknown;enum?:unknown[];pattern?:string;minLength?:number;maxLength?:number;minimum?:number;minItems?:number;maxItems?:number;items?:Rule;additionalProperties?:boolean;required?:string[];properties?:Record<string,Rule>};
function valid(value:unknown,rule:Rule):boolean {
  if(rule.$ref){const name=rule.$ref.replace('#/$defs/','');return valid(value,(schema.$defs as unknown as Record<string,Rule>)[name]);}
  if(rule.oneOf)return rule.oneOf.filter(item=>valid(value,item)).length===1;
  if(rule.type==='null')return value===null;
  if(rule.const!==undefined&&value!==rule.const||rule.enum&&!rule.enum.includes(value))return false;
  if(rule.type==='string')return typeof value==='string'&&value.length>=(rule.minLength??0)&&value.length<=(rule.maxLength??4096)&&(!rule.pattern||new RegExp(rule.pattern).test(value));
  if(rule.type==='boolean')return typeof value==='boolean';
  if(rule.type==='number')return typeof value==='number'&&Number.isFinite(value)&&value>=(rule.minimum??0);
  if(rule.type==='array')return Array.isArray(value)&&value.length>=(rule.minItems??0)&&value.length<=(rule.maxItems??0)&&Boolean(rule.items)&&value.every(item=>valid(item,rule.items!));
  if(rule.type==='integer')return typeof value==='number'&&Number.isSafeInteger(value)&&value>=(rule.minimum??0);
  if(rule.type==='object'){
    if(!value||typeof value!=='object'||Array.isArray(value))return false;
    const row=value as Record<string,unknown>,properties=rule.properties??{};
    return (rule.required??[]).every(key=>Object.hasOwn(row,key))&&Object.keys(row).every(key=>Object.hasOwn(properties,key)&&valid(row[key],properties[key]));
  }
  return Object.hasOwn(rule,'const')||Boolean(rule.enum);
}
function parse<T>(value:unknown,name:string):T {if(!valid(value,(schema.$defs as unknown as Record<string,Rule>)[name]))throw hostGenerationDenied();return Object.freeze(value) as T;}
const versioned=(value:unknown,name:string)=>value&&typeof value==='object'&&(value as {kind?:unknown}).kind==='aglit-host-generation-'+name+'-v2'?name+'V2':name;
export const parseHostGenerationTicket=(value:unknown)=>parse<HostGenerationTicket>(value,versioned(value,'ticket'));
export const parseHostGenerationCurrent=(value:unknown)=>parse<HostGenerationCurrent>(value,versioned(value,'current'));
export const parseHostGenerationReady=(value:unknown)=>parse<HostGenerationReady>(value,versioned(value,'ready'));
export const parseHostGenerationDecision=(value:unknown)=>parse<HostGenerationDecision>(value,versioned(value,'decision'));
export interface VendorWarmIdentity {vmId:string;restoreId:string;enrollmentIdentitySha256:string;bootSessionUuid:string;guestStateSha256:string;rootEmployeeId:string;generation:{id:string;pid:number;sourceCommit:string;fingerprint:string};vm:{pid:number;birth:string;configurationSha256:string;plistSha256:string;tartSha256:string}}
export interface VendorWarmRecord {kind:'aglit-vendor-host-warm-v2';requestId:string;sourceCommit:string;version:string;receiptSha256:string;previousPid:number;previousBirth:string;previousEnrollmentSha256:string;identity:VendorWarmIdentity;phase:'prepared'|'committed'|'active';candidatePid:number|null;proofSha256:string|null;activeEnrollmentSha256:string|null}
export const parseVendorWarmRecord=(value:unknown)=>parse<VendorWarmRecord>(value,'vendorWarm');

export interface HostGenerationCookie {name:string;value:string;domain:string;path:string;hostOnly:boolean;secure:true;httpOnly:boolean;sameSite:'unspecified'|'no_restriction'|'lax'|'strict';expirationDate?:number}
export interface HostGenerationSession {kind:'aglit-host-generation-session-v1';requestId:string;capability:string;accountSha256:string;accountState:'signed-in'|'signed-out';cookies:HostGenerationCookie[]}
export interface HostGenerationSessionRequest {kind:'aglit-host-generation-session-request-v1';requestId:string;capability:string;sourceCommit:string;pid:number;birth:string}
export const parseHostGenerationSession=(value:unknown)=>{const packet=parse<HostGenerationSession>(value,'session');if(packet.accountState==='signed-out'?packet.cookies.length!==0:packet.cookies.length<1)throw hostGenerationDenied();return packet;};
export const parseHostGenerationSessionRequest=(value:unknown)=>parse<HostGenerationSessionRequest>(value,'sessionRequest');

export interface HostConsoleAccount {accountState:'signed-in'|'signed-out';accountSha256:string}
