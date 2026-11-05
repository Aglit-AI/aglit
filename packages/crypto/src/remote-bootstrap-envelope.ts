import {
  isRemoteSessionEncryptedPayload,
  type RemoteSessionEncryptedPayloadEnvelope,
} from './remote-session-crypto';

export type RemoteBootstrapEnvelope = {
  bootstrapVersion: 2;
  serverEncryptionPublicKey: string;
  envelope: RemoteSessionEncryptedPayloadEnvelope;
};

export type RemoteBootstrapBinding = {
  requestNonce: string;
  httpStatus: number;
  path: string;
  deviceId: string;
  authenticatedEmail: string;
  clientEncryptionPublicKey: string;
  clientSigningPublicKey: string;
};

const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

export function isRemoteBootstrapEnvelope(value: unknown): value is RemoteBootstrapEnvelope {
  if (!record(value) || Object.keys(value).length !== 3 ||
      value.bootstrapVersion !== 2 ||
      typeof value.serverEncryptionPublicKey !== 'string' ||
      !value.serverEncryptionPublicKey ||
      !isRemoteSessionEncryptedPayload(value.envelope)) return false;
  return Object.keys(value).every(key =>
    key === 'bootstrapVersion' || key === 'serverEncryptionPublicKey' || key === 'envelope');
}

/** Open the first session response before any credential or device context is adopted. */
export async function openRemoteBootstrapEnvelope<T extends Record<string, unknown>>(
  value: unknown,
  expected: RemoteBootstrapBinding,
  decrypt: (envelope: RemoteSessionEncryptedPayloadEnvelope, serverPublicKey: string) => Promise<unknown> | unknown,
): Promise<T> {
  if (!isRemoteBootstrapEnvelope(value) ||
      !/^[A-Za-z0-9_-]{43}$/.test(expected.requestNonce) ||
      !Number.isInteger(expected.httpStatus) || expected.httpStatus < 200 || expected.httpStatus > 299 ||
      !expected.path.startsWith('/remote-access/') || !expected.deviceId ||
      !expected.authenticatedEmail || !expected.clientEncryptionPublicKey || !expected.clientSigningPublicKey) {
    throw new Error('Encrypted remote bootstrap required');
  }
  const inner = await decrypt(value.envelope, value.serverEncryptionPublicKey);
  if (!record(inner) || Object.keys(inner).length !== 10 ||
      inner.protocol !== 'aglit-remote-bootstrap-v2' ||
      inner.requestNonce !== expected.requestNonce ||
      inner.method !== 'POST' || inner.path !== expected.path ||
      inner.httpStatus !== expected.httpStatus ||
      inner.deviceId !== expected.deviceId ||
      inner.authenticatedEmail !== expected.authenticatedEmail ||
      inner.clientEncryptionPublicKey !== expected.clientEncryptionPublicKey ||
      inner.clientSigningPublicKey !== expected.clientSigningPublicKey ||
      !record(inner.payload) || inner.payload.authenticated !== true ||
      inner.payload.serverEncryptionPublicKey !== value.serverEncryptionPublicKey ||
      inner.payload.authenticatedEmail !== expected.authenticatedEmail ||
      inner.payload.deviceId !== expected.deviceId) {
    throw new Error('Remote bootstrap binding failed');
  }
  return inner.payload as T;
}
