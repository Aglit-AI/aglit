import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { refreshSunoCloudflareAuth } from './suno-auth-refresh';

const DEFAULT_THIRD_PARTY_API_BASE_URL = 'https://3p-api.aglit.ai';
const SIGNATURE_VERSION = 'v1';
const SIGNATURE_ALGORITHM = 'RSA-SHA256';

type JsonRecord = Record<string, unknown>;

class SunoProxyRequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly payload: unknown
  ) {
    super(message);
  }
}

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
      `Missing app-rsa-key.pem for signed Suno 3P API requests at ${keyPath}. Remote access identity must be seeded before using the Suno proxy.`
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
  const text = await response.text();
  if (!text.trim()) return null;
  if (contentType.includes('application/json')) return JSON.parse(text);
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
};

const stringifyErrorPayload = (payload: unknown, fallback: string): string =>
  payload && typeof payload === 'object' && 'error' in payload
    ? JSON.stringify((payload as { error?: unknown }).error)
    : payload && typeof payload === 'object'
      ? JSON.stringify(payload)
      : String(payload || fallback);

const isRefreshableSunoAuthError = (error: unknown): boolean => {
  if (!(error instanceof SunoProxyRequestError)) return false;
  if (![401, 422, 503].includes(error.status)) return false;
  const text = stringifyErrorPayload(error.payload, error.message).toLowerCase();
  return (
    text.includes('suno_auth_missing') ||
    text.includes('token_validation_failed') ||
    text.includes('token validation failed') ||
    text.includes('unauthorized') ||
    text.includes('expired')
  );
};

const sunoProxyFetchOnce = async (
  method: 'GET' | 'POST',
  upstreamPath: string,
  body?: JsonRecord,
  query?: Record<string, unknown>
): Promise<unknown> => {
  const base = resolveThirdPartyApiBaseUrl();
  if (!base.startsWith('https://') && process.env.AGLIT_3P_API_ALLOW_INSECURE_HTTP !== '1') {
    throw new Error('AGLIT_3P_API_BASE_URL must use HTTPS for signed Suno proxy requests.');
  }
  const url = new URL(`${base}/suno${upstreamPath.startsWith('/') ? upstreamPath : `/${upstreamPath}`}`);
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
    const message = stringifyErrorPayload(payload, response.statusText);
    throw new SunoProxyRequestError(
      `Suno proxy request failed (${response.status}): ${message}`,
      response.status,
      payload
    );
  }
  return payload;
};

export const sunoProxyFetch = async (
  method: 'GET' | 'POST',
  upstreamPath: string,
  body?: JsonRecord,
  query?: Record<string, unknown>
): Promise<unknown> => {
  try {
    return await sunoProxyFetchOnce(method, upstreamPath, body, query);
  } catch (error) {
    if (!isRefreshableSunoAuthError(error)) throw error;
    // The refresh adapter uses macOS Keychain; preserve the upstream error on other hosts.
    if (process.platform !== 'darwin') throw error;
    let refresh;
    try { refresh = await refreshSunoCloudflareAuth(); }
    catch { throw error; }
    // Cloudflare secrets are available to subsequent worker requests without a redeploy.
    const result = await sunoProxyFetchOnce(method, upstreamPath, body, query);
    if (result && typeof result === 'object') {
      return {
        ...(result as JsonRecord),
        authRefresh: {
          refreshed: true,
          cookieParts: refresh.cookieParts,
          byteLength: refresh.byteLength,
        },
      };
    }
    return result;
  }
};

const MIME_BY_EXTENSION: Record<string, string> = {
  '.aac': 'audio/aac',
  '.flac': 'audio/flac',
  '.m4a': 'audio/x-m4a',
  '.mp3': 'audio/mpeg',
  '.mp4': 'audio/mp4',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/opus',
  '.wav': 'audio/wav',
  '.webm': 'audio/webm',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
};

export const getMimeTypeForFilePath = (filePath: string): string => {
  const ext = path.extname(filePath).toLowerCase();
  return MIME_BY_EXTENSION[ext] || 'application/octet-stream';
};

export const uploadFileToSignedForm = async (params: {
  url: string;
  fields?: Record<string, unknown>;
  filePath: string;
  fileName?: string;
  mimeType?: string;
}): Promise<{ status: number; url: string; body?: string }> => {
  const resolved = path.resolve(params.filePath);
  if (!fs.existsSync(resolved)) {
    throw new Error(`File not found: ${resolved}`);
  }
  const form = new FormData();
  for (const [key, value] of Object.entries(params.fields || {})) {
    if (value === undefined || value === null) continue;
    form.append(key, String(value));
  }
  const fileName = params.fileName || path.basename(resolved);
  const mimeType = params.mimeType || getMimeTypeForFilePath(resolved);
  const blob = new Blob([fs.readFileSync(resolved)], { type: mimeType });
  form.append('file', blob, fileName);

  const response = await fetch(params.url, { method: 'POST', body: form });
  const text = await response.text().catch(() => '');
  if (!response.ok) {
    throw new Error(
      `Signed Suno upload failed (${response.status}): ${text.slice(0, 500) || response.statusText}`
    );
  }
  return { status: response.status, url: response.url, ...(text ? { body: text.slice(0, 1000) } : {}) };
};

export const imageFileToDataUri = (filePath: string): string => {
  const resolved = path.resolve(filePath);
  if (!fs.existsSync(resolved)) {
    throw new Error(`File not found: ${resolved}`);
  }
  const mimeType = getMimeTypeForFilePath(resolved);
  const data = fs.readFileSync(resolved).toString('base64');
  return `data:${mimeType};base64,${data}`;
};
