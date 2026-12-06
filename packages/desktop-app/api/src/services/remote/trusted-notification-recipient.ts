import { createHash, createPublicKey } from 'crypto';
import type { RegisteredPushDevice } from '@aglit-ai/types';
import type { FileStorageManager } from '../core/file-storage-manager';
import type { RemoteSessionService } from './remote-session-service';

const NAMESPACE = 'security/notification-recipients';
const keyFor = (email: string, deviceId: string): string =>
  createHash('sha256').update(`${email.trim().toLowerCase()}\0${deviceId}`).digest('hex');

export type TrustedNotificationRecipientInput = {
  userEmail: string;
  remoteSessionId: string;
  pushDeviceId: string;
  pushToken: string;
  encryptionPublicKey: string;
  platform: 'ios' | 'android';
  service: 'apns' | 'fcm';
};
type TrustedNotificationRecipient = TrustedNotificationRecipientInput & {
  version: 1;
  status: 'active' | 'revoked';
  updatedAt: string;
};

// Call only after the endpoint has verified the signed, encrypted request. The
// principal and session ID come from that verification, never request fields.
export async function storeTrustedNotificationRecipient(
  storage: FileStorageManager,
  input: TrustedNotificationRecipientInput
): Promise<void> {
  const publicKey = createPublicKey({
    key: Buffer.from(input.encryptionPublicKey, 'base64'), format: 'der', type: 'spki',
  });
  if (publicKey.asymmetricKeyType !== 'ec' ||
      publicKey.asymmetricKeyDetails?.namedCurve !== 'prime256v1') {
    throw new Error('Notification encryption requires a P-256 key');
  }
  if ((input.platform === 'ios' && input.service !== 'apns') ||
      (input.platform === 'android' && input.service !== 'fcm')) {
    throw new Error('Notification platform and service do not match');
  }
  const userEmail = input.userEmail.trim().toLowerCase();
  if (!userEmail || !input.pushDeviceId || !input.pushToken || !input.remoteSessionId) {
    throw new Error('Notification recipient binding is incomplete');
  }
  await storage.put(NAMESPACE, keyFor(userEmail, input.pushDeviceId), {
    ...input, userEmail, version: 1, status: 'active', updatedAt: new Date().toISOString(),
  } satisfies TrustedNotificationRecipient);
}

export async function revokeTrustedNotificationRecipient(
  storage: FileStorageManager,
  userEmail: string,
  pushDeviceId: string
): Promise<void> {
  const key = keyFor(userEmail, pushDeviceId);
  const existing = await storage.get<TrustedNotificationRecipient>(NAMESPACE, key);
  if (existing) await storage.put(NAMESPACE, key, {
    ...existing, status: 'revoked', updatedAt: new Date().toISOString(),
  });
}

export async function resolveTrustedNotificationRecipient(
  storage: FileStorageManager,
  remoteSessions: RemoteSessionService,
  relayDevice: RegisteredPushDevice,
  allowedEmails: readonly string[],
  excludeRequester?: SignInRequester
): Promise<RegisteredPushDevice | null> {
  const userEmail = relayDevice.userEmail?.trim().toLowerCase();
  if (!userEmail || !allowedEmails.some(email => email.trim().toLowerCase() === userEmail)) {
    return null;
  }
  const trusted = await storage.get<TrustedNotificationRecipient>(
    NAMESPACE, keyFor(userEmail, relayDevice.deviceId)
  );
  if (!trusted || trusted.version !== 1 || trusted.status !== 'active' ||
      trusted.userEmail !== userEmail || trusted.pushDeviceId !== relayDevice.deviceId ||
      trusted.pushToken !== relayDevice.pushToken || trusted.platform !== relayDevice.platform ||
      trusted.service !== relayDevice.service) return null;
  // A revoked or expired remote session cannot leave behind an authorized push key.
  const summary = await remoteSessions.getSummary({ userEmail, refreshFromStorage: true });
  const session = summary.sessions.find(entry => entry.sessionId === trusted.remoteSessionId);
  if (!session || session.status !== 'active' || !session.signingPublicKey ||
      !session.encryptionPublicKey || session.userEmail.trim().toLowerCase() !== userEmail ||
      (session.expiresAt && (!Number.isFinite(Date.parse(session.expiresAt)) ||
        Date.parse(session.expiresAt) <= Date.now()))) return null;
  // A sign-in code never goes to the device that is asking for it.
  if (excludeRequester && isSignInRequester(remoteSessions, session, relayDevice, excludeRequester)) return null;
  return { ...relayDevice, encryptionPublicKey: trusted.encryptionPublicKey };
}

/** The client asking to sign in, as its pending challenge recorded it. */
export type SignInRequester = {
  deviceFingerprint: string;
  clientInstanceId?: string | null;
  ipAddress?: string | null;
  tailnetAddress?: string | null;
};

// Tailscale gives each device its own address, so a match there is the same device.
// Public addresses are shared behind NAT and are never compared.
const tailnetAddress = (value?: string | null): string | null => {
  const address = value?.trim().toLowerCase().replace(/^::ffff:/, '') ?? '';
  const v4 = /^100\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(address);
  if (v4 && Number(v4[1]) >= 64 && Number(v4[1]) <= 127) return address;
  return address.startsWith('fd7a:115c:a1e0:') ? address : null;
};

/** The requesting device can be another client on the same phone, such as the
 * app's embedded Console: it shares the app's client instance ID but sends a
 * different user agent, so its fingerprint alone differs from the app's session. */
function isSignInRequester(
  remoteSessions: Pick<RemoteSessionService, 'computeDeviceFingerprint'>,
  session: { userEmail: string; deviceFingerprint: string; userAgent?: string | null; ipAddress?: string | null },
  relayDevice: RegisteredPushDevice,
  requester: SignInRequester
): boolean {
  if (session.deviceFingerprint === requester.deviceFingerprint ||
      relayDevice.deviceFingerprint === requester.deviceFingerprint) return true;
  const clientInstanceId = requester.clientInstanceId?.trim();
  if (clientInstanceId && remoteSessions.computeDeviceFingerprint(
    session.userEmail, session.userAgent, clientInstanceId) === session.deviceFingerprint) return true;
  const sessionAddress = tailnetAddress(session.ipAddress);
  return !!sessionAddress && [requester.tailnetAddress, requester.ipAddress]
    .some(address => tailnetAddress(address) === sessionAddress);
}
