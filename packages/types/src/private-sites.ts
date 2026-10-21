import type { PrivateSiteHttpRequest, PrivateSiteHttpResponse } from './generated/runtime-api-types';
/** Generic routing contracts; deployment registrations belong to their private owner. */
export type DeviceHostedSiteRoute = Readonly<{
  name: string;
  deviceId: string;
  port: number;
}>;
export type DeviceHostedSite = DeviceHostedSiteRoute & Readonly<{
  displayName: string;
  description: string;
}>;

export function deviceHostedSiteHost(site: DeviceHostedSite): string {
  return `${site.name}.${site.deviceId}.sites.aglit.ai`;
}

export function findDeviceHostedSite<Site extends DeviceHostedSiteRoute>(
  name: string, deviceId: string, sites: readonly Site[]
): Site | undefined {
  const matches = sites.filter(site => site.name === name && site.deviceId === deviceId);
  return matches.length === 1 ? matches[0] : undefined;
}

export type PrivateSiteRequest = PrivateSiteHttpRequest;
export type PrivateSiteResponse = PrivateSiteHttpResponse;
