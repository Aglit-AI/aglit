import {
  generateNonce,
  prepareEncryptedRemoteSessionRequest,
  readRemoteSessionJsonResponse,
  signRaw,
} from '@aglit-ai/public-api-client/mobile-remote-session-client';
import { RuntimeApiEndpoint, createRuntimeApiClient } from '@aglit-ai/types';
import * as ExpoCrypto from 'expo-crypto';
import type { RegisteredMobileNotificationRecipient } from './mobilePushRegistration';

type Provider = Parameters<typeof prepareEncryptedRemoteSessionRequest>[1];
type VerifiedSession = {
  sessionId: string;
  sessionToken: string;
  serverPublicKey?: string;
  verifiedAccountId?: string;
  verifiedIdentityFingerprint?: string;
};
type EnrollmentContext = {
  action: 'enroll' | 'revoke';
  recipient: RegisteredMobileNotificationRecipient;
  deviceId: string;
  session: VerifiedSession;
  runtimeBaseUrl: string;
  signing: Provider['signing'];
  encryption: Provider['encryption'];
  bearerToken?: string | null;
  headers: Record<string, string>;
  isCurrent(): boolean;
  signal?: AbortSignal;
};

// Enrollment and revocation for one installation/endpoint run in order. A sign-out
// revocation cannot be overtaken by an earlier in-flight enrollment response.
const operations = new Map<string, Promise<void>>();
export function updateMobileNotificationRecipient(input: EnrollmentContext): Promise<void> {
  const key = `${input.recipient.userEmail}\0${input.deviceId}\0${input.recipient.pushDeviceId}`;
  const previous = operations.get(key) ?? Promise.resolve();
  const operation = previous.catch(() => {}).then(async () => {
    const { session, recipient } = input;
    if (!input.isCurrent()) return;
    if (!session.sessionToken || !session.serverPublicKey ||
        session.verifiedAccountId !== recipient.userEmail ||
        !/^[0-9a-f]{64}$/.test(session.verifiedIdentityFingerprint ?? '')) {
      throw new Error('Verified account-bound remote session required for notification enrollment');
    }
    const client = createRuntimeApiClient({ baseUrl: input.runtimeBaseUrl, context: 'remote' });
    const url = client.url(RuntimeApiEndpoint.UPDATE_NOTIFICATION_RECIPIENT, {}, {
      query: { deviceId: input.deviceId },
    });
    const body = input.action === 'revoke'
      ? { action: 'revoke', pushDeviceId: recipient.pushDeviceId }
      : {
          action: 'enroll',
          pushDeviceId: recipient.pushDeviceId,
          pushToken: recipient.pushToken,
          encryptionPublicKey: recipient.encryptionPublicKey,
          platform: recipient.platform,
          service: recipient.service,
        };
    const prepared = prepareEncryptedRemoteSessionRequest(body, {
      requestContext: { method: 'POST', path: url },
      signing: input.signing,
      encryption: { ...input.encryption, serverPublicKeyBase64: session.serverPublicKey },
      remoteSessionToken: session.sessionToken,
      bearerToken: input.bearerToken,
      headers: input.headers,
      randomBytes: ExpoCrypto.getRandomBytes,
      generateNonce,
      signRequest: ({ privateKeyBase64, dataToSign, algorithm }) =>
        signRaw(privateKeyBase64, dataToSign, algorithm),
      getCachedAesKey: () => null,
    });
    if (!input.isCurrent()) return;
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...prepared.headers },
      body: JSON.stringify(prepared.jsonBody),
      signal: input.signal,
    });
    const result = await readRemoteSessionJsonResponse<{ success?: boolean }>(
      response, prepared.decryptResponse
    );
    if (!response.ok || result.success !== true) {
      throw new Error(`Notification recipient update failed (${response.status})`);
    }
  });
  operations.set(key, operation);
  void operation.finally(() => {
    if (operations.get(key) === operation) operations.delete(key);
  }).catch(() => {});
  return operation;
}
