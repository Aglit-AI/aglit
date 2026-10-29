import { createConnection } from 'node:net';
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { requestInstalledWindowsSystemPrompt } from './windows-system-prompt-runtime';

type Request = { operation: 'inspect' } | { operation: 'respond'; expected: string; response: 'allow_once' | 'deny' };
type Admission = { id: string; key: Buffer; expires: number };
let admitted: Admission | undefined;

/** Backend bootstrap capability, never a tool argument or environment flag.
 * The privileged endpoint independently checks the original PID, process birth,
 * owner SID, five-minute admission and HMAC before any native operation. */
export function admitWindowsSystemPromptBroker(value: Admission): void {
  if (process.platform !== 'win32' || !/^[0-9a-f-]{36}$/.test(value.id) ||
      !Buffer.isBuffer(value.key) || value.key.length !== 32 ||
      !Number.isSafeInteger(value.expires) || value.expires <= Date.now() || value.expires > Date.now() + 300000) {
    throw new Error('Original native broker admission required.');
  }
  admitted?.key.fill(0);
  admitted = { ...value, key: Buffer.from(value.key) };
}

async function send(request: Request | { operation: 'close' }, signal?: AbortSignal): Promise<unknown> {
  const admission = admitted;
  if (!admission || admission.expires <= Date.now()) throw new Error('Native broker admission unavailable.');
  signal?.throwIfAborted();
  const nonce = randomUUID();
  const payload = JSON.stringify({ issuedAt: Date.now(), nonce, request });
  const mac = createHmac('sha256', admission.key).update(payload).digest('hex');
  return new Promise((resolve, reject) => {
    const socket = createConnection(`\\\\.\\pipe\\aglit-system-prompt-${admission.id}`);
    let output = '', finished = false;
    const timer = setTimeout(() => finish(new Error('Native broker deadline exceeded.')), 18000);
    const abort = () => finish(new Error('Native broker request cancelled.'));
    const finish = (error?: Error, value?: unknown) => {
      if (finished) return;
      finished = true; clearTimeout(timer); signal?.removeEventListener('abort', abort); socket.destroy();
      if (error) reject(error); else resolve(value);
    };
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) { abort(); return; }
    socket.setEncoding('utf8');
    socket.once('connect', () => socket.write(JSON.stringify({ payload, mac }) + '\n'));
    socket.on('data', bytes => {
      output += bytes;
      if (output.length > 60000) { finish(new Error('Oversized native broker receipt.')); return; }
      if (!output.endsWith('\n')) return;
      try {
        const frame = JSON.parse(output);
        if (Object.keys(frame).sort().join(',') !== 'mac,payload' || typeof frame.payload !== 'string' ||
            typeof frame.mac !== 'string' || !/^[a-f0-9]{64}$/.test(frame.mac)) throw new Error();
        const expected = createHmac('sha256', admission.key).update(nonce + '\n' + frame.payload).digest();
        if (!timingSafeEqual(expected, Buffer.from(frame.mac, 'hex'))) throw new Error();
        finish(undefined, JSON.parse(frame.payload));
      } catch { finish(new Error('Authenticated native broker receipt required.')); }
    });
    socket.once('error', () => finish(new Error('Native broker connection unavailable.')));
    socket.once('end', () => { if (!finished) finish(new Error('Native broker receipt unavailable.')); });
  });
}

export async function requestWindowsSystemPromptBroker(request: Request, signal?: AbortSignal): Promise<unknown> {
  if (!admitted || admitted.expires <= Date.now()) return requestInstalledWindowsSystemPrompt(request, signal);
  return send(request, signal);
}

export async function closeWindowsSystemPromptBroker(): Promise<void> {
  try { if (admitted) await send({ operation: 'close' }); }
  finally { admitted?.key.fill(0); admitted = undefined; }
}
