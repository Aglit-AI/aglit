/** Purpose contract mirrored in model-proxy-service/src/native-browser-relay-contract.ts.
 * Keep canonical fields and validators identical across separately built services. */
export const NATIVE_BROWSER_SIGNATURE_VERSION = 'native-browser-v1';
export const NATIVE_BROWSER_IDENTITY_PATH = '/backend-api/aura/identity';
export const NATIVE_BROWSER_SITE_STATUS_PATH = '/backend-api/aura/site_status';
export const NATIVE_BROWSER_AFFINITY_PATTERN = /^[a-zA-Z0-9_-]{1,128}$/;

export const NATIVE_BROWSER_CONTEXT_TTL_MS = 24 * 60 * 60_000;
export const nativeBrowserContextDeadline = (id: string, now = Date.now()): number | null => {
  const match = /^nb1_([0-9]{13})_([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/.exec(id);
  if (!match) return null;
  const created = Number(match[1]);
  const deadline = created + NATIVE_BROWSER_CONTEXT_TTL_MS;
  return created <= now + 300_000 && deadline > now ? deadline : null;
};

export type NativeBrowserScope = {
  deviceId: string;
  ownerId: string;
  poolId: string;
  sessionId: string;
};

export const isNativeBrowserNamespace = (pathname: string): boolean =>
  pathname === '/backend-api/aura' || pathname.startsWith('/backend-api/aura/');

export const validateNativeBrowserRequest = (method: string, url: URL): boolean => {
  if (method !== 'GET' || url.hash) return false;
  if (url.pathname === NATIVE_BROWSER_IDENTITY_PATH) return !url.search;
  if (url.pathname !== NATIVE_BROWSER_SITE_STATUS_PATH) return false;
  const allowed = new Set(['site_url', 'url_request_source', 'conversation_id', 'turn_id']);
  for (const key of url.searchParams.keys()) {
    if (!allowed.has(key) || url.searchParams.getAll(key).length !== 1) return false;
  }
  const site = url.searchParams.get('site_url');
  const source = url.searchParams.get('url_request_source');
  if (!site || site.length > 8192 || !source || !/^codex_browser_use(?::[a-zA-Z0-9_-]{1,64})?$/.test(source)) return false;
  try {
    const target = new URL(site);
    if (!['http:', 'https:'].includes(target.protocol) || target.username || target.password || target.hash) return false;
  } catch { return false; }
  return ['conversation_id', 'turn_id'].every(key =>
    !url.searchParams.has(key) || NATIVE_BROWSER_AFFINITY_PATTERN.test(url.searchParams.get(key)!));
};

export const validNativeBrowserScope = (scope: NativeBrowserScope): boolean =>
  NATIVE_BROWSER_AFFINITY_PATTERN.test(scope.deviceId) &&
  NATIVE_BROWSER_AFFINITY_PATTERN.test(scope.ownerId) &&
  /^[a-zA-Z0-9_:@.-]{1,192}$/.test(scope.poolId) &&
  !scope.poolId.startsWith('local:') &&
  nativeBrowserContextDeadline(scope.sessionId) !== null;

// Ordinary worker v1 does not bind account or browser context. This separate
// purpose cannot be substituted for inference or device-local account grants.
export const buildNativeBrowserDispatch = (input: NativeBrowserScope & {
  method: string; path: string; timestamp: string; nonce: string;
  workerId: string; bodySha256: string;
}): string => [
  'purpose=native-browser',
  `method=${input.method.toUpperCase()}`,
  `path=${input.path}`,
  `timestamp=${input.timestamp}`,
  `nonce=${input.nonce}`,
  `workerId=${input.workerId}`,
  `bodySha256=${input.bodySha256}`,
  `deviceId=${JSON.stringify(input.deviceId)}`,
  `ownerId=${JSON.stringify(input.ownerId)}`,
  `poolId=${JSON.stringify(input.poolId)}`,
  `sessionId=${JSON.stringify(input.sessionId)}`,
].join('\n');
