// A small encrypted disk-backed fallback for WKWebViews with unavailable IndexedDB.
// Reuse the restored Keychain identity; never persist a second plaintext/key copy.
const PREFIX = 'aglit:mobile-history:v1:';
const MAX_ENTRIES = 4;
const MAX_BYTES = 128 * 1024;
const MAX_AGE = 7 * 24 * 60 * 60 * 1000;
const CHECKPOINT_INTERVAL = 2_000;
type Record = { id: string; updatedAt: number; iv: string; ciphertext: string };
const encode = (bytes: Uint8Array) =>
  btoa(Array.from(bytes, value => String.fromCharCode(value)).join(''));
const decode = (value: string) => Uint8Array.from(atob(value), char => char.charCodeAt(0));
const storageKey = (account: string) => PREFIX + encodeURIComponent(account);
let keyCache: { account: string; identity: string; key: Promise<CryptoKey> } | null = null;

async function key(account: string): Promise<CryptoKey | null> {
  const win = window as Window & {
    __AGLIT_MOBILE_BRIDGE_READY__?: boolean;
    __AGLIT_RESTORED_ENCRYPTION_KEYS__?: { privateKeyBase64?: string };
  };
  const privateKey = win.__AGLIT_RESTORED_ENCRYPTION_KEYS__?.privateKeyBase64;
  if (!win.__AGLIT_MOBILE_BRIDGE_READY__ || !privateKey || !crypto?.subtle) {
    keyCache = null;
    return null;
  }
  if (keyCache?.account === account && keyCache.identity === privateKey) return keyCache.key;
  const pending = (async () => {
    const material = await crypto.subtle.importKey('raw', decode(privateKey), 'HKDF', false, [
      'deriveKey',
    ]);
    return crypto.subtle.deriveKey(
      {
        name: 'HKDF',
        hash: 'SHA-256',
        salt: new TextEncoder().encode(account),
        info: new TextEncoder().encode('aglit-mobile-history-disk-v1'),
      },
      material,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt']
    );
  })();
  keyCache = { account, identity: privateKey, key: pending };
  try {
    return await pending;
  } catch (error) {
    if (keyCache?.key === pending) keyCache = null;
    throw error;
  }
}

function records(account: string): Record[] {
  const raw = localStorage.getItem(storageKey(account));
  if (!raw || raw.length > MAX_ENTRIES * (MAX_BYTES * 2 + 2048)) return [];
  const parsed: unknown = JSON.parse(raw);
  if (!Array.isArray(parsed)) return [];
  return parsed
    .slice(0, MAX_ENTRIES)
    .filter(
      (record): record is Record =>
        typeof record?.id === 'string' &&
        record.id.length <= 2048 &&
        Number.isFinite(record.updatedAt) &&
        Date.now() - record.updatedAt <= MAX_AGE &&
        typeof record.iv === 'string' &&
        record.iv.length === 16 &&
        typeof record.ciphertext === 'string' &&
        record.ciphertext.length <= (MAX_BYTES + 16) * 2
    );
}

export async function readMobileHistoryDiskCache(
  account: string,
  id: string
): Promise<unknown | null> {
  try {
    const record = records(account).find(record => record.id === id);
    if (!record) return null;
    const cacheKey = await key(account);
    if (!cacheKey) return null;
    const bytes = await crypto.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: decode(record.iv),
        additionalData: new TextEncoder().encode(id),
      },
      cacheKey,
      decode(record.ciphertext)
    );
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return null;
  }
}

export async function writeMobileHistoryDiskCache(
  account: string,
  entries: { id: string; bytes: Uint8Array }[]
): Promise<void> {
  try {
    const cacheKey = await key(account);
    if (!cacheKey) return;
    const next = new Map(records(account).map(record => [record.id, record]));
    let changed = false;
    for (const entry of entries.slice(-MAX_ENTRIES)) {
      if (entry.bytes.byteLength > MAX_BYTES) continue;
      // Token updates arrive every 250ms. Keep a bounded paint hint without
      // synchronously rewriting the full disk cache on every checkpoint.
      const previous = next.get(entry.id);
      if (previous && Date.now() - previous.updatedAt < CHECKPOINT_INTERVAL) continue;
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const ciphertext = await crypto.subtle.encrypt(
        {
          name: 'AES-GCM',
          iv,
          additionalData: new TextEncoder().encode(entry.id),
        },
        cacheKey,
        entry.bytes as Uint8Array<ArrayBuffer>
      );
      next.delete(entry.id);
      next.set(entry.id, {
        id: entry.id,
        updatedAt: Date.now(),
        iv: encode(iv),
        ciphertext: encode(new Uint8Array(ciphertext)),
      });
      changed = true;
    }
    if (!changed) return;
    localStorage.setItem(
      storageKey(account),
      JSON.stringify(
        [...next.values()]
          .reverse()
          .sort((a, b) => b.updatedAt - a.updatedAt)
          .slice(0, MAX_ENTRIES)
      )
    );
  } catch {
    /* Storage failures must never block navigation or the primary cache. */
  }
}

export function deleteMobileHistoryDiskCache(account: string, id: string): void {
  try {
    localStorage.setItem(
      storageKey(account),
      JSON.stringify(records(account).filter(record => record.id !== id))
    );
  } catch {
    /* best effort */
  }
}
