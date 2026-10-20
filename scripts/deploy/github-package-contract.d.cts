export type ReleaseAsset = Readonly<{name:string;size:number;sha256:string;sha512:string}>;
export type ReleaseReceipt = Readonly<{
  kind:'aglit-github-release-v1';
  version:string;sourceCommit:string;assets:readonly ReleaseAsset[];
  publisher?:Readonly<{subject:string;certificateThumbprint:string}>;
  windowsSigningPolicy?:'unsigned-user-accepted';
} & (
  {package:'host-app';platform:'mac';hostUpdateProtocol:'warm-generation-v1'|'warm-generation-v2'} |
  {package:'host-app';platform:'win';hostUpdateProtocol:'warm-generation-v1'} |
  {package:'desktop-app';platform:'mac'|'win';hostUpdateProtocol?:never}
)>;
export function assetNames(version:string,platform:string,packageName?:string):string[];
export function releaseAssetNames(version:string,platform:string,packageName?:string):string[];
export function parseReceipt(value:unknown):ReleaseReceipt;
export function updater(receipt:ReleaseReceipt,assetPath?:(name:string)=>string):string;
export function validCustomerInstaller(value:unknown,windows:boolean):value is Record<string,unknown>;
export function customerInstaller(receipt:ReleaseReceipt):Readonly<{
  kind:'aglit-customer-installer';version:string;platform:string;arch:string;sourceCommit:string;
  fileName:string;sha256:string;size:number;signed:boolean;notarized:boolean;
  publisher?:Readonly<{subject:string;certificateThumbprint:string}>;
}>;

export function publicReleaseUrl(packageName: 'host-app' | 'desktop-app', value?: string): string;
/** Shared pure schema predicate; no I/O or authority. */
export function fields(value:unknown,rule:Record<string,unknown>):boolean;
