/** Authenticated inner records shared by HTTP, SSE, voice and sealed device channels.
 * These records MUST be inside authenticated encryption. Routing headers are not proof.
 */
export type RemoteChannelKind = 'http' | 'voice' | 'managed-device';
export type RemoteChannelDirection = 'request' | 'response';
export type RemoteFrameBinding = {
  channel: RemoteChannelKind;
  direction: RemoteChannelDirection;
  requestNonce: string;
  httpStatus?: number;
};
export type RemoteChannelFrame<T = unknown> = RemoteFrameBinding & {
  _aglitFrame: 2;
  sequence: number;
  done: boolean;
  payload?: T;
};
const fail = (): never => {
  throw new Error('Remote channel authentication failed');
};
const checkBinding = (binding: RemoteFrameBinding): void => {
  if (
    !['http', 'voice', 'managed-device'].includes(binding.channel) ||
    !['request', 'response'].includes(binding.direction) ||
    !/^[A-Za-z0-9+/_=-]{16,128}$/.test(binding.requestNonce) ||
    (binding.channel === 'http'
      ? !Number.isInteger(binding.httpStatus) ||
        binding.httpStatus! < 100 ||
        binding.httpStatus! > 599
      : binding.httpStatus !== undefined)
  )
    fail();
};

export function createRemoteFrameEncoder(binding: RemoteFrameBinding) {
  checkBinding(binding);
  const bound = {
    channel: binding.channel,
    direction: binding.direction,
    requestNonce: binding.requestNonce,
    ...(binding.channel === 'http' ? { httpStatus: binding.httpStatus } : {}),
  };
  let sequence = 0;
  let closed = false;
  const record = (payload: unknown, done: boolean): RemoteChannelFrame => {
    if (closed || !Number.isSafeInteger(sequence)) fail();
    const frame = {
      _aglitFrame: 2 as const,
      ...bound,
      sequence: sequence++,
      done,
      ...(done ? {} : { payload: payload ?? null }),
    };
    closed = done;
    return frame;
  };
  return {
    encode: (payload: unknown) => record(payload, false),
    close: () => record(undefined, true),
  };
}

export function createRemoteFrameDecoder(binding: RemoteFrameBinding) {
  checkBinding(binding);
  const bound = {
    channel: binding.channel,
    direction: binding.direction,
    requestNonce: binding.requestNonce,
    ...(binding.channel === 'http' ? { httpStatus: binding.httpStatus } : {}),
  };
  let sequence = 0;
  let closed = false;
  let failed = false;
  return {
    accept(value: unknown): { done: boolean; payload?: unknown } {
      const frame = value as Partial<RemoteChannelFrame> | null;
      if (failed) return fail();
      if (
        closed ||
        !frame ||
        frame._aglitFrame !== 2 ||
        frame.channel !== bound.channel ||
        frame.direction !== bound.direction ||
        frame.requestNonce !== bound.requestNonce ||
        frame.httpStatus !== bound.httpStatus ||
        frame.sequence !== sequence ||
        !Number.isSafeInteger(frame.sequence) ||
        typeof frame.done !== 'boolean' ||
        (frame.done
          ? Object.prototype.hasOwnProperty.call(frame, 'payload')
          : !Object.prototype.hasOwnProperty.call(frame, 'payload'))
      ) {
        failed = true;
        return fail();
      }
      sequence++;
      closed = frame.done;
      return frame.done ? { done: true } : { done: false, payload: frame.payload };
    },
    assertComplete(): void {
      if (failed) fail();
      if (!closed) {
        failed = true;
        // Still reject truncation. A missing close after a transport shutdown is
        // distinct from an invalid authenticated frame; stream clients reconnect.
        throw Object.assign(new Error('Remote channel authentication failed: missing authenticated close'), {
          code: 'REMOTE_CHANNEL_INCOMPLETE',
        });
      }
    },
  };
}

export function bindRemoteResponse(
  payload: unknown,
  requestNonce: string,
  httpStatus = 200
): RemoteChannelFrame {
  return createRemoteFrameEncoder({
    channel: 'http',
    direction: 'response',
    requestNonce,
    httpStatus,
  }).encode(payload);
}
export function unwrapRemoteResponse<T = unknown>(
  value: unknown,
  requestNonce: string,
  httpStatus = 200
): T {
  const result = createRemoteFrameDecoder({
    channel: 'http',
    direction: 'response',
    requestNonce,
    httpStatus,
  }).accept(value);
  if (result.done) return fail();
  return result.payload as T;
}

export type RemoteChannelCrypto<Envelope> = {
  encrypt: (record: RemoteChannelFrame) => Envelope | Promise<Envelope>;
  decrypt: (envelope: Envelope) => unknown | Promise<unknown>;
};
/** The caller supplies a verified identity and an immutable key/provider snapshot.
 * Native providers may keep all key material outside JavaScript and accept opaque handles.
 * A protocol or AEAD failure closes the entire channel; there is no plaintext repair path.
 */
export function createAuthenticatedRemoteChannel<Envelope>(options: {
  verifiedIdentityFingerprint: string;
  channel: RemoteChannelKind;
  requestNonce: string;
  role: 'initiator' | 'responder';
  httpStatus?: number;
  crypto: RemoteChannelCrypto<Envelope>;
}) {
  if (
    !/^[0-9a-f]{64}$/.test(options.verifiedIdentityFingerprint) ||
    !['initiator', 'responder'].includes(options.role)
  )
    fail();
  const outgoing = options.role === 'initiator' ? 'request' : 'response';
  const incoming = options.role === 'initiator' ? 'response' : 'request';
  const encoder = createRemoteFrameEncoder({ ...options, direction: outgoing });
  const decoder = createRemoteFrameDecoder({ ...options, direction: incoming });
  const { encrypt, decrypt } = options.crypto;
  let failed = false;
  let sending = Promise.resolve();
  let receiving = Promise.resolve();
  const serialize = <T>(direction: 'send' | 'receive', operation: () => Promise<T>): Promise<T> => {
    const previous = direction === 'send' ? sending : receiving;
    const pending = previous.then(async () => {
      if (failed) return fail();
      try {
        return await operation();
      } catch (error) {
        failed = true;
        throw error;
      }
    });
    if (direction === 'send')
      sending = pending.then(
        () => {},
        () => {}
      );
    else
      receiving = pending.then(
        () => {},
        () => {}
      );
    return pending;
  };
  return {
    seal: (payload: unknown) => serialize('send', async () => encrypt(encoder.encode(payload))),
    closeSend: () => serialize('send', async () => encrypt(encoder.close())),
    open: (envelope: Envelope) =>
      serialize('receive', async () => decoder.accept(await decrypt(envelope))),
    assertReceiveComplete(): void {
      if (failed) fail();
      try {
        decoder.assertComplete();
      } catch (error) {
        failed = true;
        throw error;
      }
    },
  };
}
