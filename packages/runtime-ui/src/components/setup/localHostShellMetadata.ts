import { RuntimeApiEndpoint, RUNTIME_API_ROUTE_DEFS, type RuntimeApi } from '@aglit-ai/types';
import { rawApiCall } from '../../api/desktop-api';

export async function readLocalHostShellMetadata(
  baseUrl: string,
  ownerEmail: string
): Promise<RuntimeApi.LocalHostShellMetadata | null> {
  try {
    const url = new URL(baseUrl);
    if (
      url.protocol !== 'http:' ||
      !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ||
      url.username ||
      url.password ||
      url.pathname !== '/' ||
      url.search ||
      url.hash
    )
      return null;
    const route = RUNTIME_API_ROUTE_DEFS[RuntimeApiEndpoint.GET_LOCAL_HOST_SHELL_METADATA];
    const value = await rawApiCall<RuntimeApi.LocalHostShellMetadata>({
      method: 'GET',
      path: route.openApiPath,
    });
    const exact = (v: unknown, keys: string[]): boolean =>
      Boolean(
        v &&
        typeof v === 'object' &&
        !Array.isArray(v) &&
        Object.keys(v).sort().join(',') === keys.sort().join(',')
      );
    if (
      !exact(value, ['surface', 'host', 'owner', 'capabilities']) ||
      value.surface !== 'isolated-local-host' ||
      !exact(value.host, ['platform', 'hardwareModel', 'hardwareDisplayName', 'provenance']) ||
      !['darwin', 'win32'].includes(value.host.platform) ||
      value.host.provenance !== 'native-physical-host' ||
      typeof value.host.hardwareModel !== 'string' ||
      !value.host.hardwareModel.trim() ||
      typeof value.host.hardwareDisplayName !== 'string' ||
      !value.host.hardwareDisplayName.trim() ||
      !exact(value.owner, ['id', 'email']) ||
      typeof value.owner.id !== 'string' ||
      !value.owner.id ||
      typeof value.owner.email !== 'string' ||
      value.owner.email.toLowerCase() !== ownerEmail.toLowerCase() ||
      !exact(value.capabilities, [
        'configuration',
        'onDevice',
        'guestActivation',
        'inference',
        'publishing',
      ]) ||
      Object.values(value.capabilities).some(v => v !== false)
    )
      return null;
    return value;
  } catch {
    return null;
  }
}
