import { generateKeyPair } from '@aglit-ai/crypto/request-signing';
import { generateEncryptionKeyPair } from '@aglit-ai/crypto/browser-remote-session-encryption';

export type BrowserEnrollmentKeys = {
  id: string; account: string; clientInstanceId: string;
  signing: { privateKey: CryptoKey; publicKeyBase64: string; algorithm: 'Ed25519' | 'RSA-SHA256' };
  encryption: { privateKey: CryptoKey; publicKeyBase64: string };
};
const identity = (account: string, clientInstanceId: string) => JSON.stringify([account.trim().toLowerCase(), clientInstanceId]);
const open = () => new Promise<IDBDatabase>((resolve, reject) => {
  const request = indexedDB.open('aglit-browser-enrollment-keys', 1);
  request.onupgradeneeded = () => request.result.createObjectStore('clients', { keyPath: 'id' });
  request.onerror = () => reject(request.error);
  request.onsuccess = () => resolve(request.result);
});
export async function readBrowserEnrollmentKeys(account: string, clientInstanceId: string): Promise<BrowserEnrollmentKeys | null> {
  const db = await open();
  try {
    return await new Promise((resolve, reject) => {
      const request = db.transaction('clients').objectStore('clients').get(identity(account, clientInstanceId));
      request.onerror = () => reject(request.error);
      request.onsuccess = () => resolve(request.result ?? null);
    });
  } finally { db.close(); }
}
/** Account/client identity, separate from per-computer AES sessions. Keys remain
 * non-extractable CryptoKeys in this browser; they never enter localStorage or a relay. */
export async function getOrCreateRemoteEnrollmentKeys(account: string, clientInstanceId: string): Promise<BrowserEnrollmentKeys> {
  const existing = await readBrowserEnrollmentKeys(account, clientInstanceId);
  if (existing) return existing;
  const [signing, encryption] = await Promise.all([generateKeyPair(false), generateEncryptionKeyPair()]);
  const record: BrowserEnrollmentKeys = { id: identity(account, clientInstanceId), account: account.trim().toLowerCase(), clientInstanceId,
    signing: { privateKey: signing.privateKey, publicKeyBase64: signing.publicKeyBase64, algorithm: signing.algorithm }, encryption };
  const db = await open();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction('clients', 'readwrite');
      transaction.objectStore('clients').add(record);
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(transaction.error);
      transaction.onerror = () => reject(transaction.error);
    });
    return record;
  } catch (error) {
    // Concurrent tabs must adopt the first persisted identity, never replace it.
    const winner = await readBrowserEnrollmentKeys(account, clientInstanceId);
    if (winner) return winner;
    throw error;
  } finally { db.close(); }
}

/** Explicit account sign-out removes only the keys for the signed-out client. */
export async function deleteBrowserEnrollmentKeys(account: string, clientInstanceId: string): Promise<void> {
  const db = await open();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction('clients', 'readwrite');
      transaction.objectStore('clients').delete(identity(account, clientInstanceId));
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(transaction.error);
      transaction.onerror = () => reject(transaction.error);
    });
  } finally { db.close(); }
}
