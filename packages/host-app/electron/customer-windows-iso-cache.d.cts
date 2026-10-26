export type WindowsIsoPin=Readonly<{sha256:string;bytes:number}>;
export function verifyWindowsIso(file:string,expected:WindowsIsoPin,signal:AbortSignal):Promise<Readonly<{path:string;sha256:string;bytes:number}>>;
export function readRememberedWindowsIso(directory:string,expected:WindowsIsoPin,signal:AbortSignal):Promise<string|null>;
export function rememberWindowsIso(directory:string,file:string,expected:WindowsIsoPin,signal:AbortSignal,assertLive:()=>Promise<void>):Promise<string>;
