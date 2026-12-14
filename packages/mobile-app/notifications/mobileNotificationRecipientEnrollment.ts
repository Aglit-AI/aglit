import {
  generateNonce,
  prepareEncryptedRemoteSessionRequest,
  readRemoteSessionJsonResponse,
} from '@aglit-ai/public-api-client/mobile-remote-session-client';
import { sessionKeyReader, signRaw } from '../utils/mobileSessionCrypto';
import { RuntimeApiEndpoint, createRuntimeApiClient } from '@aglit-ai/types';
import * as ExpoCrypto from 'expo-crypto';
import type { RegisteredMobileNotificationRecipient } from './mobilePushRegistration';
import { logPushDiagnostic } from './mobilePushRegistration';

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
  diagnosticContext?: { apiBaseUrl: string; appVersion: string };
};

export class NotificationRecipientUpdateError extends Error {
  constructor(
    message: string,
    readonly status: number | null,
    readonly retryable: boolean
  ) {
    super(message);
    this.name = 'NotificationRecipientUpdateError';
  }
}

// Enrollment and revocation for one installation/endpoint run in order. A sign-out
// revocation cannot be overtaken by an earlier in-flight enrollment response.
const operations = new Map<string, Promise<void>>();
export function updateMobileNotificationRecipient(input: EnrollmentContext): Promise<void> {
  const key = `${input.recipient.userEmail}\0${input.deviceId}\0${input.recipient.pushDeviceId}`;
  const previous = operations.get(key) ?? Promise.resolve();
  const operation = previous.catch(() => {}).then(async () => {
    let stage = 'session_validation';
    const startedAt = Date.now();
    const receipt = (outcome: string, status: number | null = null) => {
      const data = {
        action: input.action, stage, outcome, status, elapsedMs: Date.now() - startedAt,
      };
      console.info('[NotificationEnrollment]', data);
      if (input.diagnosticContext) {
        void logPushDiagnostic(input.diagnosticContext, `enrollment_${stage}`, data);
      }
    };
    try {
      const { session, recipient } = input;
      if (!input.isCurrent()) { receipt('scope_changed'); return; }
      if (!session.sessionToken || !session.serverPublicKey ||
          session.verifiedAccountId !== recipient.userEmail ||
          !/^[0-9a-f]{64}$/.test(session.verifiedIdentityFingerprint ?? '')) {
        throw new NotificationRecipientUpdateError(
          'Verified account-bound remote session required for notification enrollment', null, false
        );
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
      stage = 'request_preparation';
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
        getCachedAesKey: sessionKeyReader(input.encryption?.privateKeyBase64, session.serverPublicKey),
      });
      if (!input.isCurrent()) { receipt('scope_changed'); return; }
      stage = 'transport';
      receipt('request_started');
      let response: Response;
      try {
        response = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...prepared.headers },
          body: JSON.stringify(prepared.jsonBody),
          signal: input.signal,
        });
      } catch (error) {
        throw new NotificationRecipientUpdateError(
          'Notification recipient transport unavailable', null,
          error instanceof TypeError ||
            (error instanceof Error && ['AbortError', 'TimeoutError'].includes(error.name))
        );
      }
      stage = 'http_response';
      receipt('response_received', response.status);
      if (!response.ok) {
        throw new NotificationRecipientUpdateError(
          `Notification recipient update failed (${response.status})`, response.status,
          response.status === 408 || response.status >= 500
        );
      }
      try {
        stage = 'response_authentication';
        const result = await readRemoteSessionJsonResponse<{ success?: boolean }>(
          response, prepared.decryptResponse
        );
        if (result.success !== true) throw new Error('Recipient update was not confirmed');
      } catch {
        throw new NotificationRecipientUpdateError(
          'Notification recipient response could not be authenticated', response.status, false
        );
      }
      receipt('confirmed', response.status);
    } catch (error) {
      receipt(error instanceof NotificationRecipientUpdateError && error.retryable
        ? 'retryable_failure' : 'terminal_failure',
      error instanceof NotificationRecipientUpdateError ? error.status : null);
      throw error;
    }
  });
  operations.set(key, operation);
  void operation.finally(() => {
    if (operations.get(key) === operation) operations.delete(key);
  }).catch(() => {});
  return operation;
}
