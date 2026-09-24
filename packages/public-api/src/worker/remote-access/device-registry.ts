export type RemoteDeviceOriginEnv = {
  DOMAIN_NAME?: string;
  ENVIRONMENT: string;
  REMOTE_DEMO_DOMAIN_ROOT?: string;
  DEV_SUBDOMAIN_PROXY_PORT?: string;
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
  if (env.ENVIRONMENT !== 'production') {
    const devRoot = env.REMOTE_DEMO_DOMAIN_ROOT?.trim().toLowerCase() || 'aglit.dev';
    const devPort = env.DEV_SUBDOMAIN_PROXY_PORT?.trim() || '8788';
    const protocol = devRoot === 'localhost' || devRoot.endsWith('.localhost') ? 'http' : 'https';
    const portSuffix = protocol === 'https' ? '' : `:${devPort}`;
    return `${protocol}://${publicDeviceId}-api.${devRoot}${portSuffix}`;
  }
  const domain = env.DOMAIN_NAME?.trim().toLowerCase() || 'aglit.ai';
  return `https://${publicDeviceId}-api.${domain}`;
};

/** Peer local-dev desktops publish this hostname. Production keeps `{deviceId}-api`. */
export const buildDevelopmentPeerDeviceOrigin = (
  deviceId: string | null | undefined,
  domainName?: string
): string | null => {
  const publicDeviceId = getPublicRemoteDeviceId(deviceId)?.trim().toLowerCase() || '';
  if (!publicDeviceId || !DEVICE_API_LABEL_PATTERN.test(publicDeviceId)) {
    return null;
  }
  const domain = domainName?.trim().toLowerCase() || 'aglit.ai';
  return `https://${publicDeviceId}-api-dev.${domain}`;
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
