import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';

const base64Url = (value: Buffer): string =>
  value.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');

const DEFAULT_MANAGED_DEVICE_REQUEST_TIMEOUT_MS = 25_000;

export const readManagedDeviceIdentity = (userDataPath: string, deviceId: string) => {
  const keyPath = path.join(userDataPath, 'app-rsa-key.pem');
  if (!fs.existsSync(keyPath)) {
    throw new Error('Managed-device private key is unavailable');
  }
  const privateKey = fs.readFileSync(keyPath, 'utf8');
  const publicKeyDer = crypto
    .createPublicKey(privateKey)
    .export({ format: 'der', type: 'spki' });
  return {
    deviceId,
    keyFingerprint: crypto.createHash('sha256').update(publicKeyDer).digest('hex'),
    privateKey,
  };
};

export const signedManagedDeviceRequest = async (options: {
  baseUrl: string;
  body?: Record<string, unknown>;
  deviceId: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  method: 'GET' | 'POST' | 'PUT';
  path: string;
  privateKey: string;
}): Promise<Record<string, unknown>> => {
  const bodyText = options.method === 'GET' ? '' : JSON.stringify(options.body ?? {});
  const targetUrl = new URL(options.path, `${options.baseUrl.replace(/\/+$/, '')}/`);
  const signedPath = targetUrl.pathname;
  const timestamp = new Date().toISOString();
  const nonce = crypto.randomUUID();
  const bodySha256 = crypto.createHash('sha256').update(bodyText).digest('hex');
  const canonical = [
    `method=${options.method}`,
    `path=${signedPath}`,
    `timestamp=${timestamp}`,
    `nonce=${nonce}`,
    `deviceId=${options.deviceId}`,
    `bodySha256=${bodySha256}`,
  ].join('\n');
  const signature = base64Url(
    crypto.sign('RSA-SHA256', Buffer.from(canonical), {
      key: options.privateKey,
      padding: crypto.constants.RSA_PKCS1_PADDING,
    })
  );
  const timeoutMs = options.timeoutMs ?? DEFAULT_MANAGED_DEVICE_REQUEST_TIMEOUT_MS;
  const controller = new AbortController();
  const timeout = setTimeout(
    () =>
      controller.abort(
        new Error(`Managed-device Realtime request timed out after ${timeoutMs}ms`)
      ),
    timeoutMs
  );
  timeout.unref?.();
  try {
    const response = await (options.fetchImpl ?? fetch)(targetUrl, {
      method: options.method,
      headers: {
        ...(bodyText ? { 'content-type': 'application/json' } : {}),
        'x-aglit-device-id': options.deviceId,
        'x-aglit-request-timestamp': timestamp,
        'x-aglit-request-nonce': nonce,
        'x-aglit-signed-path': signedPath,
        'x-aglit-body-sha256': bodySha256,
        'x-aglit-signature-version': 'v1',
        'x-aglit-signature-algorithm': 'RSA-SHA256',
        'x-aglit-request-signature': signature,
      },
      ...(bodyText ? { body: bodyText } : {}),
      signal: controller.signal,
    });
    const parsed: unknown = await response.json().catch(error => {
      if (controller.signal.aborted) throw controller.signal.reason ?? error;
      return {};
    });
    const payload: Record<string, unknown> =
      parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : {};
    if (!response.ok) {
      throw new Error(
        `Managed-device Realtime request failed (${response.status}): ${String(
          payload.message ?? payload.error ?? 'unknown error'
        )}`
      );
    }
    return payload;
  } finally {
    clearTimeout(timeout);
  }
};
