/** Device-local applications explicitly admitted by reviewed deployment metadata.
 * The hostname and port are routing context, never access grants. */
import type { DeviceHostedSite } from '@aglit-ai/types';
export type PrivateSite = DeviceHostedSite;

export const SITES_LOGIN_ORIGIN = 'https://sites.aglit.ai';
// Server deployment metadata must never enter shared contracts or customer runtimes.
export type SitesCatalogEnv = { AGLIT_HOSTED_SITES?: readonly PrivateSite[] };
export function configuredPrivateSites(env: SitesCatalogEnv): readonly PrivateSite[] {
  const sites=env.AGLIT_HOSTED_SITES;
  if(sites===undefined)return [];
  if(!Array.isArray(sites)||sites.length>64)throw Error('Invalid site deployment setup');
  return sites;
}

export const privateSiteHostname = (site: PrivateSite): string =>
  `${site.name}.${site.deviceId}.sites.aglit.ai`;

/** Unknown, duplicate, malformed or ambiguous registrations stay unavailable. */
export function resolvePrivateSite(hostname: string, sites: readonly PrivateSite[] = []): PrivateSite | undefined {
  const matches = sites.filter(site =>
    /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(site.name) &&
    /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(site.deviceId) &&
    typeof site.displayName === 'string' && site.displayName.trim().length > 0 && site.displayName.length <= 120 &&
    typeof site.description === 'string' && site.description.trim().length > 0 && site.description.length <= 500 &&
    Number.isInteger(site.port) && site.port >= 1024 && site.port <= 65535 &&
    privateSiteHostname(site) === hostname
  );
  return matches.length === 1 ? matches[0] : undefined;
}

export const isSitesHostname = (hostname: string): boolean =>
  hostname === 'sites.aglit.ai' || hostname.endsWith('.sites.aglit.ai');
