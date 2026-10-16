import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import path from 'node:path';
import type { RuntimeApi } from '@aglit-ai/types';

const execFileAsync = promisify(execFile);
type Host = RuntimeApi.LocalHostShellMetadata['host'];

/** Private native input only; never return or log the machine UUID itself. */
export function customerPhysicalHostBinding(nativeRegistry: string, profile: string): string {
  const matches = [...nativeRegistry.matchAll(/"IOPlatformUUID"\s*=\s*"([^"]+)"/g)];
  const uuid = matches.length === 1 ? matches[0][1].toLowerCase() : '';
  if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(uuid) ||
      /^0{8}-0{4}-0{4}-0{4}-0{12}$/.test(uuid) || !path.isAbsolute(profile) || profile.includes('\0'))
    throw new Error('Native physical-host binding unavailable');
  return 'customer-mac:' + createHash('sha256')
    .update('aglit-customer-host-v1\0' + uuid + '\0' + path.resolve(profile)).digest('hex');
}

/** Binds a private customer profile to this physical machine, not merely its model. */
export async function readNativePhysicalHostBinding(profile: string): Promise<string> {
  await readNativePhysicalHost();
  try {
    const { stdout } = await execFileAsync('/usr/sbin/ioreg', ['-rd1', '-c', 'IOPlatformExpertDevice'], {
      timeout: 3000, maxBuffer: 32768, encoding: 'utf8',
    });
    return customerPhysicalHostBinding(stdout, profile);
  } catch {
    // execFile errors may carry stdout/stderr. Do not expose native identifiers.
    throw new Error('Native physical-host binding unavailable');
  }
}

/** Native runtime evidence only. Never accepts hardware supplied by an HTTP caller. */
export async function readNativePhysicalHost(): Promise<Host> {
  if (process.platform !== 'darwin') {
    throw new Error('Native physical-host metadata is not implemented on this platform');
  }
  const { stdout } = await execFileAsync('/usr/sbin/sysctl', ['-n', 'hw.model'], {
    timeout: 3000,
    maxBuffer: 1024,
    encoding: 'utf8',
  });
  const model = stdout.trim();
  // macOS guests report VirtualMac. Unknown model families fail closed.
  if (
    !/^(?:Mac|MacBookPro|MacBookAir|MacBook|Macmini|MacPro|MacStudio|iMacPro|iMac)\d+,\d+$/.test(model)
  ) {
    throw new Error('Native runtime is not a recognized physical Mac');
  }
  return {
    platform: 'darwin',
    hardwareModel: model,
    hardwareDisplayName: model,
    provenance: 'native-physical-host',
  };
}
