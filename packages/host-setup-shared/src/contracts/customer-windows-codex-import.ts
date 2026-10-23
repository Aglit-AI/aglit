/** The import digest records the original copy. Vendor token refresh is mutable
 * credential state; it cannot grant native access or replace owner/session proof. */
export function readCustomerWindowsCodexImport(value:unknown,expected:{installationId:string;vmId:string;guestSid:string;accountId:string}):{initialSha256:string}{
 const v=value as Record<string,unknown>|null;
 if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).sort().join(',')!=='accountId,guestSid,installationId,kind,provider,sha256,vmId'||
   v.kind!=='customer-windows-provider-copy-v1'||v.provider!=='codex'||
   ['installationId','vmId','guestSid','accountId'].some(key=>v[key]!==expected[key as keyof typeof expected])||
   typeof v.sha256!=='string'||!/^[a-f0-9]{64}$/.test(v.sha256))throw Error('Original native Codex import audit required');
 return{initialSha256:v.sha256};
}

export function validateCustomerWindowsCodexCredential(bytes:Buffer):void{
 if(bytes.length<1||bytes.length>65536)throw Error('Bounded native Codex credential required');
 const value=JSON.parse(bytes.toString('utf8'));
 if(!value||typeof value!=='object'||Array.isArray(value)||(value.auth_mode!=null&&value.auth_mode!=='chatgpt')||value.OPENAI_API_KEY||
   ['access_token','refresh_token','id_token'].some(key=>typeof value.tokens?.[key]!=='string'||!value.tokens[key]||value.tokens[key].length>32768))
   throw Error('Native Codex OAuth credential required');
}
