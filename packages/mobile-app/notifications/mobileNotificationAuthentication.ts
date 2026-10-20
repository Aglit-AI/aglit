import { sha256 } from '@noble/hashes/sha256';
import * as ExpoCrypto from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';
import nacl from 'tweetnacl';
import {
  deriveECDHPublicKeyBase64,
  generateEd25519KeyPair,
  remoteSessionBase64ToBytes,
  remoteSessionBytesToBase64,
} from '@aglit-ai/public-api-client/mobile-remote-session-client';

export type MobileNotificationAuthentication = {
  clientInstanceId: string;
  signing: {
    privateKeyBase64: string;
    publicKeyBase64: string;
    algorithm: 'Ed25519';
  };
  encryption: {
    privateKeyBase64: string;
    publicKeyBase64: string;
  };
};

export type PrepareMobileNotificationAuthenticationInput = {
  accountId: string;
  expectedEncryptionPublicKey: string;
  keyStore?: { getEncryptionKey(): Promise<string | null> };
  isCurrent(): boolean;
};

type StoredAuthentication = {
  version: 1;
  clientInstanceId: string;
  signing: MobileNotificationAuthentication['signing'];
};

const authenticationError = (message: string): Error & { status: number } =>
  Object.assign(new Error(message), { status: 403 });

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ed25519SpkiPrefix = new Uint8Array([
  0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00,
]);

function validateStoredAuthentication(value: unknown): StoredAuthentication {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw authenticationError('Stored notification authentication is invalid');
  }
  const record = value as Partial<StoredAuthentication>;
  const signing = record.signing;
  if (record.version !== 1 || typeof record.clientInstanceId !== 'string' ||
      !uuidPattern.test(record.clientInstanceId) || signing?.algorithm !== 'Ed25519' ||
      typeof signing.privateKeyBase64 !== 'string' || typeof signing.publicKeyBase64 !== 'string') {
    throw authenticationError('Stored notification authentication is invalid');
  }
  try {
    const privateKey = remoteSessionBase64ToBytes(signing.privateKeyBase64);
    const publicKey = remoteSessionBase64ToBytes(signing.publicKeyBase64);
    if (privateKey.length !== 64 || publicKey.length !== 44 ||
        remoteSessionBytesToBase64(privateKey) !== signing.privateKeyBase64 ||
        remoteSessionBytesToBase64(publicKey) !== signing.publicKeyBase64) {
      throw new Error('Invalid signing key encoding');
    }
    const derived = nacl.sign.keyPair.fromSeed(privateKey.slice(0, 32));
    if (!nacl.verify(privateKey, derived.secretKey) ||
        !nacl.verify(publicKey.slice(0, ed25519SpkiPrefix.length), ed25519SpkiPrefix) ||
        !nacl.verify(publicKey.slice(ed25519SpkiPrefix.length), derived.publicKey)) {
      throw new Error('Signing key pair mismatch');
    }
  } catch {
    throw authenticationError('Stored notification signing identity is invalid');
  }
  return {
    version: 1,
    clientInstanceId: record.clientInstanceId,
    signing: { ...signing },
  };
}

// One initializer owns the secure entry at a time. A malformed existing signer
// must not be silently replaced while its remote notification sessions are live.
let authenticationPreparation: Promise<unknown> = Promise.resolve();

/** Keep notification bootstrap sessions independent of the interactive UI signer. */
export function prepareMobileNotificationAuthentication(
  input: PrepareMobileNotificationAuthenticationInput
): Promise<MobileNotificationAuthentication> {
  const prepare = async (): Promise<MobileNotificationAuthentication> => {
    const assertCurrent = () => {
      if (!input.isCurrent()) throw authenticationError('Notification authentication scope changed');
    };
    assertCurrent();
    const accountId = input.accountId.trim().toLowerCase();
    const expectedPublicKey = input.expectedEncryptionPublicKey;
    if (!accountId || !expectedPublicKey || expectedPublicKey !== expectedPublicKey.trim() ||
        !input.keyStore?.getEncryptionKey) {
      throw authenticationError('Notification encryption identity unavailable');
    }

    let privateKeyBase64: string | null;
    try {
      assertCurrent();
      privateKeyBase64 = await input.keyStore.getEncryptionKey();
      assertCurrent();
    } catch {
      assertCurrent();
      throw authenticationError('Notification encryption key unavailable');
    }
    const privateKey = privateKeyBase64?.trim();
    if (!privateKey) throw authenticationError('Notification encryption key unavailable');
    try {
      if (deriveECDHPublicKeyBase64(privateKey) !== expectedPublicKey) {
        throw new Error('Notification encryption key mismatch');
      }
    } catch {
      throw authenticationError('Notification encryption identity mismatch');
    }

    const accountHash = Array.from(sha256(accountId), byte => byte.toString(16).padStart(2, '0')).join('');
    const storageKey = `aglit_notification_auth_v1_${accountHash}`;
    let stored: string | null;
    try {
      assertCurrent();
      stored = await SecureStore.getItemAsync(storageKey);
      assertCurrent();
    } catch {
      assertCurrent();
      throw authenticationError('Notification authentication storage unavailable');
    }

    let authentication: StoredAuthentication;
    if (stored !== null) {
      try {
        if (stored.length > 4096) throw new Error('Invalid authentication entry');
        authentication = validateStoredAuthentication(JSON.parse(stored));
      } catch {
        throw authenticationError('Stored notification authentication is invalid');
      }
    } else {
      assertCurrent();
      authentication = validateStoredAuthentication({
        version: 1,
        clientInstanceId: ExpoCrypto.randomUUID(),
        signing: { ...generateEd25519KeyPair(), algorithm: 'Ed25519' },
      });
      try {
        assertCurrent();
        await SecureStore.setItemAsync(storageKey, JSON.stringify(authentication));
        assertCurrent();
      } catch {
        assertCurrent();
        throw authenticationError('Notification authentication could not be stored');
      }
    }

    assertCurrent();
    return {
      clientInstanceId: authentication.clientInstanceId,
      signing: { ...authentication.signing },
      encryption: { privateKeyBase64: privateKey, publicKeyBase64: expectedPublicKey },
    };
  };
  const result = authenticationPreparation.catch(() => {}).then(prepare);
  authenticationPreparation = result.then(() => undefined, () => undefined);
  return result;
}
