const PRODUCTION_PUBLIC_API_ORIGIN = 'https://app.aglit.ai';
const LOCAL_PUBLIC_API_PROBE_TTL_MS = 5_000;
const LOCAL_PUBLIC_API_PROBE_TIMEOUT_MS = 400;

let localPublicApiProbe: { origin: string | null; checkedAt: number } | null = null;

const trimOrigin = (value: string | undefined | null): string | null => {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().replace(/\/+$/, '');
  return trimmed.length > 0 ? trimmed : null;
};

const localPublicApiOrigin = (): string => {
  const port =
    trimOrigin(process.env.AGLIT_LOCAL_PUBLIC_API_PORT) ||
    trimOrigin(process.env.PUBLIC_API_PORT) ||
    '8787';
  return `http://127.0.0.1:${port}`;
};

const isAllowedOrchestrationOrigin = (origin: string): boolean =>
  origin === PRODUCTION_PUBLIC_API_ORIGIN || origin === localPublicApiOrigin();

export const configuredPersistentPublisherPublicApiOrigin = (): string | null =>
  trimOrigin(process.env.AGLIT_PERSISTENT_PUBLISHER_PUBLIC_API_BASE_URL);

export const shouldProbeLocalPublicApiOrigin = (): boolean => {
  if (configuredPersistentPublisherPublicApiOrigin()) return false;
  const runtimeMode = (process.env.AGLIT_RUNTIME_MODE ?? '').trim().toLowerCase();
  if (runtimeMode === 'production') return false;
  if ((process.env.AGLIT_IS_PACKAGED ?? '').trim() === '1') return false;
  return true;
};

export const probeLocalPublicApiOrigin = async (
  fetchImpl: typeof fetch = fetch
): Promise<string | null> => {
  const now = Date.now();
  if (localPublicApiProbe && now - localPublicApiProbe.checkedAt < LOCAL_PUBLIC_API_PROBE_TTL_MS) {
    return localPublicApiProbe.origin;
  }
  const origin = localPublicApiOrigin();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), LOCAL_PUBLIC_API_PROBE_TIMEOUT_MS);
  try {
    const response = await fetchImpl(`${origin}/health`, { signal: controller.signal });
    const payload = (await response.json().catch(() => null)) as { status?: unknown } | null;
    const ready =
      response.ok &&
      typeof payload?.status === 'string' &&
      (payload.status === 'ok' || payload.status === 'healthy');
    localPublicApiProbe = { origin: ready ? origin : null, checkedAt: Date.now() };
    return localPublicApiProbe.origin;
  } catch {
    localPublicApiProbe = { origin: null, checkedAt: Date.now() };
    return null;
  } finally {
    clearTimeout(timeout);
  }
};

export const resetPersistentPublisherPublicApiProbe = (): void => {
  localPublicApiProbe = null;
};

/**
 * Packaged production hosts always register with production unless orchestration
 * (local-dev viewer-source) or AGLIT_PERSISTENT_PUBLISHER_PUBLIC_API_BASE_URL
 * pins another origin. Auto-probing 8787 on a packaged canary steals production
 * source-active records into isolated local KV while app.aglit.ai still 404s.
 */
export const resolvePersistentPublisherPublicApiBaseUrl = async (
  fallback = PRODUCTION_PUBLIC_API_ORIGIN,
  fetchImpl: typeof fetch = fetch,
  requestOrigin?: string | null
): Promise<string> => {
  const configured = configuredPersistentPublisherPublicApiOrigin();
  if (configured) return configured;
  const requested = trimOrigin(requestOrigin);
  // This origin crosses an authenticated managed-device boundary and receives signed requests.
  // Accept only the canonical production control plane or this device's exact local-dev control
  // plane; routing identifiers and arbitrary HTTP origins never grant signed-request authority.
  if (requested && isAllowedOrchestrationOrigin(requested)) return requested;
  if (shouldProbeLocalPublicApiOrigin()) {
    const localOrigin = await probeLocalPublicApiOrigin(fetchImpl);
    if (localOrigin) return localOrigin;
  }
  return trimOrigin(fallback) ?? PRODUCTION_PUBLIC_API_ORIGIN;
};
