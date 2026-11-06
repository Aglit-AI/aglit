import { createRemoteFrameEncoder, createRemoteFrameDecoder } from './remote-channel-binding';
import {
  constants,
  createCipheriv,
  createDecipheriv,
  createHash,
  createPublicKey,
  hkdfSync,
  privateDecrypt,
  publicEncrypt,
  randomBytes,
  randomUUID,
} from 'node:crypto';

/** Authenticated routing metadata only. Application payloads and file manifests are sealed. */
export interface ManagedDeviceEnvelope {
  v: 1;
  kind: 'aglit-device-e2ee';
  sourceDeviceId: string;
  targetDeviceId: string;
  employeeId: string;
  requestId: string;
  method: 'POST' | 'PUT';
  path: string;
  wrappedKey: string;
  iv: string;
  ciphertext: string;
  tag: string;
}
type Route = Pick<
  ManagedDeviceEnvelope,
  'sourceDeviceId' | 'targetDeviceId' | 'employeeId' | 'method' | 'path'
>;
type Packet = { iv: string; ciphertext: string; tag: string };
const FRAME_SIZE = 64 * 1024;
const MAX_BYTES = 1024 * 1024 * 1024;
const fields = [
  'v',
  'kind',
  'sourceDeviceId',
  'targetDeviceId',
  'employeeId',
  'requestId',
  'method',
  'path',
  'wrappedKey',
  'iv',
  'ciphertext',
  'tag',
];
const id = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/;
const encode = (value: Uint8Array) => Buffer.from(value).toString('base64url');
function decode(value: unknown, size?: number): Buffer {
  if (
    typeof value !== 'string' ||
    !/^[A-Za-z0-9_-]*$/.test(value) ||
    value.length > 24 * 1024 * 1024
  )
    throw new Error('Invalid sealed encoding');
  const bytes = Buffer.from(value, 'base64url');
  if (encode(bytes) !== value || (size !== undefined && bytes.length !== size))
    throw new Error('Invalid sealed field');
  return bytes;
}
export function parseManagedDeviceEnvelope(value: unknown): ManagedDeviceEnvelope {
  const e = value as ManagedDeviceEnvelope;
  if (
    !e ||
    typeof e !== 'object' ||
    Array.isArray(e) ||
    Object.keys(e).length !== fields.length ||
    fields.some((f) => !Object.prototype.hasOwnProperty.call(e, f)) ||
    e.v !== 1 ||
    e.kind !== 'aglit-device-e2ee' ||
    !['POST', 'PUT'].includes(e.method) ||
    ![e.sourceDeviceId, e.targetDeviceId, e.employeeId, e.requestId].every(
      (v) => typeof v === 'string' && id.test(v)
    ) ||
    typeof e.path !== 'string' ||
    !e.path.startsWith('/remote-access/api/') ||
    e.path.includes('?') ||
    e.path.includes('#')
  )
    throw new Error('Sealed managed-device request required');
  decode(e.iv, 12);
  decode(e.tag, 16);
  decode(e.ciphertext);
  const wrapped = decode(e.wrappedKey);
  if (wrapped.length < 256 || wrapped.length > 1024) throw new Error('Invalid wrapped key');
  return e;
}
const metadata = (e: Omit<ManagedDeviceEnvelope, keyof Packet | 'wrappedKey'>) =>
  JSON.stringify([
    e.v,
    e.kind,
    e.sourceDeviceId,
    e.targetDeviceId,
    e.employeeId,
    e.requestId,
    e.method,
    e.path,
  ]);
const hash = (value: string) => createHash('sha256').update(value).digest();
const keyFor = (key: Buffer, context: string, purpose: string) =>
  Buffer.from(hkdfSync('sha256', key, hash(context), `aglit-device-e2ee/v1/${purpose}`, 32));
function encrypt(key: Buffer, aad: string, value: Buffer): Packet {
  const iv = randomBytes(12),
    cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(aad));
  const ciphertext = Buffer.concat([cipher.update(value), cipher.final()]);
  return { iv: encode(iv), ciphertext: encode(ciphertext), tag: encode(cipher.getAuthTag()) };
}
function decrypt(key: Buffer, aad: string, packet: Packet): Buffer {
  const cipher = createDecipheriv('aes-256-gcm', key, decode(packet.iv, 12));
  cipher.setAAD(Buffer.from(aad));
  cipher.setAuthTag(decode(packet.tag, 16));
  return Buffer.concat([cipher.update(decode(packet.ciphertext)), cipher.final()]);
}
const wireContext = (e: ManagedDeviceEnvelope) =>
  JSON.stringify([metadata(e), e.wrappedKey, e.iv, e.ciphertext, e.tag]);
const checkCount = (bytes: number) => {
  if (!Number.isSafeInteger(bytes) || bytes < 0 || bytes > MAX_BYTES)
    throw new Error('Invalid sealed file length');
};
export const managedDeviceEncryptedByteCount = (bytes: number): number => {
  checkCount(bytes);
  return bytes + (Math.ceil(bytes / FRAME_SIZE) + 1) * 20;
};
function frameNonce(index: number) {
  const iv = Buffer.alloc(12);
  iv.writeBigUInt64BE(BigInt(index), 4);
  return iv;
}
function sealFrame(key: Buffer, context: string, index: number, plain: Buffer) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(plain.length);
  const cipher = createCipheriv('aes-256-gcm', key, frameNonce(index));
  cipher.setAAD(Buffer.from(JSON.stringify([context, index, plain.length])));
  return Buffer.concat([length, cipher.update(plain), cipher.final(), cipher.getAuthTag()]);
}
async function* encryptStream(
  source: AsyncIterable<Uint8Array>,
  key: Buffer,
  context: string,
  bytes: number
): AsyncGenerator<Buffer> {
  checkCount(bytes);
  let pending = Buffer.alloc(0),
    total = 0,
    index = 0;
  for await (const chunk of source) {
    total += chunk.length;
    if (total > bytes) throw new Error('Sealed file exceeds declared length');
    pending = Buffer.concat([pending, chunk]);
    while (pending.length >= FRAME_SIZE) {
      yield sealFrame(key, context, index++, pending.subarray(0, FRAME_SIZE));
      pending = pending.subarray(FRAME_SIZE);
    }
  }
  if (total !== bytes) throw new Error('Sealed file length mismatch');
  if (pending.length) yield sealFrame(key, context, index++, pending);
  yield sealFrame(key, context, index, Buffer.alloc(0));
}
async function* decryptStream(
  source: AsyncIterable<Uint8Array>,
  key: Buffer,
  context: string,
  bytes: number
): AsyncGenerator<Buffer> {
  checkCount(bytes);
  let pending = Buffer.alloc(0),
    total = 0,
    index = 0,
    ended = false;
  for await (const chunk of source) {
    if (ended && chunk.length) throw new Error('Trailing sealed file data');
    pending = Buffer.concat([pending, chunk]);
    while (pending.length >= 4) {
      const length = pending.readUInt32BE(0);
      if (
        ended ||
        length > FRAME_SIZE ||
        total + length > bytes ||
        (length > 0 && length !== Math.min(FRAME_SIZE, bytes - total))
      )
        throw new Error('Invalid sealed file frame');
      if (pending.length < length + 20) break;
      const decipher = createDecipheriv('aes-256-gcm', key, frameNonce(index));
      decipher.setAAD(Buffer.from(JSON.stringify([context, index, length])));
      decipher.setAuthTag(pending.subarray(length + 4, length + 20));
      const plain = Buffer.concat([
        decipher.update(pending.subarray(4, length + 4)),
        decipher.final(),
      ]);
      pending = pending.subarray(length + 20);
      index++;
      total += length;
      if (!length) {
        ended = true;
        if (total !== bytes || pending.length) throw new Error('Invalid sealed file termination');
      } else yield plain;
    }
  }
  if (!ended || pending.length || total !== bytes) throw new Error('Truncated sealed file');
}
export function sealManagedDeviceEnvelope(payload: unknown, targetPublicKey: string, route: Route) {
  const publicKey = createPublicKey(targetPublicKey);
  if (
    publicKey.asymmetricKeyType !== 'rsa' ||
    (publicKey.asymmetricKeyDetails?.modulusLength ?? 0) < 2048
  )
    throw new Error('Enrolled RSA destination key required');
  const header = {
    v: 1 as const,
    kind: 'aglit-device-e2ee' as const,
    ...route,
    requestId: randomUUID(),
  };
  const context = metadata(header),
    key = randomBytes(32);
  const requestFrame = createRemoteFrameEncoder({
    channel: 'managed-device',
    direction: 'request',
    requestNonce: header.requestId,
  }).encode(payload);
  const responseFrames = createRemoteFrameDecoder({
    channel: 'managed-device',
    direction: 'response',
    requestNonce: header.requestId,
  });
  const wrappedKey = encode(
    publicEncrypt(
      {
        key: publicKey,
        padding: constants.RSA_PKCS1_OAEP_PADDING,
        oaepHash: 'sha256',
        oaepLabel: hash(context),
      },
      key
    )
  );
  const envelope = parseManagedDeviceEnvelope({
    ...header,
    wrappedKey,
    ...encrypt(
      keyFor(key, context, 'request'),
      JSON.stringify([context, wrappedKey]),
      Buffer.from(JSON.stringify(requestFrame))
    ),
  });
  const bound = wireContext(envelope);
  let streamUsed = false;
  let responseUsed = false;
  return {
    envelope,
    openResponse(value: unknown, status: number): unknown {
      if (responseUsed)
        throw new Error('Remote channel authentication failed: response already consumed');
      responseUsed = true;
      const response = value as Packet & { v: number; kind: string };
      if (
        !response ||
        response.v !== 1 ||
        response.kind !== 'aglit-device-e2ee-response' ||
        Object.keys(response).sort().join(',') !== 'ciphertext,iv,kind,tag,v'
      )
        throw new Error('Encrypted managed-device response required');
      const opened = responseFrames.accept(
        JSON.parse(
          decrypt(
            keyFor(key, bound, 'response'),
            JSON.stringify([bound, status]),
            response
          ).toString('utf8')
        )
      );
      if (opened.done) throw new Error('Managed-device response payload required');
      return opened.payload;
    },
    encryptStream(source: AsyncIterable<Uint8Array>, bytes: number) {
      if (streamUsed) throw new Error('Sealed file stream already used');
      streamUsed = true;
      return encryptStream(source, keyFor(key, bound, 'file'), bound, bytes);
    },
  };
}
export function openManagedDeviceEnvelope(
  value: unknown,
  privateKey: string,
  expected: { method: string; path: string }
) {
  const envelope = parseManagedDeviceEnvelope(value);
  if (envelope.method !== expected.method || envelope.path !== expected.path)
    throw new Error('Sealed request scope mismatch');
  const context = metadata(envelope);
  const key = privateDecrypt(
    {
      key: privateKey,
      padding: constants.RSA_PKCS1_OAEP_PADDING,
      oaepHash: 'sha256',
      oaepLabel: hash(context),
    },
    decode(envelope.wrappedKey)
  );
  if (key.length !== 32) throw new Error('Invalid sealed request key');
  const frame: unknown = JSON.parse(
    decrypt(
      keyFor(key, context, 'request'),
      JSON.stringify([context, envelope.wrappedKey]),
      envelope
    ).toString('utf8')
  );
  const opened = createRemoteFrameDecoder({
    channel: 'managed-device',
    direction: 'request',
    requestNonce: envelope.requestId,
  }).accept(frame);
  if (opened.done) throw new Error('Managed-device request payload required');
  const payload = opened.payload;
  const responseFrames = createRemoteFrameEncoder({
    channel: 'managed-device',
    direction: 'response',
    requestNonce: envelope.requestId,
  });
  const bound = wireContext(envelope);
  return {
    payload,
    response: (value: unknown, status: number) => ({
      v: 1,
      kind: 'aglit-device-e2ee-response',
      ...encrypt(
        keyFor(key, bound, 'response'),
        JSON.stringify([bound, status]),
        Buffer.from(JSON.stringify(responseFrames.encode(value)))
      ),
    }),
    decryptStream: (source: AsyncIterable<Uint8Array>, bytes: number) =>
      decryptStream(source, keyFor(key, bound, 'file'), bound, bytes),
  };
}
