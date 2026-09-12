const PRODUCTION_PUBLIC_API_ORIGIN = 'https://app.aglit.ai';
const DEVELOPMENT_PUBLIC_API_ORIGIN = 'https://app.aglit.dev';

const isPackagedProductionRuntime = (): boolean =>
  (process.env.AGLIT_RUNTIME_MODE ?? '').trim().toLowerCase() === 'production' ||
  (process.env.AGLIT_IS_PACKAGED ?? '').trim() === '1';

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

/**
 * Publisher state belongs to exactly one environment control plane. Production always uses
 * app.aglit.ai and development always uses app.aglit.dev. Localhost is an implementation detail
 * behind the development proxy and must never become a publisher or orchestration origin.
 */
export const resolvePersistentPublisherPublicApiBaseUrl = async (
  fallback?: string,
  _fetchImpl?: typeof fetch,
  requestOrigin?: string | null
): Promise<string> => {
  const signedOrigin = requestOrigin?.trim();
  if (signedOrigin) return normalizeSignedOrchestrationOrigin(signedOrigin);

  const configuredOrigin = fallback?.trim();
  if (configuredOrigin) return normalizeSignedOrchestrationOrigin(configuredOrigin);

  return isPackagedProductionRuntime()
    ? PRODUCTION_PUBLIC_API_ORIGIN
    : DEVELOPMENT_PUBLIC_API_ORIGIN;
};
