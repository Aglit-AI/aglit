import {
  createAuthenticatedRemoteChannel,
  type RemoteChannelCrypto,
} from './remote-channel-binding';
import {
  remoteSessionBytesToBase64,
  remoteSessionBase64ToBytes,
  type RemoteSessionEncryptedPayloadEnvelope,
} from './remote-session-crypto';

/** Voice is an adapter of the authenticated channel. Audio and JSON share one sequence. */
export function createRemoteVoiceChannel(options: {
  verifiedIdentityFingerprint: string;
  requestNonce: string;
  role: 'initiator' | 'responder';
  crypto: RemoteChannelCrypto<RemoteSessionEncryptedPayloadEnvelope>;
}) {
  const channel = createAuthenticatedRemoteChannel({ ...options, channel: 'voice' });
  const toBinary = (envelope: RemoteSessionEncryptedPayloadEnvelope): Uint8Array => {
    const nonce = remoteSessionBase64ToBytes(envelope.nonce);
    const ciphertext = remoteSessionBase64ToBytes(envelope.ciphertext);
    if (nonce.length !== 12 || ciphertext.length < 17)
      throw new Error('Invalid encrypted voice frame');
    const output = new Uint8Array(nonce.length + ciphertext.length);
    output.set(nonce);
    output.set(ciphertext, nonce.length);
    return output;
  };
  const fromBinary = (bytes: Uint8Array): RemoteSessionEncryptedPayloadEnvelope => {
    if (bytes.length < 29) throw new Error('Invalid encrypted voice frame');
    return {
      _aglitEncrypted: true,
      algorithm: 'AES-256-GCM',
      nonce: remoteSessionBytesToBase64(bytes.subarray(0, 12)),
      ciphertext: remoteSessionBytesToBase64(bytes.subarray(12)),
    };
  };
  let failed = false;
  const guard = async <T>(operation: () => Promise<T>): Promise<T> => {
    if (failed) throw new Error('Voice channel closed');
    try {
      return await operation();
    } catch (error) {
      failed = true;
      throw error;
    }
  };
  return {
    sealJson: (payload: unknown): Promise<string> =>
      guard(async () => JSON.stringify(await channel.seal(payload))),
    sealAudio: (audio: Uint8Array): Promise<Uint8Array> =>
      guard(async () =>
        toBinary(
          await channel.seal({
            _binary: true,
            encoding: 'base64',
            data: remoteSessionBytesToBase64(audio),
          })
        )
      ),
    open: (
      wire: string | Uint8Array
    ): Promise<{ done: boolean; payload?: unknown; audio?: Uint8Array }> =>
      guard(async () => {
        const binary = typeof wire !== 'string';
        const result = await channel.open(binary ? fromBinary(wire) : JSON.parse(wire));
        if (result.done) {
          if (binary) throw new Error('Voice terminal must be a control frame');
          return { done: true };
        }
        if (!binary) {
          if ((result.payload as { _binary?: unknown } | null)?._binary)
            throw new Error('Audio requires a binary frame');
          return { done: false, payload: result.payload };
        }
        const payload = result.payload as {
          _binary?: unknown;
          encoding?: unknown;
          data?: unknown;
        } | null;
        if (
          payload?._binary !== true ||
          payload.encoding !== 'base64' ||
          typeof payload.data !== 'string' ||
          !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(payload.data)
        )
          throw new Error('Invalid voice audio payload');
        return { done: false, audio: remoteSessionBase64ToBytes(payload.data) };
      }),
    closeSend: (): Promise<string> => guard(async () => JSON.stringify(await channel.closeSend())),
    assertReceiveComplete: () => {
      if (failed) throw new Error('Voice channel closed');
      channel.assertReceiveComplete();
    },
  };
}
