import {
  decryptRemoteSessionPayload,
  deriveRemoteSessionAesKeyFromEcdh,
  encryptRemoteSessionPayload,
  remoteSessionBytesToBase64,
  type RemoteSessionEncryptedPayloadEnvelope,
} from '@aglit-ai/crypto/remote-session-crypto';

export type SealedMessage = RemoteSessionEncryptedPayloadEnvelope;

const curve = { name: 'ECDH', namedCurve: 'P-256' };

async function endpointKeys() {
  const pair = await crypto.subtle.generateKey(curve, true, ['deriveBits']);
  const { d } = await crypto.subtle.exportKey('jwk', pair.privateKey);
  if (!d) throw new Error('Private key export is unavailable');
  return {
    privateKeyBase64: d.replace(/-/g, '+').replace(/_/g, '/'),
    publicKeyBase64: remoteSessionBytesToBase64(await crypto.subtle.exportKey('raw', pair.publicKey)),
  };
}

/** Two endpoints in one tab. Each derives the session key from its own private key, as the Console and a computer do. */
export async function openDemoSession() {
  const [browser, computer] = await Promise.all([endpointKeys(), endpointKeys()]);
  const browserKey = deriveRemoteSessionAesKeyFromEcdh({
    privateKeyBase64: browser.privateKeyBase64, serverPublicKeyBase64: computer.publicKeyBase64,
  });
  const computerKey = deriveRemoteSessionAesKeyFromEcdh({
    privateKeyBase64: computer.privateKeyBase64, serverPublicKeyBase64: browser.publicKeyBase64,
  });
  return {
    seal: (text: string): SealedMessage =>
      encryptRemoteSessionPayload({ text }, browserKey, length => crypto.getRandomValues(new Uint8Array(length))),
    /** Returns null when the authentication tag no longer matches the message. */
    open(message: SealedMessage): string | null {
      try {
        return (decryptRemoteSessionPayload(computerKey, message) as { text: string }).text;
      } catch {
        return null;
      }
    },
  };
}

export type DemoSession = Awaited<ReturnType<typeof openDemoSession>>;
