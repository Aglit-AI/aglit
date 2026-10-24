import { readCustomerWindowsNativeFacts,customerWindowsProSupported,type CustomerWindowsNativeFacts } from './customer-windows-native';

export type CustomerHostPlatform =
  | { supported: true; os: 'mac'; vmEngine: 'tart' }
  | { supported: true; os: 'windows'; vmEngine: 'hyper-v'; preparation: 'ready' | 'enable-virtualization' | 'enable-windows-feature' | 'restart-windows' }
  | { supported: false; os: 'mac' | 'windows' | 'other'; reason: 'intel-mac' | 'unsupported-os' | 'verification-unavailable' | 'windows-11-required' | 'windows-11-pro-required' | 'unsupported-windows-architecture' | 'windows-hypervisor-unavailable' };

/** Native eligibility, not a claim that the VM engine or guest is installed/ready. */
export async function inspectCustomerHostPlatform(): Promise<CustomerHostPlatform> {
  if (process.platform === 'darwin') return process.arch === 'arm64'
    ? { supported: true, os: 'mac', vmEngine: 'tart' }
    : { supported: false, os: 'mac', reason: 'intel-mac' };
  if (process.platform !== 'win32') return { supported: false, os: 'other', reason: 'unsupported-os' };
  if (process.arch !== 'x64') return { supported: false, os: 'windows', reason: 'unsupported-windows-architecture' };
  try {
    return customerWindowsHostPlatform(await readCustomerWindowsNativeFacts());
  } catch { return { supported: false, os: 'windows', reason: 'verification-unavailable' }; }
}

/** Presentation from one native observation; mutations recheck native custody. */
export function customerWindowsHostPlatform(facts:CustomerWindowsNativeFacts):CustomerHostPlatform {
 if (!facts.client || facts.build < 22000) return {supported:false,os:'windows',reason:'windows-11-required'};
 if (!customerWindowsProSupported(facts)) return {supported:false,os:'windows',reason:'windows-11-pro-required'};
 return {supported:true,os:'windows',vmEngine:'hyper-v',preparation:facts.hypervState!==1?'enable-windows-feature':!facts.hypervisorPresent?(facts.firmwareVirtualization?'restart-windows':'enable-virtualization'):'ready'};
}
