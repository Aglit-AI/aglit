import { randomBytes } from 'node:crypto';
import { createRemoteVoiceChannel } from '@aglit-ai/crypto/remote-voice-channel';
import {
  decryptRemoteSessionPayload,
  encryptRemoteSessionPayload,
} from '@aglit-ai/crypto/remote-session-crypto';

export function requireRemoteVoiceEncryption(
  isRemote: boolean,
  enabled: boolean,
  key?: Buffer | null
): void {
  if (isRemote && (!enabled || !key || key.length !== 32)) {
    throw new Error('End-to-end encryption is required for remote voice');
  }
}

export function createEndpointVoiceChannel(
  key: Buffer,
  requestNonce: string,
  verifiedIdentityFingerprint: string
) {
  const capturedKey = Buffer.from(key);
  return createRemoteVoiceChannel({
    verifiedIdentityFingerprint,
    requestNonce,
    role: 'responder',
    crypto: {
      encrypt: (payload) =>
        encryptRemoteSessionPayload(
          payload,
          capturedKey,
          (size) => new Uint8Array(randomBytes(size))
        ),
      decrypt: (envelope) => decryptRemoteSessionPayload(capturedKey, envelope),
    },
  });
}
