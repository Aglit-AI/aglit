import {parseCustomerMacHostPlatform,type CustomerMacHostPlatform} from '../../host-setup-shared/src/contracts/customer-local-setup-contract';
import {isCustomerMacStoreRuntime,isAdmittedCustomerMacStoreRuntime,type AdmittedMacStoreRuntime} from './customer-mac-store-runtime';
import { readCustomerWindowsNativeFacts,customerWindowsProSupported,type CustomerWindowsNativeFacts } from './customer-windows-native';
import type {CustomerWindowsVmEngine} from '../../host-setup-shared/src/contracts/customer-local-setup-contract';

export type CustomerHostPlatform =
  | CustomerMacHostPlatform
  | { supported: true; os: 'windows'; vmEngine: CustomerWindowsVmEngine; preparation: 'ready' | 'enable-virtualization' | 'enable-windows-feature' | 'restart-windows' }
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
export function customerWindowsHostPlatform(facts:CustomerWindowsNativeFacts,engine:CustomerWindowsVmEngine='openvmm'):CustomerHostPlatform {
 if (!facts.client || facts.build < 22000) return {supported:false,os:'windows',reason:'windows-11-required'};
 if (engine==='hyper-v'&&!customerWindowsProSupported(facts)) return {supported:false,os:'windows',reason:'windows-11-pro-required'};
 if(engine==='openvmm'&&facts.whpState===1&&facts.hypervisorPresent&&!facts.whpUsable)return{supported:false,os:'windows',reason:'windows-hypervisor-unavailable'};
 const enabled=engine==='openvmm'?facts.whpState===1:facts.hypervState===1;
 return {supported:true,os:'windows',vmEngine:engine,preparation:!enabled?'enable-windows-feature':!facts.hypervisorPresent?(facts.firmwareVirtualization?'restart-windows':'enable-virtualization'):'ready'};
}

export function customerWindowsEngineReady(facts:CustomerWindowsNativeFacts,engine:CustomerWindowsVmEngine):boolean {
 const platform=customerWindowsHostPlatform(facts,engine);
 return platform.supported&&platform.os==='windows'&&platform.preparation==='ready';
}
