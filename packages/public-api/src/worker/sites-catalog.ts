/** Device-local applications explicitly admitted by reviewed deployment metadata.
 * The hostname and port are routing context, never access grants. */
import { DEVICE_HOSTED_SITES, type DeviceHostedSite } from '../../../types/src/private-sites';
import registry from '../../../pipeline-app/data/managed-device-registry.json';
import { normalizeManagedDeviceRegistry } from './managed-device-registry-types';
export type PrivateSite = DeviceHostedSite;

export const SITES_LOGIN_ORIGIN = 'https://sites.aglit.ai';
export const PRIVATE_SITES: readonly PrivateSite[] = DEVICE_HOSTED_SITES;
const devices = normalizeManagedDeviceRegistry(registry);

/** Existing original-device assignment supplies the SDK owner; visitors never select it. */
export function privateSiteAgentId(site: PrivateSite, workspaceId: string): string | undefined {
  const device = devices.find(entry => entry.deviceId === site.deviceId);
  const matches = device?.workspaces?.filter(entry => entry.workspaceId === workspaceId) ?? [];
  return matches.length === 1 ? matches[0].primaryAssistantAgentId : undefined;
}

export const privateSiteHostname = (site: PrivateSite): string =>
  `${site.name}.${site.deviceId}.sites.aglit.ai`;

/** Unknown, duplicate, malformed or ambiguous registrations stay unavailable. */
export function resolvePrivateSite(hostname: string, sites = PRIVATE_SITES): PrivateSite | undefined {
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
