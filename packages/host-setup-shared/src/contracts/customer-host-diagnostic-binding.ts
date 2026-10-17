import schema from './customer-host-diagnostic-binding.schema.json';
/** Correlation guard only; caller IDs never grant native access. */
export type CustomerHostDiagnosticBinding={deviceId:string;deviceFingerprint:string;hostSource:string;executionId:string;reconnect:boolean};
export function parseCustomerHostDiagnosticBinding(value:unknown):CustomerHostDiagnosticBinding{
 if(!value||typeof value!=='object'||Array.isArray(value))throw Error('Closed diagnostic binding required');const v=value as Record<string,unknown>;
 if(Object.keys(v).sort().join(',')!==[...schema.required].sort().join(',')||Object.entries(schema.properties).some(([k,s])=>'pattern'in s?typeof v[k]!=='string'||!new RegExp(s.pattern).test(v[k] as string):typeof v[k]!=='boolean'))throw Error('Closed diagnostic binding required');return v as CustomerHostDiagnosticBinding;
}
