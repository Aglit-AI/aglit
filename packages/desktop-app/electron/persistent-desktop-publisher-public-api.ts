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
 * The remote-access route authenticates the worker identity and signed request body before it
 * forwards orchestration to the loopback-only supervisor. This helper preserves the callback
 * origin from that verified body after rejecting non-HTTPS URLs and URL components that would
 * change the signed request destination. Runtime defaults apply only when no origin was supplied.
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
