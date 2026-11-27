import { Platform } from 'react-native';
import * as Notifications from 'expo-notifications';
import * as SecureStore from 'expo-secure-store';
import * as ExpoCrypto from 'expo-crypto';
import { sha256 } from '@noble/hashes/sha256';
import { createRuntimeApiClient, RuntimeApiEndpoint } from '@aglit-ai/types';
import {
  generateNonce, prepareEncryptedRemoteSessionRequest, readRemoteSessionJsonResponse, signRaw,
} from '@aglit-ai/public-api-client/mobile-remote-session-client';
import { SharedKeychainModule } from '../config/mobileAppConstants';
import {
  USER_EMAIL_STORAGE_KEY, CLIENT_INSTANCE_STORAGE_KEY, SIGNING_KEYS_STORAGE_KEY,
  ENCRYPTION_KEYS_STORAGE_KEY, PUBLIC_SESSION_ID_STORAGE_KEY, CSRF_TOKEN_STORAGE_KEY,
  REMOTE_SESSION_MAP_STORAGE_KEY,
} from '../config/mobileStorageKeys';
import { resolveRemoteRuntimeBaseUrlForDevice } from '../config/mobileRuntimeConfig';
import { buildMobilePublicAuthHeaders } from '../remote-access/mobilePublicAuthHeaders';
import { bootstrapVerifiedMobileDeviceSession } from '../remote-access/bootstrapVerifiedMobileDeviceSession';
import type { RemoteSessionRecord } from '../remote-access/deviceSessionSelection';
import { readMobileNotificationEnvelope } from './mobileNotificationTrust';
import { readMobileNotificationAction, prepareMobileNotificationChatRequest, wasMobileNotificationReplyAccepted } from './mobileNotificationTarget';
import {
  createAndroidNotificationReplyHandler, registerAndroidNotificationReplyTask,
  type AndroidReplyResponse,
} from './androidNotificationReplyBackground';

const client = createRuntimeApiClient({ baseUrl: resolveRemoteRuntimeBaseUrlForDevice(null), context: 'remote' });
const keys = [USER_EMAIL_STORAGE_KEY, CLIENT_INSTANCE_STORAGE_KEY, SIGNING_KEYS_STORAGE_KEY,
  ENCRYPTION_KEYS_STORAGE_KEY, PUBLIC_SESSION_ID_STORAGE_KEY, CSRF_TOKEN_STORAGE_KEY] as const;
const hex = (value: string) => Array.from(sha256(value), byte => byte.toString(16).padStart(2, '0')).join('');

async function prepareReply(response: AndroidReplyResponse) {
  if (Platform.OS !== 'android' || !SharedKeychainModule?.verifyNotificationPayload) return null;
  const request = response.notification.request as Notifications.NotificationRequest;
  const trigger = request.trigger as { payload?: Record<string, unknown> } | undefined;
  const raw = { ...request.content?.data, ...trigger?.payload };
  const envelope = readMobileNotificationEnvelope(raw.encryptedPayload);
  if (!envelope) return null;
  const encrypted = JSON.stringify(envelope);
  const verified = await SharedKeychainModule.verifyNotificationPayload(encrypted);
  if (!verified) return null;
  const data = JSON.parse(verified);
  const action = readMobileNotificationAction(data, 'reply', response.userText);
  if (action?.kind !== 'reply') return null;
  const auth = envelope.authentication as Record<string, unknown> | undefined;
  const saved = await Promise.all(keys.map(key => SecureStore.getItemAsync(key)));
  const [email, clientInstanceId, storedSigning, storedEncryption, sessionId, csrfToken] = saved;
  const accountId = email?.trim().toLowerCase();
  if (!accountId || !clientInstanceId || !storedSigning || !storedEncryption || !sessionId || !csrfToken ||
      auth?.recipientAccountHash !== hex(accountId) || typeof auth.messageId !== 'string' ||
      typeof auth.expiresAt !== 'number' || auth.sourceDeviceId !== action.target.deviceId) return null;
  const signing = JSON.parse(storedSigning);
  const encryption = JSON.parse(storedEncryption);
  const expiresAt = auth.expiresAt;
  if (!signing.privateKeyBase64 || !signing.publicKeyBase64 ||
      !encryption.privateKeyBase64 || !encryption.publicKeyBase64) return null;
  const headers = buildMobilePublicAuthHeaders({ sessionId, csrfToken });
  const isCurrent = () => Date.now() < expiresAt;
  // Re-read account/key material and native trust immediately before each
  // network boundary. Never restore UI selection, pair a new client, or persist
  // a replacement interactive session from a headless action.
  const assertCurrent = async () => {
    const current = await Promise.all(keys.map(key => SecureStore.getItemAsync(key)));
    if (!isCurrent() || current.some((value, index) => value !== saved[index]) ||
        !await SharedKeychainModule?.verifyNotificationPayload?.(encrypted)) {
      throw new Error('Android notification Reply scope changed');
    }
  };
  const receiptId = hex(JSON.stringify([accountId, action.target.deviceId, auth.messageId, 'reply']));
  return {
    receiptId, expiresAt, sessionId: action.target.sessionId, isCurrent,
    async send({ text }: { text: string; receiptId: string }) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), Math.min(20_000, Math.max(0, expiresAt - Date.now())));
      try {
        await assertCurrent();
        const storedMap = await SecureStore.getItemAsync(REMOTE_SESSION_MAP_STORAGE_KEY);
        const previousSession: RemoteSessionRecord | undefined = storedMap
          ? JSON.parse(storedMap)[action.target.deviceId] : undefined;
        const remoteSession = await bootstrapVerifiedMobileDeviceSession({
          accountId, deviceId: action.target.deviceId, clientInstanceId, signing, encryption,
          headers, previousSession, signal: controller.signal, isCurrent,
          authenticate: async (deviceId, options) => {
            await assertCurrent();
            return fetch(client.url(RuntimeApiEndpoint.AUTHENTICATE, {}, { query: { deviceId } }), {
              method: 'POST', credentials: 'omit', headers: options.headers,
              body: JSON.stringify(options.body), signal: controller.signal,
            });
          },
        });
        const request = prepareMobileNotificationChatRequest(client, { ...action, text });
        const prepared = prepareEncryptedRemoteSessionRequest(request.body, {
          requestContext: { method: 'POST', path: request.url }, signing,
          encryption: { ...encryption, serverPublicKeyBase64: remoteSession.serverPublicKey },
          remoteSessionToken: remoteSession.sessionToken, headers,
          randomBytes: ExpoCrypto.getRandomBytes, generateNonce,
          signRequest: ({ privateKeyBase64, dataToSign, algorithm }) => signRaw(privateKeyBase64, dataToSign, algorithm),
          getCachedAesKey: () => null,
        });
        await assertCurrent();
        if (controller.signal.aborted) throw new Error('Android notification Reply expired');
        const result = await fetch(request.url, {
          method: 'POST', credentials: 'omit', signal: controller.signal,
          headers: { Accept: 'application/json', 'Content-Type': 'application/json', ...prepared.headers },
          body: JSON.stringify(prepared.jsonBody),
        });
        if (!result.ok) throw new Error('Android notification Reply was not accepted');
        const receipt = await readRemoteSessionJsonResponse<Parameters<typeof wasMobileNotificationReplyAccepted>[1]>(
          result, prepared.decryptResponse);
        return wasMobileNotificationReplyAccepted(action, receipt)
          ? { success: true, sessionId: action.target.sessionId } : null;
      } finally { clearTimeout(timeout); }
    },
  };
}

export const handleAndroidNotificationReply = createAndroidNotificationReplyHandler({
  store: SecureStore, prepare: prepareReply,
});

/** Module-scope registration is required for an Android cold/headless launch. */
export async function registerAndroidNotificationReplies(): Promise<boolean> {
  if (Platform.OS !== 'android' || !SharedKeychainModule?.verifyNotificationPayload) return false;
  // Keep this optional native import off older iOS shells and web.
  const tasks = require('expo-task-manager') as typeof import('expo-task-manager');
  // Define the task synchronously before React mounts, including headless runs.
  await registerAndroidNotificationReplyTask({
    platform: Platform.OS, tasks, notifications: Notifications, handleReply: handleAndroidNotificationReply,
  });
  return true;
}
