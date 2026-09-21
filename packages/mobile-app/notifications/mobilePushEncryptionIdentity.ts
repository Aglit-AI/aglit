export type NotificationEncryptionKeyStore = {
  storeEncryptionKey(privateKeyBase64: string): Promise<boolean>;
  getEncryptionKey(): Promise<string | null>;
};

export type NotificationEncryptionIdentityResult =
  | { ready: true; publicKeyBase64: string }
  | {
      ready: false;
      reason:
        | 'missing_key_material'
        | 'public_private_key_mismatch'
        | 'native_key_store_unavailable'
        | 'native_key_store_write_failed'
        | 'native_key_store_read_failed'
        | 'native_key_store_key_mismatch';
    };

const normalizeKey = (value: string | null | undefined): string => value?.trim() ?? '';

/**
 * Makes the push registration key and the notification extension key one atomic identity.
 * The backend must never encrypt a notification to a public key whose private half is not
 * immediately readable by the native notification process.
 */
export async function prepareNotificationEncryptionIdentity(input: {
  privateKeyBase64?: string | null;
  publicKeyBase64?: string | null;
  keyStore?: NotificationEncryptionKeyStore;
  derivePublicKeyBase64(privateKeyBase64: string): string;
}): Promise<NotificationEncryptionIdentityResult> {
  const privateKeyBase64 = normalizeKey(input.privateKeyBase64);
  const publicKeyBase64 = normalizeKey(input.publicKeyBase64);
  if (!privateKeyBase64 || !publicKeyBase64) {
    return { ready: false, reason: 'missing_key_material' };
  }

  let derivedPublicKey: string;
  try {
    derivedPublicKey = input.derivePublicKeyBase64(privateKeyBase64);
  } catch {
    return { ready: false, reason: 'public_private_key_mismatch' };
  }
  if (derivedPublicKey !== publicKeyBase64) {
    return { ready: false, reason: 'public_private_key_mismatch' };
  }

  const keyStore = input.keyStore;
  if (!keyStore) {
    return { ready: false, reason: 'native_key_store_unavailable' };
  }

  try {
    const stored = await keyStore.storeEncryptionKey(privateKeyBase64);
    if (!stored) {
      return { ready: false, reason: 'native_key_store_write_failed' };
    }
  } catch {
    return { ready: false, reason: 'native_key_store_write_failed' };
  }

  let storedPrivateKey: string;
  try {
    storedPrivateKey = normalizeKey(await keyStore.getEncryptionKey());
  } catch {
    return { ready: false, reason: 'native_key_store_read_failed' };
  }
  if (!storedPrivateKey) {
    return { ready: false, reason: 'native_key_store_read_failed' };
  }

  try {
    if (input.derivePublicKeyBase64(storedPrivateKey) !== publicKeyBase64) {
      return { ready: false, reason: 'native_key_store_key_mismatch' };
    }
  } catch {
    return { ready: false, reason: 'native_key_store_key_mismatch' };
  }

  return { ready: true, publicKeyBase64 };
}
