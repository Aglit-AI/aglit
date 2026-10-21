/** Device-local applications explicitly admitted by reviewed deployment metadata.
 * The hostname and port are routing context, never access grants. */
import { DEVICE_HOSTED_SITES, type DeviceHostedSite } from '../../../types/src/private-sites';
export type PrivateSite = DeviceHostedSite;

export const SITES_LOGIN_ORIGIN = 'https://sites.aglit.ai';
export const PRIVATE_SITES: readonly PrivateSite[] = DEVICE_HOSTED_SITES;

export const privateSiteHostname = (site: PrivateSite): string =>
  `${site.name}.${site.deviceId}.sites.aglit.ai`;

/** Unknown, duplicate, malformed or ambiguous registrations stay unavailable. */
export function resolvePrivateSite(hostname: string, sites = PRIVATE_SITES): PrivateSite | undefined {
  const matches = sites.filter(site =>
    /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(site.name) &&
    /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(site.deviceId) &&
    Number.isInteger(site.port) && site.port >= 1024 && site.port <= 65535 &&
    privateSiteHostname(site) === hostname
  );
  return matches.length === 1 ? matches[0] : undefined;
}

export const isSitesHostname = (hostname: string): boolean =>
  hostname === 'sites.aglit.ai' || hostname.endsWith('.sites.aglit.ai');
