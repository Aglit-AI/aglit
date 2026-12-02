window.addEventListener('DOMContentLoaded',()=>{
  document.documentElement.classList.add('aglit-native-host-window',`aglit-native-host-${process.platform}`);
},{once:true});
import { isVendorConsoleUrl } from '../controller-support/customer-mac-vendor-console-contract';

if (isVendorConsoleUrl(window.location.href)) {
  require('../controller-support/customer-vm-console-preload');
} else {
  require('../controller-support/customer-controller-preload');
}
