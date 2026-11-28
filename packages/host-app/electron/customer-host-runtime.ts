import { app } from 'electron';
import { customerHostConfiguredProfile, customerHostNamespace, assertFreshCustomerProfileEnvironment, hasManagedCustomerEnvironment, isCustomerHostPackage, isPrivateCustomerProfile, customerMacStoreMode } from '../../desktop-app/electron/customer-host-package';

let macStorePackage: Readonly<{ executable: string; resourcesPath: string; profile: string }> | undefined;

export function isCustomerHostRuntime(): boolean {
  try {
    assertFreshCustomerProfileEnvironment();
    if (process.platform === 'darwin') customerHostNamespace();
  } catch {
    return false;
  }
  const retained = customerMacStoreMode() ? macStorePackage : undefined;
  if (
    (retained ? retained.executable !== process.execPath || retained.resourcesPath !== process.resourcesPath : !isCustomerHostPackage({
      packaged: app.isPackaged,
      platform: process.platform,
      resourcesPath: process.resourcesPath,
    })) ||
    hasManagedCustomerEnvironment()
  )
    return false;
  const profile = customerHostConfiguredProfile();
  if (!profile) return false;
  const valid = (
    isPrivateCustomerProfile(profile) &&
    (!retained || retained.profile === profile) &&
    app.getPath('userData') === profile &&
    process.env.AGLIT_USER_DATA_PATH === profile &&
    process.env.AGLIT_ELECTRON_USER_DATA_PATH === profile
  );
  // TestFlight can replace the bundle while its original process still owns a
  // VM. Retain only that process's admitted package selection; recheck its
  // private profile/environment above and leave native VM authority unchanged.
  if (valid && customerMacStoreMode()) macStorePackage ??= Object.freeze({ executable: process.execPath, resourcesPath: process.resourcesPath, profile });
  return valid;
}
