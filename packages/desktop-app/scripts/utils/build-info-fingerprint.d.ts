/** Producer and native consumer share the exact ordered file manifest. */
export function computeBuildIdentity(info:{supervisorFingerprint?:string;publisherFingerprint?:string;files:readonly {path:string;sha256:string;bytes:number}[];uiBuild?:unknown}):{fingerprint:string;buildId:string};
