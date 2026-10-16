/** Fixed public presentation origin. Native authority remains main-side. */
export const CUSTOMER_HOST_CONSOLE_ORIGIN = 'https://console.aglit.ai' as const;
export const CUSTOMER_HOST_SETUP_PATH = '/setup/local-employee' as const;
export const CUSTOMER_HOST_CONSOLE_SETUP = CUSTOMER_HOST_CONSOLE_ORIGIN + CUSTOMER_HOST_SETUP_PATH;
export function isCustomerHostSetupEntry(value: string, localEntry: string): boolean {
  return value === localEntry || value === CUSTOMER_HOST_CONSOLE_SETUP;
}
