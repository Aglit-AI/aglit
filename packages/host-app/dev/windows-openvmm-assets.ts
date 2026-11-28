import {openCustomerWindowsOpenVmmAssets as original} from '../../desktop-app/electron/customer-windows-openvmm-assets';
export {parseCustomerWindowsOpenVmmAssets,windowsOpenVmmEngineSource} from '../../desktop-app/electron/customer-windows-openvmm-assets';
export type {CustomerWindowsOpenVmmAssets} from '../../desktop-app/electron/customer-windows-openvmm-assets';

declare const __AGLIT_WINDOWS_SOURCE_NATIVE_ROOT__:string;
/** Source-only compiler adapter. Original asset custody and VM checks apply. */
export function openCustomerWindowsOpenVmmAssets(resourceRoot?:string){
 return original(resourceRoot??__AGLIT_WINDOWS_SOURCE_NATIVE_ROOT__);
}
