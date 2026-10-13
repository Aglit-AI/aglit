import { execFile } from 'node:child_process';
import path from 'node:path';

export type CustomerHostPlatform =
  | { supported: true; os: 'mac'; vmEngine: 'tart' }
  | { supported: true; os: 'windows'; vmEngine: 'hyper-v' }
  | { supported: false; os: 'mac' | 'windows' | 'other'; reason: 'intel-mac' | 'windows-pro-required' | 'unsupported-os' | 'verification-unavailable' };

/** Native facts only. Browser/renderer OS claims cannot authorize VM creation. */
export async function inspectCustomerHostPlatform(): Promise<CustomerHostPlatform> {
  if (process.platform === 'darwin') return process.arch === 'arm64'
    ? { supported: true, os: 'mac', vmEngine: 'tart' }
    : { supported: false, os: 'mac', reason: 'intel-mac' };
  if (process.platform !== 'win32') return { supported: false, os: 'other', reason: 'unsupported-os' };
  // A fixed, read-only query uses the OS-owned executable; no elevation, feature
  // installation, arbitrary commands, credentials, or renderer inputs are involved.
  const systemRoot = process.env.SystemRoot;
  if (!systemRoot || !/^[A-Za-z]:\\[^\r\n]+$/.test(systemRoot))
    return { supported: false, os: 'windows', reason: 'verification-unavailable' };
  const executable = path.win32.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const script = '$ErrorActionPreference="Stop"; [Console]::Write((Get-CimInstance -ClassName Win32_OperatingSystem).OperatingSystemSKU)';
  const sku = await new Promise<number | null>(resolve => {
    execFile(executable, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script],
      { timeout: 8000, maxBuffer: 1024, windowsHide: true }, (error, stdout) => {
        const value = String(stdout).trim();
        resolve(!error && /^\d{1,4}$/.test(value) ? Number(value) : null);
      });
  });
  if (sku === null) return { supported: false, os: 'windows', reason: 'verification-unavailable' };
  // Microsoft PRODUCT_PROFESSIONAL, PRODUCT_PROFESSIONAL_N,
  // PRODUCT_PRO_WORKSTATION and PRODUCT_PRO_WORKSTATION_N.
  return [48, 49, 161, 162].includes(sku)
    ? { supported: true, os: 'windows', vmEngine: 'hyper-v' }
    : { supported: false, os: 'windows', reason: 'windows-pro-required' };
}
