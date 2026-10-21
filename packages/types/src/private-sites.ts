import type { PrivateSiteHttpRequest, PrivateSiteHttpResponse } from './generated/runtime-api-types';
/** Code-owned private site registrations. Hostnames and ports never come from visitors. */
export type DeviceHostedSite = Readonly<{
  name: string;
  displayName: string;
  description: string;
  deviceId: string;
  port: number;
}>;

/** Register only a verified original device and an explicitly owned loopback server. */
export const DEVICE_HOSTED_SITES: readonly DeviceHostedSite[] = [
  {
    name: 'deliverance',
    displayName: 'Deliverance',
    description: "Play Seb's game on Milly with the Demo Team.",
    deviceId: '6ff440cb793a8849',
    port: 3447,
  },
];

export function deviceHostedSiteHost(site: DeviceHostedSite): string {
  return `${site.name}.${site.deviceId}.sites.aglit.ai`;
}

export function findDeviceHostedSite(name: string, deviceId: string): DeviceHostedSite | undefined {
  const matches = DEVICE_HOSTED_SITES.filter(site => site.name === name && site.deviceId === deviceId);
  return matches.length === 1 ? matches[0] : undefined;
}

export type PrivateSiteRequest = PrivateSiteHttpRequest;
export type PrivateSiteResponse = PrivateSiteHttpResponse;
