/** Fixed public presentation origin. Native authority remains main-side. */
declare const __AGLIT_SOURCE_HOST_UI__: boolean;
/** Source-bound public release origin, also consumed by the native compiler. */
export const CUSTOMER_HOST_PUBLIC_CONSOLE_ORIGIN = 'https://console.aglit.ai' as const;
export const CUSTOMER_HOST_CONSOLE_ORIGIN = typeof __AGLIT_SOURCE_HOST_UI__ !== 'undefined' && __AGLIT_SOURCE_HOST_UI__
  ? 'http://localhost:8788' as const : CUSTOMER_HOST_PUBLIC_CONSOLE_ORIGIN;
/** Main-only source-development transport; renderer requests receive no credential. */
export const CUSTOMER_HOST_SOURCE_UI_PREFIX = '/__aglit_development_ui';
export const CUSTOMER_HOST_SETUP_PATH = '/setup/local-employee' as const;
export const CUSTOMER_HOST_CONSOLE_SETUP = CUSTOMER_HOST_CONSOLE_ORIGIN + CUSTOMER_HOST_SETUP_PATH;
export const CUSTOMER_HOST_LOCAL_VM_SETTINGS_PATH = '/setup/vm-resources' as const;
export function customerHostLocalVmSettingsEntry(localEntry:string):string {
  const entry=new URL(localEntry);
  if(entry.protocol!=='http:'||entry.hostname!=='127.0.0.1'||!entry.port||entry.pathname!==CUSTOMER_HOST_SETUP_PATH||entry.search||entry.hash||entry.username||entry.password)
    throw Error('Original local setup entry required');
  return entry.origin+CUSTOMER_HOST_LOCAL_VM_SETTINGS_PATH;
}
export function isCustomerHostLocalVmSettingsEntry(value:string,localEntry:string):boolean {
  try{return value===customerHostLocalVmSettingsEntry(localEntry);}catch{return false;}
}
export function isCustomerHostSetupEntry(value: string, localEntry: string): boolean {
  return value === localEntry || value === CUSTOMER_HOST_CONSOLE_SETUP;
}

/** Settings reuse the original native owner and VM custody; this URL is not authority. */
export function isCustomerHostVmSettingsEntry(value: string): boolean {
  return value === CUSTOMER_HOST_CONSOLE_ORIGIN + '/';
}
export function isCustomerHostSetupRequestEntry(value: string, localEntry: string, action: unknown): boolean {
  if(isCustomerHostLocalVmSettingsEntry(value,localEntry))return ['resize-vm-disk','read-vm-control','start-vm','read-resources','save-resources','stop-for-resources'].includes(action as string);
  return isCustomerHostSetupEntry(value, localEntry) || (isCustomerHostVmSettingsEntry(value) &&
    ['resize-vm-disk','state', 'read-vm-control', 'start-vm', 'restart-vm', 'read-resources', 'save-resources', 'stop-for-resources', 'detect-accounts', 'connect-provider', 'oauth-provider', 'complete-oauth-code', 'save', 'open-vm-setup', 'activate-vm', 'stop-vm', 'open-devices', 'check-native-setup'].includes(action as string));
}

/** Presentation check only. Native composition supplies the original live private
 * guest connection; owner/window/custody checks still precede every action. */
export function isCustomerHostDevelopmentVmSettingsEntry(value:string,connection:string,action:unknown):boolean {
 if(!['read-vm-control','read-resources','save-resources','resize-vm-disk','start-vm','stop-vm','restart-vm'].includes(action as string))return false;
 try{const base=new URL(connection);if(base.protocol!=='http:'||base.hostname!=='127.0.0.1'||!base.port||base.username||base.password||base.search||base.hash||base.pathname!=='/')return false;return value===new URL('/setup/local-employee',base).href;}catch{return false;}
}
