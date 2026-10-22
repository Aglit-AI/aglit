/** Fixed public presentation origin. Native authority remains main-side. */
declare const __AGLIT_SOURCE_HOST_UI__: boolean;
export const CUSTOMER_HOST_CONSOLE_ORIGIN = typeof __AGLIT_SOURCE_HOST_UI__ !== 'undefined' && __AGLIT_SOURCE_HOST_UI__
  ? 'https://console.aglit.app' as const : 'https://console.aglit.ai' as const;
/** Main-only source-development transport; renderer requests receive no credential. */
export const CUSTOMER_HOST_SOURCE_UI_PREFIX = '/__aglit_development_ui';
export const CUSTOMER_HOST_SETUP_PATH = '/setup/local-employee' as const;
export const CUSTOMER_HOST_CONSOLE_SETUP = CUSTOMER_HOST_CONSOLE_ORIGIN + CUSTOMER_HOST_SETUP_PATH;
export function isCustomerHostSetupEntry(value: string, localEntry: string): boolean {
  return value === localEntry || value === CUSTOMER_HOST_CONSOLE_SETUP;
}

/** Settings reuse the original native owner and VM custody; this URL is not authority. */
export function isCustomerHostVmSettingsEntry(value: string): boolean {
  return value === CUSTOMER_HOST_CONSOLE_ORIGIN + '/';
}
export function isCustomerHostSetupRequestEntry(value: string, localEntry: string, action: unknown): boolean {
  return isCustomerHostSetupEntry(value, localEntry) || (isCustomerHostVmSettingsEntry(value) &&
    ['state', 'read-vm-control', 'start-vm', 'restart-vm', 'read-resources', 'save-resources', 'stop-for-resources', 'detect-accounts', 'connect-provider', 'save', 'open-vm-setup', 'activate-vm', 'stop-vm', 'open-devices', 'check-native-setup'].includes(action as string));
}
