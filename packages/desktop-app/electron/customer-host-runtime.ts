import path from 'node:path';
import { app } from 'electron';
import { CUSTOMER_HOST_PROFILE_NAME, assertFreshCustomerProfileEnvironment, hasManagedCustomerEnvironment, isCustomerHostPackage, isPrivateCustomerProfile } from './customer-host-package';

export function isCustomerHostRuntime(): boolean {
  try {
    assertFreshCustomerProfileEnvironment();
  } catch {
    return false;
  }
  if (
    !isCustomerHostPackage({
      packaged: app.isPackaged,
      platform: process.platform,
      resourcesPath: process.resourcesPath,
    }) ||
    hasManagedCustomerEnvironment()
  )
    return false;
  const profile = path.join(app.getPath('appData'), CUSTOMER_HOST_PROFILE_NAME);
  return (
    isPrivateCustomerProfile(profile) &&
    app.getPath('userData') === profile &&
    process.env.AGLIT_USER_DATA_PATH === profile &&
    process.env.AGLIT_ELECTRON_USER_DATA_PATH === profile
  );
}
