import fs from 'node:fs';
import path from 'node:path';
import {CustomerWindowsOpenVmmCustody} from './customer-windows-openvmm-custody';
import type {CustomerWindowsCustody,CustomerWindowsGuestDependencies} from '../../host-app/electron/customer-windows-guest-custody';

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
 // A retired profile is never adopted or mistaken for a new computer.
 if(present('customer-windows-hyperv-v1'))throw Error('This retired Hyper-V profile cannot run. Its original VM files are preserved; use a separate OpenVMM profile.');
 return 'openvmm';
}
export function createCustomerWindowsCustody(deps:CustomerWindowsGuestDependencies):{custody:CustomerWindowsCustody & CustomerWindowsOpenVmmCustody;engine:CustomerWindowsVmEngine}{
 deps.assertRuntime();
 const engine=declaredEngine(deps.profile),guarded={...deps,assertRuntime(){deps.assertRuntime();if(declaredEngine(deps.profile)!==engine)throw Error('Original VM engine selection changed');}};
 return{engine,custody:new CustomerWindowsOpenVmmCustody(guarded)};
}
