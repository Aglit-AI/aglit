import { app } from 'electron';
import { customerHostConfiguredProfile, customerHostNamespace, assertFreshCustomerProfileEnvironment, hasManagedCustomerEnvironment, isCustomerHostPackage, isPrivateCustomerProfile } from './customer-host-package';

export function isCustomerHostRuntime(): boolean {
  try {
    assertFreshCustomerProfileEnvironment();
    if (process.platform === 'darwin') customerHostNamespace();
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
  const profile = customerHostConfiguredProfile();
  if (!profile) return false;
  return (
    isPrivateCustomerProfile(profile) &&
    app.getPath('userData') === profile &&
    process.env.AGLIT_USER_DATA_PATH === profile &&
    process.env.AGLIT_ELECTRON_USER_DATA_PATH === profile
  );
}
