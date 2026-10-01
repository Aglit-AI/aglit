import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { RuntimeApi } from '@aglit-ai/types';

const execFileAsync = promisify(execFile);
type Host = RuntimeApi.LocalHostShellMetadata['host'];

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
    !/^(?:MacBookPro|MacBookAir|MacBook|Macmini|MacPro|MacStudio|iMacPro|iMac)\d+,\d+$/.test(model)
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
