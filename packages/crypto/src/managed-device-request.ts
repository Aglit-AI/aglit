import { sealManagedDeviceEnvelope } from './sealed-managed-device';
export { sealManagedDeviceEnvelope, openManagedDeviceEnvelope, parseManagedDeviceEnvelope, managedDeviceEncryptedByteCount } from './sealed-managed-device';
export type { ManagedDeviceEnvelope } from './sealed-managed-device';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';

const base64Url = (value: Buffer): string =>
  value.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');

const DEFAULT_MANAGED_DEVICE_REQUEST_TIMEOUT_MS = 25_000;

export const managedDeviceErrorMessage = (payload: Record<string, unknown>): string => {
  const error = payload.error;
  if (error && typeof error === 'object' && !Array.isArray(error)) {
    const errorRecord = error as Record<string, unknown>;
    const nestedMessage = errorRecord.message;
    if (typeof nestedMessage === 'string' && nestedMessage.trim()) {
      const data = errorRecord.data;
      if (data && typeof data === 'object') {
        try {
          return `${nestedMessage}: ${JSON.stringify(data)}`;
        } catch {
          // Preserve the primary JSON-RPC message if diagnostic data is not serializable.
        }
      }
      return nestedMessage;
    }
  }
  const message = payload.message ?? error;
  return typeof message === 'string' && message.trim() ? message : 'unknown error';
};

export const readManagedDeviceIdentity = (userDataPath: string, deviceId: string) => {
  const keyPath = path.join(userDataPath, 'app-rsa-key.pem');
  if (!fs.existsSync(keyPath)) {
    throw new Error('Managed-device private key is unavailable');
  }
  const privateKey = fs.readFileSync(keyPath, 'utf8');
  const publicKeyDer = crypto.createPublicKey(privateKey).export({ format: 'der', type: 'spki' });
  return {
    deviceId,
    keyFingerprint: crypto.createHash('sha256').update(publicKeyDer).digest('hex'),
    privateKey,
  };
};

/** asset-v1 signs metadata that binds a binary stream digest before forwarding. */
export const createManagedDeviceRequestHeaders = (options: {
  method: 'GET' | 'POST' | 'PUT';
  signedPath: string;
  deviceId: string;
  privateKey: string;
  bodySha256: string;
  signatureVersion?: 'v1' | 'asset-v1';
}): Record<string, string> => {
  const timestamp = new Date().toISOString();
  const nonce = crypto.randomUUID();
  const bodySha256 = options.bodySha256;
  const canonical = [
    `method=${options.method}`,
    `path=${options.signedPath}`,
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
  return {
    'x-aglit-device-id': options.deviceId,
    'x-aglit-request-timestamp': timestamp,
    'x-aglit-request-nonce': nonce,
    'x-aglit-signed-path': options.signedPath,
    'x-aglit-body-sha256': bodySha256,
    'x-aglit-signature-version': options.signatureVersion ?? 'v1',
    'x-aglit-signature-algorithm': 'RSA-SHA256',
    'x-aglit-request-signature': signature,
  };
};

export const signedManagedDeviceRequest = async (options: {
  baseUrl: string;
  targetPublicKey?: string;
  targetDeviceId?: string;
  targetEmployeeId?: string;
  body?: Record<string, unknown>;
  deviceId: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  method: 'GET' | 'POST' | 'PUT';
  path: string;
  privateKey: string;
}): Promise<Record<string, unknown>> => {
  const targetUrl = new URL(options.path, `${options.baseUrl.replace(/\/+$/, '')}/`);
  const signedPath = targetUrl.pathname;
  const employeeRoute = /^\/remote-access\/api\/agents\/([^/]+)\/tools\/execute$/.exec(signedPath);
  const teamRoute = /^\/remote-access\/api\/teams\/([A-Za-z0-9._:-]{1,128})\/enrollment-broadcast$/.exec(signedPath);
  const folderRoute = /^\/remote-access\/api\/folder-sync\/groups\/([a-f0-9-]{36})\/exchange$/.exec(signedPath);
  const pipelineRoute = /^\/remote-access\/api\/pipelines\/native\/(?:authorizations|admissions|cancellations|receipts|logs|cli-acceptance|receipt-ready)$/.test(signedPath);
  if (signedPath.startsWith('/remote-access/api/pipelines/native/') && !pipelineRoute) throw new Error('Unknown native pipeline route');
  if ((employeeRoute || pipelineRoute || teamRoute || folderRoute) && (options.method !== 'POST' || !options.targetPublicKey || !options.targetDeviceId || targetUrl.search || (pipelineRoute && !/^(?:[a-f0-9]{16}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/.test(options.targetDeviceId)) || (pipelineRoute && options.targetEmployeeId !== `pipeline-device:${options.targetDeviceId}` && !/^[A-Za-z0-9_-]{1,128}$/.test(options.targetEmployeeId ?? ''))))
    throw new Error('Employee requests require an enrolled destination encryption key');
  const sealed = employeeRoute || pipelineRoute || teamRoute || folderRoute ? sealManagedDeviceEnvelope(options.body ?? {}, options.targetPublicKey!, {
    sourceDeviceId: options.deviceId, targetDeviceId: options.targetDeviceId!,
    employeeId: folderRoute ? 'folder-sync:'+folderRoute[1] : employeeRoute ? decodeURIComponent(employeeRoute[1]) : teamRoute ? `team:${teamRoute[1]}:${options.targetDeviceId}` : options.targetEmployeeId!, method: 'POST', path: signedPath,
  }) : null;
  const bodyText = options.method === 'GET' ? '' : JSON.stringify(sealed?.envelope ?? options.body ?? {});
  const signatureHeaders = createManagedDeviceRequestHeaders({
    method: options.method,
    signedPath,
    deviceId: options.deviceId,
    privateKey: options.privateKey,
    bodySha256: crypto.createHash('sha256').update(bodyText).digest('hex'),
  });
  const timeoutMs = options.timeoutMs ?? DEFAULT_MANAGED_DEVICE_REQUEST_TIMEOUT_MS;
  const controller = new AbortController();
  const timeout = setTimeout(
    () =>
      controller.abort(new Error(`Managed-device Realtime request timed out after ${timeoutMs}ms`)),
    timeoutMs
  );
  timeout.unref?.();
  try {
    const response = await (options.fetchImpl ?? fetch)(targetUrl, {
      method: options.method,
      redirect: 'error',
      headers: {
        ...(bodyText ? { 'content-type': 'application/json' } : {}),
        ...signatureHeaders,
      },
      ...(bodyText ? { body: bodyText } : {}),
      signal: controller.signal,
    });
    let parsed: unknown = await response.json().catch(error => {
      if (controller.signal.aborted) throw controller.signal.reason ?? error;
      return {};
    });
    if (sealed) {
      // Only generic pre-authentication failures may be plaintext. Never expose their content.
      if (!response.ok && (parsed as { kind?: string })?.kind !== 'aglit-device-e2ee-response')
        throw Object.assign(new Error(`Managed-device transport rejected encrypted request (${response.status})`), {
          status: response.status,
          managedDeviceRequestNotDelivered: response.status === 503,
        });
      parsed = sealed.openResponse(parsed, response.status);
    }
    const payload: Record<string, unknown> =
      parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : {};
    if (!response.ok) {
      throw Object.assign(new Error(
        `Managed-device Realtime request failed (${response.status}): ${managedDeviceErrorMessage(
          payload
        )}`
      ), { status: response.status });
    }
    return payload;
  } finally {
    clearTimeout(timeout);
  }
};
