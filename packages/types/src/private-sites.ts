import type { operations } from './generated/private-sites-api';
/** Code-owned private site registrations. Hostnames and ports never come from visitors. */
export type DeviceHostedSite = Readonly<{
  name: string;
  deviceId: string;
  port: number;
}>;

/** Register only a verified original device and an explicitly owned loopback server. */
export const DEVICE_HOSTED_SITES: readonly DeviceHostedSite[] = [];

export function deviceHostedSiteHost(site: DeviceHostedSite): string {
  return `${site.name}.${site.deviceId}.sites.aglit.ai`;
}

export function findDeviceHostedSite(name: string, deviceId: string): DeviceHostedSite | undefined {
  return DEVICE_HOSTED_SITES.find(site => site.name === name && site.deviceId === deviceId);
}

export type PrivateSiteRequest = operations['proxy_private_site_request']['requestBody']['content']['application/json'];
export type PrivateSiteResponse = operations['proxy_private_site_request']['responses'][200]['content']['application/json'];
