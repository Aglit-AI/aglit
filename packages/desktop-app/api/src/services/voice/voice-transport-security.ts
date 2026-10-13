import { randomBytes } from 'node:crypto';
import {
  decryptRemoteSessionPayload,
  encryptRemoteSessionPayload,
  isRemoteSessionEncryptedPayload,
} from '@aglit-ai/crypto/remote-session-crypto';

export function requireRemoteVoiceEncryption(isRemote: boolean, enabled: boolean, key?: Buffer | null): void {
  if (isRemote && (!enabled || !key || key.length !== 32)) {
    throw new Error('End-to-end encryption is required for remote voice');
  }
}

export function decodeVoiceJson(text: string, enabled: boolean, key: Buffer | null): unknown {
  const payload: unknown = JSON.parse(text);
  if (!enabled) return payload;
  if (!key || !isRemoteSessionEncryptedPayload(payload)) {
    throw new Error('Encrypted voice message required');
  }
  return decryptRemoteSessionPayload(key, payload);
}

export function encodeVoiceJson(payload: unknown, enabled: boolean, key: Buffer | null): string {
  if (!enabled) return JSON.stringify(payload);
  if (!key) throw new Error('Voice encryption key unavailable');
  return JSON.stringify(encryptRemoteSessionPayload(payload, key, size => new Uint8Array(randomBytes(size))));
}
