import path from 'node:path';
import fs from 'node:fs';
import {CustomerWindowsOpenVmmCustody} from '../../desktop-app/controller-support/customer-windows-openvmm-custody';
import type {CustomerWindowsGuestDependencies} from '../../desktop-app/controller-support/customer-windows-guest-custody';

/** Source compiler adapter only; shipping code selects its backend explicitly. */
export class CustomerWindowsSourceCustody extends CustomerWindowsOpenVmmCustody {
 constructor(deps:CustomerWindowsGuestDependencies){super(deps,{
  assetsRoot:path.join(__dirname,'openvmm-installed-assets'),
  assertDevelopment(){if(process.env.NODE_ENV!=='development')throw Error('Windows source development required');},
 });}
}

export function createCustomerWindowsCustody(deps:CustomerWindowsGuestDependencies){
 deps.assertRuntime();
 if(fs.existsSync(path.join(deps.profile,'customer-windows-hyperv-v1')))throw Error('Retired Hyper-V profile preserved; use a separate OpenVMM development profile');
 return{engine:'openvmm' as const,custody:new CustomerWindowsSourceCustody(deps)};
}
