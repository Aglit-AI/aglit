const PRODUCTION_PUBLIC_API_ORIGIN = 'https://app.aglit.ai';
const DEVELOPMENT_PUBLIC_API_ORIGIN = 'https://app.aglit.dev';

const isPackagedProductionRuntime = (): boolean =>
  (process.env.AGLIT_RUNTIME_MODE ?? '').trim().toLowerCase() === 'production' ||
  (process.env.AGLIT_IS_PACKAGED ?? '').trim() === '1';

/**
 * Publisher state belongs to exactly one environment control plane. Production always uses
 * app.aglit.ai and development always uses app.aglit.dev. Localhost is an implementation detail
 * behind the development proxy and must never become a publisher or orchestration origin.
 */
export const resolvePersistentPublisherPublicApiBaseUrl = async (
  _fallback?: string,
  _fetchImpl?: typeof fetch,
  _requestOrigin?: string | null
): Promise<string> =>
  isPackagedProductionRuntime() ? PRODUCTION_PUBLIC_API_ORIGIN : DEVELOPMENT_PUBLIC_API_ORIGIN;
