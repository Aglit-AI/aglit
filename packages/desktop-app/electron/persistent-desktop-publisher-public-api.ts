export const readConfiguredAppOrigin = (): string => {
  const value =
    process.env.AGLIT_APP_ORIGIN?.trim() ||
    process.env.AGLIT_PUBLIC_API_BASE_URL?.trim() ||
    process.env.AGLIT_LOCAL_APP_PUBLIC_ORIGIN?.trim();
  if (!value) {
    throw new Error('AGLIT_APP_ORIGIN is required');
  }
  return value;
};

const normalizeSignedOrchestrationOrigin = (value: string): string => {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error('Persistent publisher public API origin must be a valid HTTPS origin');
  }
  if (
    parsed.protocol !== 'https:' ||
    parsed.username ||
    parsed.password ||
    parsed.pathname !== '/' ||
    parsed.search ||
    parsed.hash
  ) {
    throw new Error(
      'Persistent publisher public API origin must be HTTPS without credentials, path, query, or fragment'
    );
  }
  return parsed.href;
};

const readProcessApiOrigin = (): string | null => {
  const value = process.env.AGLIT_PUBLIC_API_URL?.trim();
  if (!value) return null;
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error(
      'AGLIT_PUBLIC_API_URL must be an origin without credentials, path, query, or fragment'
    );
  }
  if (
    (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') ||
    parsed.username ||
    parsed.password ||
    parsed.pathname !== '/' ||
    parsed.search ||
    parsed.hash
  ) {
    throw new Error(
      'AGLIT_PUBLIC_API_URL must be an origin without credentials, path, query, or fragment'
    );
  }
  return parsed.href;
};

/**
 * The publisher calls back to the API origin this process was given.
 * AGLIT_PUBLIC_API_URL is that origin when the runtime is pointed at one.
 * Otherwise orchestration supplies the signed HTTPS app origin.
 */
export const resolvePersistentPublisherPublicApiBaseUrl = async (
  fallback?: string,
  _fetchImpl?: typeof fetch,
  requestOrigin?: string | null
): Promise<string> => {
  const processOrigin = readProcessApiOrigin();
  if (processOrigin) return processOrigin;

  const signedOrigin = requestOrigin?.trim();
  if (signedOrigin) return normalizeSignedOrchestrationOrigin(signedOrigin);

  const configuredOrigin = fallback?.trim();
  if (configuredOrigin) return normalizeSignedOrchestrationOrigin(configuredOrigin);

  return normalizeSignedOrchestrationOrigin(readConfiguredAppOrigin());
};
