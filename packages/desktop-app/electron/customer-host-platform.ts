import { readCustomerWindowsNativeFacts } from './customer-windows-native';

export type CustomerHostPlatform =
  | { supported: true; os: 'mac'; vmEngine: 'tart' }
  | { supported: true; os: 'windows'; vmEngine: 'virtualbox-whp'; preparation: 'ready' | 'enable-virtualization' | 'enable-windows-feature' | 'restart-windows' }
  | { supported: false; os: 'mac' | 'windows' | 'other'; reason: 'intel-mac' | 'unsupported-os' | 'verification-unavailable' | 'windows-11-required' | 'unsupported-windows-architecture' | 'windows-hypervisor-unavailable' };

/** Native eligibility, not a claim that the VM engine or guest is installed/ready. */
export async function inspectCustomerHostPlatform(): Promise<CustomerHostPlatform> {
  if (process.platform === 'darwin') return process.arch === 'arm64'
    ? { supported: true, os: 'mac', vmEngine: 'tart' }
    : { supported: false, os: 'mac', reason: 'intel-mac' };
  if (process.platform !== 'win32') return { supported: false, os: 'other', reason: 'unsupported-os' };
  if (process.arch !== 'x64') return { supported: false, os: 'windows', reason: 'unsupported-windows-architecture' };
  try {
    const facts = await readCustomerWindowsNativeFacts();
    if (!facts.client || facts.build < 22000) return { supported: false, os: 'windows', reason: 'windows-11-required' };
    if (!facts.whpState) return { supported: false, os: 'windows', reason: 'windows-hypervisor-unavailable' };
    if (facts.whpState === 1 && facts.hypervisorPresent && !facts.whpUsable)
      return { supported: false, os: 'windows', reason: 'windows-hypervisor-unavailable' };
    return { supported: true, os: 'windows', vmEngine: 'virtualbox-whp', preparation:
      !facts.hypervisorPresent && !facts.firmwareVirtualization ? 'enable-virtualization' :
      facts.whpState !== 1 ? 'enable-windows-feature' : !facts.hypervisorPresent ? 'restart-windows' : 'ready' };
  } catch { return { supported: false, os: 'windows', reason: 'verification-unavailable' }; }
}
