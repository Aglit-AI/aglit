import fs from 'node:fs';
import path from 'node:path';
import {CustomerWindowsHyperVCustody} from './customer-windows-hyperv-custody';
import {CustomerWindowsOpenVmmCustody} from './customer-windows-openvmm-custody';
import type {CustomerWindowsCustody,CustomerWindowsGuestDependencies} from './customer-windows-guest-custody';

import type {CustomerWindowsVmEngine} from '../../host-setup-shared/src/contracts/customer-local-setup-contract';
export type {CustomerWindowsVmEngine} from '../../host-setup-shared/src/contracts/customer-local-setup-contract';
/** Selection only. Each implementation independently admits live native facts,
 * private custody, original identity and consent before performing any effect. */
function declaredEngine(profile:string):CustomerWindowsVmEngine {
 if(process.platform!=='win32'||!path.win32.isAbsolute(profile))throw Error('Native Windows profile required');
 const present=(name:string)=>{
  try{const s=fs.lstatSync(path.join(profile,name));if(!s.isDirectory()||s.isSymbolicLink())throw Error('Existing VM custody must be recovered in place');return true;}
  catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return false;throw error;}
 };
 const legacy=present('customer-windows-hyperv-v1'),openVmm=present('customer-windows-openvmm-v1');
 if(legacy&&openVmm)throw Error('Multiple original VM records preserved; select their original Host profiles');
 // Any legacy directory, including unreadable or interrupted custody, reserves
 // its original backend. It must never be mistaken for an empty new computer.
 return legacy?'hyper-v':'openvmm';
}
export function createCustomerWindowsCustody(deps:CustomerWindowsGuestDependencies):{custody:CustomerWindowsCustody;engine:CustomerWindowsVmEngine}{
 deps.assertRuntime();
 const engine=declaredEngine(deps.profile),guarded={...deps,assertRuntime(){deps.assertRuntime();if(declaredEngine(deps.profile)!==engine)throw Error('Original VM engine selection changed');}};
 if(engine==='openvmm')return{engine,custody:new CustomerWindowsOpenVmmCustody(guarded)};
 const custody=new CustomerWindowsHyperVCustody(guarded);
 // Existing VMs may still use their original authorized compatibility path.
 // This selector never provisions another Hyper-V VM or upgrades its privileges.
 custody.create=async()=>{throw Error('Existing Hyper-V computer preserved; finish or recover it with its original Host');};
 return{engine,custody};
}
