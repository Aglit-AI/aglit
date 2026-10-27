import schema from './customer-development-guest-baseline.schema.json';
export type CustomerDevelopmentGuestBaseline = Readonly<{
  kind:'aglit-local-development-guest-baseline-v1';platform:'darwin';arch:'arm64';
  sourceCommit:string;version:string;bytes:number;sha256:string;
  publisherTeamId:'8DVJD3J343';bundleId:'ai.aglit.desktop';baselineFingerprint:string;
  developmentProfileId:string;archiveResource:'customer-development-guest-runtime.zip';
}>;
// Structural data only. Native Apple Development/profile admission is required
// separately before this value can acquire or install any application.
export function parseCustomerDevelopmentGuestBaseline(value:unknown):CustomerDevelopmentGuestBaseline {
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).sort().join(',')!==schema.required.slice().sort().join(','))throw Error('Closed local development guest baseline required');
  for(const [key,rule]of Object.entries(schema.properties)){
    const x=(value as Record<string,unknown>)[key],r=rule as {const?:unknown;type?:string;pattern?:string;minimum?:number;maximum?:number};
    if(Object.hasOwn(r,'const')&&x!==r.const||r.type==='string'&&(typeof x!=='string'||r.pattern&&!new RegExp(r.pattern).test(x))||
      r.type==='integer'&&(!Number.isSafeInteger(x)||(x as number)<r.minimum!||(x as number)>r.maximum!))throw Error('Closed local development guest baseline required');
  }
  return Object.freeze({...value}) as CustomerDevelopmentGuestBaseline;
}
