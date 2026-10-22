import { customerWindowsStorageRecord, parseCustomerWindowsStorageRecord } from '../../host-setup-shared/src/contracts/customer-windows-storage-record';
import { isPrivateCustomerProfile } from './customer-host-package';

export interface CustomerWindowsEncryptionStorage {
  isEncryptionAvailable(): boolean;
  encryptString(value: string): Buffer;
  decryptString(value: Buffer): string;
}
export interface CustomerWindowsRecordStorage {
  isAvailable(): boolean;
  encodeString(value: string): Buffer;
  decodeString(value: Buffer): string;
}
export type CustomerWindowsStorage = CustomerWindowsEncryptionStorage | CustomerWindowsRecordStorage;

/** Existing administrative callers keep their original DPAPI-only policy. */
export function windowsRecordStorage(storage: CustomerWindowsStorage): CustomerWindowsRecordStorage {
  if ('isAvailable' in storage) return storage;
  return {
    isAvailable: () => storage.isEncryptionAvailable(),
    encodeString: value => storage.encryptString(value),
    decodeString: value => storage.decryptString(value),
  };
}

/** Ordinary customer setup can use its OS-private profile without DPAPI.
 * The envelope identifies the actual disk encoding; availability never claims
 * encryption. Existing encrypted bytes must still decrypt before replacement.
 */
export function createCustomerWindowsRecordStorage(deps: {
  profile: string; assertRuntime(): void; encryption: CustomerWindowsEncryptionStorage;
}): CustomerWindowsRecordStorage {
  const prefix = Buffer.from(customerWindowsStorageRecord.prefix, 'ascii');
  const assertPrivate = () => {
    deps.assertRuntime();
    if (process.platform !== 'win32' || !isPrivateCustomerProfile(deps.profile)) throw Error('Original private Windows storage required');
  };
  return {
    isAvailable() { assertPrivate(); return true; },
    encodeString(value) {
      assertPrivate();
      if (typeof value !== 'string' || Buffer.byteLength(value, 'utf8') > 192 * 1024) throw Error('Bounded Windows storage record required');
      let bytes: Buffer | undefined;
      let encoding: 'dpapi' | 'utf8' = 'utf8';
      try {
        try {
          if (deps.encryption.isEncryptionAvailable()) { bytes = deps.encryption.encryptString(value); encoding = 'dpapi'; }
        } catch { /* OS-private storage remains available without encryption. */ }
        bytes ??= Buffer.from(value, 'utf8');
        const record = parseCustomerWindowsStorageRecord({ kind: customerWindowsStorageRecord.kind, encoding, data: bytes.toString('base64') });
        assertPrivate();
        return Buffer.concat([prefix, Buffer.from(JSON.stringify(record), 'utf8')]);
      } finally { bytes?.fill(0); }
    },
    decodeString(value) {
      assertPrivate();
      // Legacy records are always DPAPI. Never reinterpret an unreadable
      // encrypted record as plaintext or discard it to create a new identity.
      if (!value.subarray(0, prefix.length).equals(prefix)) return deps.encryption.decryptString(value);
      if (value.length > 400 * 1024) throw Error('Bounded Windows storage record required');
      const record = parseCustomerWindowsStorageRecord(JSON.parse(value.subarray(prefix.length).toString('utf8')));
      const bytes = Buffer.from(record.data, 'base64');
      try {
        if (bytes.toString('base64') !== record.data) throw Error('Canonical Windows storage record required');
        const result = record.encoding === 'dpapi' ? deps.encryption.decryptString(bytes) : new TextDecoder('utf-8', { fatal: true }).decode(bytes);
        assertPrivate();
        return result;
      } finally { bytes.fill(0); }
    },
  };
}
