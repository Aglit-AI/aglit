import {parseCustomerMacHostPlatform,type CustomerMacHostPlatform} from '../../host-setup-shared/src/contracts/customer-local-setup-contract';
import {isCustomerMacStoreRuntime,isAdmittedCustomerMacStoreRuntime,type AdmittedMacStoreRuntime} from './customer-mac-store-runtime';
import { readCustomerWindowsNativeFacts,customerWindowsProSupported,type CustomerWindowsNativeFacts } from './customer-windows-native';

export type CustomerHostPlatform =
  | CustomerMacHostPlatform
  | { supported: true; os: 'windows'; vmEngine: 'hyper-v'; preparation: 'ready' | 'enable-virtualization' | 'enable-windows-feature' | 'restart-windows' }
  | { supported: false; os: 'mac' | 'windows' | 'other'; reason: 'intel-mac' | 'unsupported-os' | 'verification-unavailable' | 'windows-11-required' | 'windows-11-pro-required' | 'unsupported-windows-architecture' | 'windows-hypervisor-unavailable' };

/** Native eligibility, not a claim that the VM engine or guest is installed/ready. */
export async function inspectCustomerHostPlatform(macStoreRuntime?:Readonly<AdmittedMacStoreRuntime>): Promise<CustomerHostPlatform> {
  if(isCustomerMacStoreRuntime()&&!isAdmittedCustomerMacStoreRuntime(macStoreRuntime))return{supported:false,os:'mac',reason:'verification-unavailable'};
  if (process.platform === 'darwin') return process.arch === 'arm64'
    ? parseCustomerMacHostPlatform({ supported: true, os: 'mac', vmEngine: isAdmittedCustomerMacStoreRuntime(macStoreRuntime)?'apple-virtualization':'tart' })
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
