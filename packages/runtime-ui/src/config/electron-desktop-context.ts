import { isCustomerHostGuestView } from '../api/customer-host-transport';

export const isElectronDesktopContext = (): boolean => {
  if(typeof window==='undefined')return false;
  const api=(window as any).electronAPI;
  // The thin host exposes no generic desktop IPC. Its setup bridge must not
  // make optional cloud Console navigation bootstrap the physical computer.
  if(api?.customerSetup&&typeof api.invoke!=='function')return isCustomerHostGuestView();
  return Boolean(api);
};
