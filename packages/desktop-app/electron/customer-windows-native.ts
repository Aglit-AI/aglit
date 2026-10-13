import { execFile, spawn } from 'node:child_process';
import path from 'node:path';

export const customerWindowsNativeProbe = String.raw`
$ErrorActionPreference='Stop'
$os=Get-CimInstance Win32_OperatingSystem
$computer=Get-CimInstance Win32_ComputerSystem
$processors=@(Get-CimInstance Win32_Processor)
$feature=Get-CimInstance Win32_OptionalFeature -Filter "Name='HypervisorPlatform'"
$identity=[Security.Principal.WindowsIdentity]::GetCurrent()
$machine=(Get-CimInstance Win32_ComputerSystemProduct).UUID
if (!$machine -or $machine -eq '00000000-0000-0000-0000-000000000000') { throw 'Machine identity unavailable' }
$sha=[Security.Cryptography.SHA256]::Create()
try { $hostHash=([BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($machine.ToLowerInvariant())))).Replace('-','').ToLowerInvariant() } finally { $sha.Dispose() }
[pscustomobject]@{build=[int]$os.BuildNumber;client=($os.ProductType -eq 1);sid=$identity.User.Value;hostBinding=('customer-windows:'+ $hostHash);whpState=if($feature){[int]$feature.InstallState}else{0};hypervisorPresent=[bool]$computer.HypervisorPresent;firmwareVirtualization=(@($processors | Where-Object {$_.VirtualizationFirmwareEnabled -eq $true}).Count -eq $processors.Count -and $processors.Count -gt 0);programFiles=[Environment]::GetFolderPath('ProgramFiles')} | ConvertTo-Json -Compress
`;
export interface CustomerWindowsNativeFacts {
  build: number; client: boolean; sid: string; hostBinding: string;
  whpState: number; hypervisorPresent: boolean; firmwareVirtualization: boolean; programFiles: string;
}
export function customerWindowsPowerShell(): string {
  const systemRoot = process.env.SystemRoot;
  if (process.platform !== 'win32' || !systemRoot || !/^[A-Za-z]:\\[^\r\n]+$/.test(systemRoot))
    throw new Error('Native Windows runtime required');
  return path.win32.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
}
/** Fixed OS query, no renderer inputs, elevation, feature changes, or account claims. */
export async function readCustomerWindowsNativeFacts(): Promise<CustomerWindowsNativeFacts> {
  const raw = await new Promise<string>((resolve, reject) => {
    execFile(customerWindowsPowerShell(), ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', customerWindowsNativeProbe],
      { timeout: 10000, maxBuffer: 4096, windowsHide: true }, (error, stdout) => error
        ? reject(new Error('Windows capability verification unavailable')) : resolve(String(stdout)));
  });
  const v = JSON.parse(raw) as CustomerWindowsNativeFacts;
  if (!v || Object.keys(v).sort().join(',') !== 'build,client,firmwareVirtualization,hostBinding,hypervisorPresent,programFiles,sid,whpState' ||
      !Number.isSafeInteger(v.build) || !Number.isSafeInteger(v.whpState) || ![0,1,2,3,4].includes(v.whpState) ||
      typeof v.client !== 'boolean' || typeof v.hypervisorPresent !== 'boolean' || typeof v.firmwareVirtualization !== 'boolean' ||
      !/^S-1-5-21-(\d+-){3}\d+$/.test(v.sid) || !/^customer-windows:[a-f0-9]{64}$/.test(v.hostBinding) ||
      !path.win32.isAbsolute(v.programFiles) || /[\r\n]/.test(v.programFiles)) throw new Error('Invalid native Windows capability result');
  return Object.freeze(v);
}

/** Native action after a visible setup consent; Windows owns its feature/UAC UI. */
export async function openCustomerWindowsFeatures(assertConsent: () => Promise<void>): Promise<void> {
  customerWindowsPowerShell();
  await assertConsent();
  await new Promise<void>((resolve, reject) => {
    const child = spawn(path.win32.join(process.env.SystemRoot!, 'System32','optionalfeatures.exe'), [],
      { windowsHide: false, detached: true, stdio: 'ignore' });
    child.once('error', () => reject(new Error('Windows Features could not be opened')));
    child.once('spawn', () => { child.unref(); resolve(); });
  });
}
