import path from 'node:path';
import {CustomerWindowsOpenVmmCustody} from '../electron/customer-windows-openvmm-custody';
import type {CustomerWindowsGuestDependencies} from '../electron/customer-windows-guest-custody';

/** Source compiler adapter only; shipping code selects its backend explicitly. */
export class CustomerWindowsHyperVCustody extends CustomerWindowsOpenVmmCustody {
 constructor(deps:CustomerWindowsGuestDependencies){super(deps,{
  assetsRoot:path.join(__dirname,'openvmm-installed-assets'),
  assertDevelopment(){if(process.env.NODE_ENV!=='development')throw Error('Windows source development required');},
 });}
}

export function createCustomerWindowsCustody(deps:CustomerWindowsGuestDependencies){
 return{engine:'openvmm' as const,custody:new CustomerWindowsHyperVCustody(deps)};
}
