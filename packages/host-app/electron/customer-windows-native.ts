import os from 'node:os';
import { execFile } from 'node:child_process';
import { shell } from 'electron';
import path from 'node:path';
import {createCustomerWindowsReadVerifier} from './customer-windows-read-verifier';

export const customerWindowsNativeProbe = String.raw`
$ErrorActionPreference='Stop'
$os=Get-CimInstance Win32_OperatingSystem
$computer=Get-CimInstance Win32_ComputerSystem
$hyperv=Get-CimInstance Win32_OptionalFeature -Filter "Name='Microsoft-Hyper-V-Hypervisor'"
$processors=@(Get-CimInstance Win32_Processor)
$feature=Get-CimInstance Win32_OptionalFeature -Filter "Name='HypervisorPlatform'"
$whpUsable=$false
if ($feature.InstallState -eq 1 -and $computer.HypervisorPresent) {
 Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class AglitWHPProbe {
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
 [DllImport("WinHvPlatform.dll", ExactSpelling=true)]
 public static extern int WHvGetCapability(uint code, out int value, uint size, out uint written);
 public static bool Available() { int value; uint written; return WHvGetCapability(0,out value,4,out written)==0 && written==4 && value!=0; }
}
'@
 $whpUsable=[AglitWHPProbe]::Available()
}
$identity=[Security.Principal.WindowsIdentity]::GetCurrent()
if(!$identity.IsAuthenticated -or !$identity.User -or $identity.IsSystem){throw 'Authenticated Windows user required'}
$machine=(Get-CimInstance Win32_ComputerSystemProduct).UUID
if (!$machine -or $machine -eq '00000000-0000-0000-0000-000000000000') { throw 'Machine identity unavailable' }
$sha=[Security.Cryptography.SHA256]::Create()
try { $hostHash=([BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($machine.ToLowerInvariant())))).Replace('-','').ToLowerInvariant() } finally { $sha.Dispose() }
[pscustomobject]@{osSku=[int]$os.OperatingSystemSKU;hypervState=if($hyperv){[int]$hyperv.InstallState}else{0};build=[int]$os.BuildNumber;client=($os.ProductType -eq 1);sid=$identity.User.Value;hostBinding=('customer-windows:'+ $hostHash);whpState=if($feature){[int]$feature.InstallState}else{0};hypervisorPresent=[bool]$computer.HypervisorPresent;whpUsable=[bool]$whpUsable;firmwareVirtualization=(@($processors | Where-Object {$_.VirtualizationFirmwareEnabled -eq $true}).Count -eq $processors.Count -and $processors.Count -gt 0);programFiles=[Environment]::GetFolderPath('ProgramFiles')} | ConvertTo-Json -Compress
`;
export interface CustomerWindowsNativeFacts {
  osSku:number; hypervState:number; build: number; client: boolean; sid: string; hostBinding: string;
  whpState: number; hypervisorPresent: boolean; whpUsable: boolean; firmwareVirtualization: boolean; programFiles: string;
}
export function customerWindowsPowerShell(): string {
  const systemRoot = process.env.SystemRoot;
  if (process.platform !== 'win32' || !systemRoot || !/^[A-Za-z]:\\[^\r\n]+$/.test(systemRoot))
    throw new Error('Native Windows runtime required');
  return path.win32.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
}
/** PowerShell 7's inherited module paths are incompatible with the fixed native
 * Windows PowerShell runtime. Let that runtime select its own default modules. */
export function customerWindowsPowerShellEnvironment(): NodeJS.ProcessEnv {
  const env = { ...process.env, COMPUTERNAME: os.hostname(), windir: process.env.SystemRoot!, SystemDrive: path.win32.parse(process.env.SystemRoot!).root.slice(0,-1), ComSpec: path.win32.join(process.env.SystemRoot!, 'System32', 'cmd.exe'), PATHEXT: process.env.PATHEXT || '.COM;.EXE;.BAT;.CMD' };
  for (const key of Object.keys(env)) if (key.toLowerCase() === 'psmodulepath') delete env[key];
  return env;
}
/** Fixed OS query, no renderer inputs, elevation, feature changes, or account claims. */
let pendingNativeFacts:Promise<CustomerWindowsNativeFacts>|undefined;
export function readCustomerWindowsNativeFacts():Promise<CustomerWindowsNativeFacts> {
  // Concurrent UI reads share the same live observation; never cache a result.
  return pendingNativeFacts??=(queryCustomerWindowsNativeFacts().finally(()=>{pendingNativeFacts=undefined;}));
}
async function queryCustomerWindowsNativeFacts(): Promise<CustomerWindowsNativeFacts> {
  const raw = await new Promise<string>((resolve, reject) => {
    execFile(customerWindowsPowerShell(), ['-NoLogo', '-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', customerWindowsNativeProbe],
      { timeout: 10000, maxBuffer: 4096, windowsHide: true, env: customerWindowsPowerShellEnvironment() }, (error, stdout) => error
        ? reject(new Error('Windows capability verification unavailable')) : resolve(String(stdout)));
  });
  const v = JSON.parse(raw) as CustomerWindowsNativeFacts;
  if (!v || Object.keys(v).sort().join(',') !== 'build,client,firmwareVirtualization,hostBinding,hypervState,hypervisorPresent,osSku,programFiles,sid,whpState,whpUsable' ||
      !Number.isSafeInteger(v.osSku) || !Number.isSafeInteger(v.hypervState) || ![0,1,2,3,4].includes(v.hypervState) || !Number.isSafeInteger(v.build) || !Number.isSafeInteger(v.whpState) || ![0,1,2,3,4].includes(v.whpState) ||
      typeof v.whpUsable !== 'boolean' || typeof v.client !== 'boolean' || typeof v.hypervisorPresent !== 'boolean' || typeof v.firmwareVirtualization !== 'boolean' ||
      (typeof v.sid!=='string'||!/^S-1-(?:\d+-){1,14}\d+$/.test(v.sid)) || !/^customer-windows:[a-f0-9]{64}$/.test(v.hostBinding) ||
      !path.win32.isAbsolute(v.programFiles) || /[\r\n]/.test(v.programFiles)) throw new Error('Invalid native Windows capability result');
  return Object.freeze(v);
}

/** Fixed Settings handoff after visible consent. Windows owns feature changes;
 * the standard-user Host never starts an elevated optionalfeatures process. */
export async function openCustomerWindowsFeatures(assertConsent: () => Promise<void>): Promise<void> {
  customerWindowsPowerShell();
  await assertConsent();
  await shell.openExternal('ms-settings:optionalfeatures');
}

/** Select from actual host capability; never change Windows boot/security settings. */
export function customerWindowsExecutionEngine(facts: CustomerWindowsNativeFacts): 'hwvirt' | 'native-api' {
  if (facts.hypervisorPresent) {
    if (facts.whpState !== 1 || !facts.whpUsable) throw Error('Windows Hypervisor Platform unavailable');
    return 'native-api';
  }
  if (!facts.firmwareVirtualization) throw Error('Enable hardware virtualization in firmware before setup');
  return 'hwvirt';
}

/** Native edition facts only; browser user agents cannot prove Windows edition. */
export function customerWindowsProSupported(facts:Pick<CustomerWindowsNativeFacts,'client'|'build'|'osSku'>):boolean {
 return facts.client&&facts.build>=22000&&[48,49,161,162,164,165].includes(facts.osSku);
}

/** Live identity only. Account custody does not need to compile a WHP capability
 * probe on every read; VM effects separately admit the full native platform. */
let pendingNativeOwner:Promise<Pick<CustomerWindowsNativeFacts,'sid'|'hostBinding'>>|undefined;
let nativeOwnerVerifier:ReturnType<typeof createCustomerWindowsReadVerifier>|undefined;
export async function closeCustomerWindowsNativeOwnerVerifier():Promise<void>{
 const current=nativeOwnerVerifier;if(!current)return;await current.close();if(nativeOwnerVerifier===current)nativeOwnerVerifier=undefined;
}
export function readCustomerWindowsNativeOwner():Promise<Pick<CustomerWindowsNativeFacts,'sid'|'hostBinding'>>{
 return pendingNativeOwner??=(queryNativeOwner().finally(()=>{pendingNativeOwner=undefined;}));
}
async function queryNativeOwner():Promise<Pick<CustomerWindowsNativeFacts,'sid'|'hostBinding'>>{
 const script=String.raw`$ErrorActionPreference='Stop'
$identity=[Security.Principal.WindowsIdentity]::GetCurrent()
try{
if(!$identity.IsAuthenticated -or !$identity.User -or $identity.IsSystem){throw 'Authenticated Windows user required'}
$product=Get-CimInstance Win32_ComputerSystemProduct
try{$machine=$product.UUID}finally{$product.Dispose()}
if(!$machine -or $machine -eq '00000000-0000-0000-0000-000000000000'){throw 'Machine identity unavailable'}
$sha=[Security.Cryptography.SHA256]::Create()
try{$binding='customer-windows:'+([BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($machine.ToLowerInvariant())))).Replace('-','').ToLowerInvariant()}finally{$sha.Dispose()}
@{sid=$identity.User.Value;hostBinding=$binding}|ConvertTo-Json -Compress
}finally{$identity.Dispose()}`;
 const verifier=nativeOwnerVerifier??=(createCustomerWindowsReadVerifier({executable:customerWindowsPowerShell(),
  env:customerWindowsPowerShellEnvironment(),program:script,role:'native-owner'}));
 let raw:string;try{raw=await verifier.read();}catch{await closeCustomerWindowsNativeOwnerVerifier();throw Error('Native Windows owner unavailable');}
 const v=JSON.parse(raw);
 if(!v||Object.keys(v).sort().join(',')!=='hostBinding,sid'||typeof v.sid!=='string'||!/^S-1-(?:\d+-){1,14}\d+$/.test(v.sid)||typeof v.hostBinding!=='string'||!/^customer-windows:[a-f0-9]{64}$/.test(v.hostBinding))throw Error('Invalid native Windows owner');return Object.freeze(v);
}
