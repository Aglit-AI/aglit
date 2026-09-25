export type RemoteDeviceOriginEnv = {
  /** Full device API origin. `{deviceId}` is the only substitution. */
  AGLIT_DEVICE_API_ORIGIN?: string;
  DOMAIN_NAME?: string;
  ENVIRONMENT?: string;
  REMOTE_DEMO_DOMAIN_ROOT?: string;
  DEV_SUBDOMAIN_PROXY_PORT?: string;
};

const DEVICE_API_ID_TOKEN = '{deviceId}';

/**
 * The device endpoint is the env template when set.
 * Code does not insert an `-api-dev` label or any other mode-specific hostname.
 */
export const resolveDeviceApiOriginTemplate = (env: RemoteDeviceOriginEnv): string => {
  const explicit = env.AGLIT_DEVICE_API_ORIGIN?.trim();
  if (explicit) {
    return explicit;
  }
  if ((env.ENVIRONMENT || '').trim().toLowerCase() !== 'production') {
    const devRoot = env.REMOTE_DEMO_DOMAIN_ROOT?.trim().toLowerCase() || 'aglit.app';
    const protocol = devRoot === 'localhost' || devRoot.endsWith('.localhost') ? 'http' : 'https';
    const port = env.DEV_SUBDOMAIN_PROXY_PORT?.trim() || '8788';
    const portSuffix = protocol === 'https' ? '' : `:${port}`;
    return `${protocol}://${DEVICE_API_ID_TOKEN}-api.${devRoot}${portSuffix}`;
  }
  const domain = env.DOMAIN_NAME?.trim().toLowerCase() || 'aglit.ai';
  return `https://${DEVICE_API_ID_TOKEN}-api.${domain}`;
};

const DEVICE_API_LABEL_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

export const getPublicRemoteDeviceId = (deviceId: string | null | undefined): string | null => {
  const normalizedDeviceId = typeof deviceId === 'string' ? deviceId.trim() : '';
  return normalizedDeviceId || null;
};

export const getRemoteDeviceIdAliases = (deviceId: string | null | undefined): string[] => {
  const normalizedDeviceId = typeof deviceId === 'string' ? deviceId.trim() : '';
  return normalizedDeviceId ? [normalizedDeviceId] : [];
};

export const buildDeterministicDeviceApiOrigin = (
  deviceId: string | null | undefined,
  env: RemoteDeviceOriginEnv
): string | null => {
  const publicDeviceId = getPublicRemoteDeviceId(deviceId)?.trim().toLowerCase() || '';
  if (!publicDeviceId || !DEVICE_API_LABEL_PATTERN.test(publicDeviceId)) {
    return null;
  }
  const template = resolveDeviceApiOriginTemplate(env);
  if (!template.includes(DEVICE_API_ID_TOKEN)) {
    return null;
  }
  const origin = template.split(DEVICE_API_ID_TOKEN).join(publicDeviceId);
  try {
    const parsed = new URL(origin);
    if (
      (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') ||
      parsed.username ||
      parsed.password ||
      parsed.search ||
      parsed.hash ||
      (parsed.pathname !== '/' && parsed.pathname !== '')
    ) {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
};

export const resolveDeviceTunnelUrl = (
  deviceId: string | null | undefined,
  env: RemoteDeviceOriginEnv
): string => buildDeterministicDeviceApiOrigin(deviceId, env) ?? '';

export const resolveDeviceTunnelOrigin = (
  device: { deviceId: string } | null | undefined,
  env: RemoteDeviceOriginEnv
): { origin: string | null; reason?: string } => {
  const origin = buildDeterministicDeviceApiOrigin(device?.deviceId, env);
  return origin ? { origin } : { origin: null, reason: 'invalid_device_api_origin' };
};

export const remoteDeviceIdsMatch = (
  candidateDeviceId: string | null | undefined,
  requestedDeviceId: string | null | undefined
): boolean => {
  const normalizedCandidate = typeof candidateDeviceId === 'string' ? candidateDeviceId.trim() : '';
  const normalizedRequested = typeof requestedDeviceId === 'string' ? requestedDeviceId.trim() : '';
  if (!normalizedCandidate || !normalizedRequested) {
    return false;
  }
  return (
    getPublicRemoteDeviceId(normalizedCandidate) === getPublicRemoteDeviceId(normalizedRequested)
  );
};
