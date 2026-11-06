type ManagedExtensionPackage = {packagedSourceCommit:string;extensionTreeOid:string;version:string;packagingReceiptSha256:string;managedSourceSha256:string;extensionId:string};
export function inspectManagedExtensionNative(options: {
  mode: 'package'; resourcesPath: string; userDataPath: string;
}): ManagedExtensionPackage;
export function inspectManagedExtensionNative(options: {
  mode: 'observation'; resourcesPath:string;userDataPath:string;
  runtime:{deviceId:string;generationId:string;sourceCommit:string;pid:number};expectedTree:string;
}): {kind:'aglit-managed-extension-native-observation-v1';checkedAt:number;deviceId:string;generationId:string;sourceCommit:string;runtimePid:number;runtimeBirthDigest:string;package:ManagedExtensionPackage;live:{checkedAt:number;socketId:string;nonce:string;extensionId:string;extensionVersion:string;fileAccess:boolean;userScriptsAvailable:boolean};profileAuthority:'unproven';receiptSha256:string};

/** Prepare the packaged extension while preserving any existing managed identity. */
export function prepare(resources: string, userData: string, managed: boolean): { extensionId: string; version: string; path: string };
