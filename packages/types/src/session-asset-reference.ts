/** Legacy paths are durable references, not network URLs. Keep path data in request bodies. */
export interface ParsedSessionAssetReference {
  reference: string;
  employeeId?: string;
  sessionId: string;
  assetPath: string[];
  query: Record<string, string>;
}

const optionNames = new Set(['path', 'format', 'raw', 'captureMode', 'devicePreviewVersion', 't']);
const safeId = (id: string) => /^[A-Za-z0-9][A-Za-z0-9_-]{0,255}$/.test(id);

export function parseSessionAssetReference(value: unknown): ParsedSessionAssetReference {
  if (typeof value !== 'string' || value.length > 16384 || !value.startsWith('/session-assets/')) {
    throw new Error('Invalid asset reference');
  }
  // Do not let URL normalization hide traversal before it is validated.
  const pathname = value.split(/[?#]/, 1)[0];
  const segments = pathname.slice('/session-assets/'.length).split('/').map(decodeURIComponent);
  if (segments.length < 3 || segments.some(part => !part || part === '.' || part === '..' || /[\\/\u0000]/.test(part))) {
    throw new Error('Invalid asset reference');
  }
  const [scope, sessionId, ...assetPath] = segments;
  if (!safeId(scope) || !safeId(sessionId)) throw new Error('Invalid asset scope');
  const params = new URLSearchParams(value.split('#', 1)[0].split('?')[1] ?? '');
  const query: Record<string, string> = {};
  for (const [key, entry] of params) {
    // Routing and retired signature fields never belong to file-serving options.
    if (optionNames.has(key)) {
      if (key in query) throw new Error('Duplicate asset option');
      query[key] = entry;
    }
  }
  const employeeId = scope === 'sessions' ? params.get('employeeId') || undefined : scope;
  if (employeeId && !safeId(employeeId)) throw new Error('Invalid asset scope');
  return { reference: value.split('#', 1)[0], employeeId, sessionId, assetPath, query };
}

/** Convert an in-app reference into a fixed transport route before signing/encryption. */
export function privateAssetRequest(method: string, path: string, body?: unknown): {
  method: string; path: string; body?: unknown;
} {
  if (method !== 'GET') return { method, path, body };
  const marker = '/session-assets/';
  const offset = path.indexOf(marker);
  if (offset < 0 || /[?#]/.test(path.slice(0, offset))) return { method, path, body };
  const reference = path.slice(offset).split('#', 1)[0];
  const asset = parseSessionAssetReference(reference);
  const devicePreview = asset.sessionId === 'device-latest-frame' &&
    asset.assetPath.join('/') === 'desktop/latest.png' &&
    (!asset.employeeId || asset.employeeId === 'root-agent');
  const routing = new URLSearchParams();
  const params = new URLSearchParams(reference.split('?')[1] ?? '');
  for (const key of ['deviceId']) {
    const value = params.get(key);
    if (value) routing.set(key, value);
  }
  const query = routing.toString();
  return {
    method: 'POST',
    path: `${path.slice(0, offset)}/assets/read${query ? `?${query}` : ''}`,
    body: { reference, sessionId: asset.sessionId, ...(asset.employeeId && !devicePreview ? { employeeId: asset.employeeId } : {}) },
  };
}