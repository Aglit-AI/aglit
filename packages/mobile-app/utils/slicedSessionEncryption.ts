import { ctr, ecb } from '@noble/ciphers/aes';
import { ghash } from '@noble/ciphers/_polyval';
import {
  remoteSessionBase64ToBytes,
  remoteSessionBytesToBase64,
  remoteSessionDecodeUtf8,
  remoteSessionEncodeUtf8,
  type RemoteSessionEncryptedPayloadEnvelope,
} from '@aglit-ai/public-api-client/mobile-remote-session-client';

// A multiple of 48: whole AES blocks (16 bytes) that also join as base64 (3 bytes).
const SLICE_BYTES = 24_576;
const SLICE_CHARS = (SLICE_BYTES / 3) * 4;
const TAG_BYTES = 16;
/** Bodies this large are encrypted or decrypted in slices. Smaller ones take about a second or less. */
export const SLICED_MIN_CHARS = 64 * 1024;
// The page waits this long too (useMobileWebViewBridgeScript). Stop then, so a retry does
// not share the thread with abandoned work.
const timeLimitMs = (characters: number): number => 10_000 + characters * 0.03;

type SlicedJob = { left: number; deadline: number; assertCurrent?: () => void };
const jobs: SlicedJob[] = [];
/**
 * Let the app run, then wait until no other job has less left to do. Taking turns instead
 * would make several large replies all finish late, and hold up a small one.
 */
const nextTurn = async (job: SlicedJob): Promise<void> => {
  do {
    await new Promise<void>(resolve => setTimeout(resolve, 0));
    job.assertCurrent?.();
    if (Date.now() > job.deadline) throw new Error('Native encryption bridge timed out');
  } while (jobs.some((other, index) =>
    other.left < job.left || (other.left === job.left && index < jobs.indexOf(job))));
};

/** AES-256-GCM for `byteLength` bytes, given slice by slice from the start. */
const createSlicedGcm = (key: Uint8Array, nonce: Uint8Array, byteLength: number) => {
  const block = (bytes: Uint8Array) => ecb(key, { disablePadding: true }).encrypt(bytes);
  const counter = (value: number): Uint8Array => {
    const bytes = new Uint8Array(16);
    bytes.set(nonce);
    new DataView(bytes.buffer).setUint32(12, value);
    return bytes;
  };
  const mac = ghash.create(block(new Uint8Array(16)), byteLength + 16);
  return {
    /** Encrypts and decrypts: both are the same operation in counter mode. */
    crypt: (slice: Uint8Array, offset: number) => ctr(key, counter(2 + offset / 16)).encrypt(slice),
    authenticate: (ciphertext: Uint8Array) => { mac.update(ciphertext); },
    tag: (): Uint8Array => {
      const lengths = new Uint8Array(16);
      const view = new DataView(lengths.buffer);
      view.setUint32(8, Math.floor(byteLength / 0x20000000));
      view.setUint32(12, (byteLength * 8) >>> 0);
      mac.update(lengths);
      const mask = block(counter(1));
      return mac.digest().map((byte, index) => byte ^ mask[index]);
    },
  };
};

/**
 * The same AES-256-GCM envelope as encryptRemoteSessionPayload, made in short slices so
 * chats, other computers and the UI keep working while a large file is encrypted. Used
 * for computers that cannot open sealed content yet.
 */
export async function encryptSessionJsonInSlices(
  json: string,
  sessionKey: Uint8Array,
  randomBytes: (length: number) => Uint8Array,
  assertCurrent?: () => void
): Promise<RemoteSessionEncryptedPayloadEnvelope> {
  // The caller may wipe its key when the session changes while this waits.
  const key = Uint8Array.from(sessionKey);
  const job: SlicedJob = { left: json.length, deadline: Date.now() + timeLimitMs(json.length), assertCurrent };
  jobs.push(job);
  try {
    const nonce = randomBytes(12);
    const plaintext = remoteSessionEncodeUtf8(json);
    const gcm = createSlicedGcm(key, nonce, plaintext.length);
    const parts: string[] = [];
    let last: Uint8Array = new Uint8Array(0);
    for (let offset = 0; offset < plaintext.length; offset += SLICE_BYTES) {
      job.left = plaintext.length - offset;
      await nextTurn(job);
      const slice = gcm.crypt(plaintext.slice(offset, offset + SLICE_BYTES), offset);
      gcm.authenticate(slice);
      if (offset + SLICE_BYTES < plaintext.length) parts.push(remoteSessionBytesToBase64(slice));
      else last = slice;
    }
    const end = new Uint8Array(last.length + TAG_BYTES);
    end.set(last);
    end.set(gcm.tag(), last.length);
    parts.push(remoteSessionBytesToBase64(end));
    return {
      _aglitEncrypted: true,
      algorithm: 'AES-256-GCM',
      nonce: remoteSessionBytesToBase64(nonce),
      ciphertext: parts.join(''),
    };
  } finally {
    jobs.splice(jobs.indexOf(job), 1);
    key.fill(0);
  }
}

/**
 * The same result as decryptRemoteSessionPayload, made in short slices. Used for large
 * replies from computers that cannot seal them with a one-time key yet.
 */
export async function decryptSessionJsonInSlices(
  envelope: RemoteSessionEncryptedPayloadEnvelope,
  sessionKey: Uint8Array,
  assertCurrent?: () => void
): Promise<unknown> {
  const key = Uint8Array.from(sessionKey);
  const { ciphertext } = envelope;
  const job: SlicedJob = {
    left: ciphertext.length, deadline: Date.now() + timeLimitMs(ciphertext.length), assertCurrent,
  };
  jobs.push(job);
  try {
    const padding = ciphertext.endsWith('==') ? 2 : ciphertext.endsWith('=') ? 1 : 0;
    const dataLength = (ciphertext.length / 4) * 3 - padding - TAG_BYTES;
    if (!Number.isInteger(dataLength) || dataLength < 0) throw new Error('native_crypto_invalid_envelope');
    const gcm = createSlicedGcm(key, remoteSessionBase64ToBytes(envelope.nonce), dataLength);
    const tag = new Uint8Array(TAG_BYTES);
    const parts: string[] = [];
    let undecoded: Uint8Array = new Uint8Array(0);
    for (let index = 0; index * SLICE_CHARS < ciphertext.length; index += 1) {
      job.left = ciphertext.length - index * SLICE_CHARS;
      await nextTurn(job);
      const offset = index * SLICE_BYTES;
      const bytes = remoteSessionBase64ToBytes(
        ciphertext.slice(index * SLICE_CHARS, (index + 1) * SLICE_CHARS)
      );
      const dataEnd = Math.max(0, Math.min(bytes.length, dataLength - offset));
      // The tag can start in one slice and end in the next.
      tag.set(bytes.subarray(dataEnd), Math.max(0, offset - dataLength));
      if (dataEnd > 0) {
        const data = bytes.slice(0, dataEnd);
        gcm.authenticate(data);
        const plain = gcm.crypt(data, offset);
        const text = new Uint8Array(undecoded.length + plain.length);
        text.set(undecoded);
        text.set(plain, undecoded.length);
        // Cut before an ASCII byte, so no character is split between two slices.
        let cut = text.length;
        if (offset + dataEnd < dataLength) {
          do cut -= 1; while (cut > 0 && text[cut] >= 0x80);
        }
        parts.push(remoteSessionDecodeUtf8(text.subarray(0, cut)));
        undecoded = text.slice(cut);
      }
    }
    // Nothing decrypted above is used or returned unless the whole ciphertext is authentic.
    const difference = gcm.tag().reduce((sum, byte, index) => sum | (byte ^ tag[index]), 0);
    if (difference !== 0) throw new Error('native_crypto_invalid_tag');
    return JSON.parse(parts.join(''));
  } finally {
    jobs.splice(jobs.indexOf(job), 1);
    key.fill(0);
  }
}
