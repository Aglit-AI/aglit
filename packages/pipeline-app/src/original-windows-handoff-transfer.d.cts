/** Explicit enrolled installer operation only, never a runtime/API poll. */
export function installOriginalWindowsHandoffToGuest(input:{certificatePath:string;artifactDirectory:string}):Promise<{version:1;certificateSha256:string;complete:true}>;
