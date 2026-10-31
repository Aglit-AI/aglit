import { clearRemoteSessionId, clearRemoteSessionToken } from '../config/api-auth-storage';

/** Repair selected-device credentials without signing out the public account. */
export const resetRemoteDeviceAuth = (): void => {
  clearRemoteSessionToken();
  clearRemoteSessionId();
};
