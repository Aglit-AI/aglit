import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const DEFAULT_THIRD_PARTY_API_BASE_URL = 'https://3p-api.aglit.ai';
const SIGNATURE_VERSION = 'v1';
const SIGNATURE_ALGORITHM = 'RSA-SHA256';

type JsonRecord = Record<string, unknown>;

const toNonEmptyString = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

const defaultUserDataPath = (): string => {
  const home = os.homedir();
  if (process.platform === 'darwin') {
    return path.join(home, 'Library', 'Application Support', 'Aglit AI');
  }
  if (process.platform === 'win32') {
    return path.join(process.env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'Aglit AI');
  }
  return path.join(home, '.config', 'Aglit AI');
};

const resolveUserDataPath = (): string =>
  toNonEmptyString(process.env.AGLIT_USER_DATA_PATH) || defaultUserDataPath();

const getAppPrivateKey = (): string => {
  const keyPath = path.join(resolveUserDataPath(), 'app-rsa-key.pem');
  if (!fs.existsSync(keyPath)) {
    throw new Error(
      `Missing app-rsa-key.pem for signed xAI 3P API requests at ${keyPath}. Remote access identity must be seeded before using the xAI proxy.`
    );
  }
  return fs.readFileSync(keyPath, 'utf8');
};

const readStoredRemoteAccessDeviceId = (): string | undefined => {
  try {
    const settingsPath = path.join(resolveUserDataPath(), 'system-settings.json');
    if (!fs.existsSync(settingsPath)) return undefined;
    const parsed = JSON.parse(fs.readFileSync(settingsPath, 'utf8')) as {
      settings?: { remoteAccessDeviceId?: unknown };
    };
    return toNonEmptyString(parsed.settings?.remoteAccessDeviceId);
  } catch {
    return undefined;
  }
};

const getDeviceId = (): string =>
  crypto
    .createHash('sha256')
    .update([os.hostname(), os.platform(), os.arch()].join(':'))
    .digest('hex')
    .slice(0, 16);

const resolveSignedDeviceId = (): string =>
  toNonEmptyString(process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID) ||
  readStoredRemoteAccessDeviceId() ||
  getDeviceId();

const resolveThirdPartyApiBaseUrl = (): string =>
  (
    toNonEmptyString(process.env.AGLIT_3P_API_BASE_URL) ||
    toNonEmptyString(process.env.AGLIT_THIRD_PARTY_API_BASE_URL) ||
    DEFAULT_THIRD_PARTY_API_BASE_URL
  ).replace(/\/+$/, '');

const sha256Hex = (buffer: Buffer): string => crypto.createHash('sha256').update(buffer).digest('hex');

const base64Url = (buffer: Buffer): string =>
  buffer.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');

const buildCanonicalDeviceRequest = (params: {
  method: string;
  path: string;
  timestamp: string;
  nonce: string;
  deviceId: string;
  bodySha256: string;
}): string =>
  [
    `method=${params.method.toUpperCase()}`,
    `path=${params.path}`,
    `timestamp=${params.timestamp}`,
    `nonce=${params.nonce}`,
    `deviceId=${params.deviceId}`,
    `bodySha256=${params.bodySha256}`,
  ].join('\n');

const signedDeviceFetch = async (url: string, init: RequestInit): Promise<Response> => {
  const method = init.method || 'GET';
  const parsed = new URL(url);
  const signedPath = `${parsed.pathname}${parsed.search}`;
  const bodyBuffer =
    method === 'GET' || method === 'HEAD'
      ? Buffer.alloc(0)
      : Buffer.from(String(init.body ?? ''), 'utf8');
  const bodySha256 = sha256Hex(bodyBuffer);
  const timestamp = new Date().toISOString();
  const nonce = crypto.randomUUID();
  const deviceId = resolveSignedDeviceId();
  const canonical = buildCanonicalDeviceRequest({
    method,
    path: signedPath,
    timestamp,
    nonce,
    deviceId,
    bodySha256,
  });
  const signature = crypto.sign('RSA-SHA256', Buffer.from(canonical, 'utf8'), {
    key: getAppPrivateKey(),
    padding: crypto.constants.RSA_PKCS1_PADDING,
  });
  const headers = new Headers(init.headers);
  headers.set('x-aglit-device-id', deviceId);
  headers.set('x-aglit-request-timestamp', timestamp);
  headers.set('x-aglit-request-nonce', nonce);
  headers.set('x-aglit-signed-path', signedPath);
  headers.set('x-aglit-body-sha256', bodySha256);
  headers.set('x-aglit-signature-version', SIGNATURE_VERSION);
  headers.set('x-aglit-signature-algorithm', SIGNATURE_ALGORITHM);
  headers.set('x-aglit-request-signature', base64Url(signature));

  return fetch(url, {
    ...init,
    method,
    headers,
    body: bodyBuffer.length > 0 ? bodyBuffer : undefined,
  });
};

const readPayload = async (response: Response): Promise<unknown> => {
  const contentType = response.headers.get('content-type') || '';
  if (!contentType.includes('application/json')) {
    return response.arrayBuffer();
  }
  const text = await response.text();
  if (!text.trim()) return null;
  return JSON.parse(text);
};

export const xaiProxyFetch = async (
  method: 'GET' | 'POST',
  upstreamPath: string,
  body?: JsonRecord,
  query?: Record<string, unknown>
): Promise<unknown> => {
  const base = resolveThirdPartyApiBaseUrl();
  if (!base.startsWith('https://') && process.env.AGLIT_3P_API_ALLOW_INSECURE_HTTP !== '1') {
    throw new Error('AGLIT_3P_API_BASE_URL must use HTTPS for signed xAI proxy requests.');
  }
  const url = new URL(`${base}/xai${upstreamPath.startsWith('/') ? upstreamPath : `/${upstreamPath}`}`);
  for (const [key, value] of Object.entries(query || {})) {
    if (value === undefined || value === null || value === '') continue;
    url.searchParams.set(key, String(value));
  }
  const response = await signedDeviceFetch(url.toString(), {
    method,
    headers: {
      accept: 'application/json',
      ...(body ? { 'content-type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const payload = await readPayload(response);
  if (!response.ok) {
    const message =
      payload && typeof payload === 'object' && 'error' in payload
        ? JSON.stringify((payload as { error?: unknown }).error)
        : String(payload || response.statusText);
    throw new Error(`xAI proxy request failed (${response.status}): ${message}`);
  }
  return payload;
};

const MIME_BY_EXTENSION: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
};

export const imageFileToDataUri = (filePath: string): string => {
  const resolved = path.resolve(filePath);
  if (!fs.existsSync(resolved)) {
    throw new Error(`File not found: ${resolved}`);
  }
  const ext = path.extname(resolved).toLowerCase();
  const mimeType = MIME_BY_EXTENSION[ext] || 'application/octet-stream';
  const data = fs.readFileSync(resolved).toString('base64');
  return `data:${mimeType};base64,${data}`;
};
