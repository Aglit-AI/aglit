export type PackagePublicationBinding={packageName:'host-app'|'desktop-app';channel:'canary'|'stable';platform:'mac'|'win';source:string;version:string;receiptSha256:string;operationId:string};
export type PackagePublicationRequest={action:'package-publication-claim'|'package-publication-heartbeat'|'package-publication-authorize'|'package-publication-settle';binding:PackagePublicationBinding;ownerNonce:string;settlement?:{outcome:'verified'|'no-write'|'uncertain';nativeOwnerClosed:boolean;publicSnapshotSha256:string|null}};
export type PackagePublicationResponse={version:1;state:'active'|'held'|'closed';binding:PackagePublicationBinding;expiresAt:number;authorized:boolean};
export function parsePackagePublicationRequest(value:unknown):Readonly<PackagePublicationRequest>;
