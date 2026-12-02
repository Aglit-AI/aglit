import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createConnection, type Socket } from 'node:net';
import { PassThrough } from 'node:stream';
import { promisify } from 'node:util';
import { readAndroidVideoConfiguration } from './android-video-sps';

const execute = promisify(execFile);
const sources = new Map<string, Source>();
const MAX_PACKET = 16 * 1024 * 1024;
type Connection = { host: string; port: number; serial: string };
type Options = Connection & {
  adbPath: string;
  serverPath: string;
  serverVersion: string;
  signal?: AbortSignal;
  onGeometry?: (size: { width: number; height: number }) => void;
};
type Client = {
  stream: PassThrough;
  needsKey: boolean;
  blocked: boolean;
  onGeometry?: Options['onGeometry'];
};
type Source = {
  options: Options;
  key: string;
  clients: Set<Client>;
  abort: AbortController;
  socket?: Socket;
  child?: ChildProcess;
  config?: Buffer;
  gop?: Buffer[];
  gopBytes?: number;
  geometry?: { width: number; height: number };
};

// Private native source. The caller must authorize and resolve the exact
// registration before invoking this; there is no device/default-host inference.
export function openAndroidVideoStream(options: Options): PassThrough {
  if (
    !options.host ||
    !Number.isInteger(options.port) ||
    options.port < 1 ||
    options.port > 65535 ||
    !/^[a-zA-Z0-9_.:-]+$/.test(options.serial) ||
    !/^3\.\d+\.\d+$/.test(options.serverVersion) ||
    !options.adbPath ||
    !options.serverPath
  ) {
    throw new Error('Android video requires an exact ADB connection and scrcpy 3.x server');
  }
  const stream = new PassThrough({ highWaterMark: 512 * 1024 });
  if (options.signal?.aborted) {
    stream.destroy();
    return stream;
  }
  const key = JSON.stringify([options.host, options.port, options.serial]);
  let source = sources.get(key);
  const start = !source;
  if (!source) {
    source = { options, key, clients: new Set(), abort: new AbortController() };
    sources.set(key, source);
  }
  const owned = source;
  const client: Client = { stream, needsKey: true, blocked: false, onGeometry: options.onGeometry };
  owned.clients.add(client);
  const abort = () => stream.destroy();
  options.signal?.addEventListener('abort', abort, { once: true });
  stream.on('drain', () => {
    client.blocked = false;
  });
  stream.once('close', () => {
    options.signal?.removeEventListener('abort', abort);
    owned.clients.delete(client);
    if (!owned.clients.size) {
      owned.abort.abort();
      owned.socket?.destroy();
      owned.child?.kill();
      if (sources.get(key) === owned) sources.delete(key);
    }
  });
  // A static Android display may stop encoding despite the requested keyframe
  // interval. Replay its bounded current GOP so a late viewer can start without
  // waiting for a touch on a screen it cannot yet see.
  if (owned.gop?.length) {
    if (owned.geometry) client.onGeometry?.(owned.geometry);
    client.needsKey = false;
    if (!stream.write(Buffer.concat(owned.gop))) client.blocked = true;
  }
  if (start)
    void runSource(owned).catch(error => {
      for (const subscriber of owned.clients) subscriber.stream.destroy(error);
    });
  return stream;
}

function wire(kind: number, payload: Buffer, timestamp = 0n): Buffer {
  const header = Buffer.alloc(16);
  header.writeUInt32BE(payload.length);
  header[4] = kind;
  header[5] = 1;
  header.writeBigUInt64BE(timestamp, 8);
  return Buffer.concat([header, payload]);
}

function distribute(source: Source, packet: Buffer, key: boolean) {
  if (key) {
    source.gop = [Buffer.concat([source.config!, packet])];
    source.gopBytes = source.gop[0].length;
  } else if (source.gop) {
    source.gop.push(packet);
    source.gopBytes = (source.gopBytes ?? 0) + packet.length;
  }
  if ((source.gopBytes ?? 0) > 2 * 1024 * 1024 || (source.gop?.length ?? 0) > 120) {
    source.gop = undefined;
    source.gopBytes = 0;
  }
  for (const client of source.clients) {
    if (client.blocked) {
      client.needsKey = true;
      continue;
    }
    if (client.needsKey && !key) continue;
    if (key && source.geometry) client.onGeometry?.(source.geometry);
    const bytes = key ? Buffer.concat([source.config!, packet]) : packet;
    client.needsKey = false;
    if (!client.stream.write(bytes)) {
      client.blocked = true;
      client.needsKey = true;
    }
  }
}

class Reader {
  private pending: Buffer = Buffer.alloc(0);
  private readonly iterator: AsyncIterator<Buffer>;
  constructor(socket: Socket) {
    this.iterator = socket[Symbol.asyncIterator]();
  }
  async read(size: number): Promise<Buffer> {
    while (this.pending.length < size) {
      const next = await this.iterator.next();
      if (next.done) throw new Error('Android video connection ended');
      this.pending = Buffer.concat([this.pending, next.value]);
      if (this.pending.length > MAX_PACKET + 65536)
        throw new Error('Android video buffer exceeded limit');
    }
    const bytes = this.pending.subarray(0, size);
    this.pending = this.pending.subarray(size);
    return bytes;
  }
}

async function adbRequest(socket: Socket, reader: Reader, request: string) {
  const body = Buffer.from(request);
  socket.write(Buffer.concat([Buffer.from(body.length.toString(16).padStart(4, '0')), body]));
  const status = (await reader.read(4)).toString();
  if (status !== 'OKAY') throw new Error('ADB refused the registered video transport');
}

function delay(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise(resolve => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', finish);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    signal.addEventListener('abort', finish, { once: true });
  });
}

async function connectVideo(source: Source, name: string): Promise<Reader> {
  const deadline = Date.now() + 10_000;
  while (!source.abort.signal.aborted) {
    const socket = createConnection({ host: source.options.host, port: source.options.port });
    source.socket = socket;
    socket.setNoDelay(true);
    socket.setTimeout(5000, () => socket.destroy(new Error('ADB video handshake timed out')));
    const reader = new Reader(socket);
    try {
      await adbRequest(socket, reader, 'host:transport:' + source.options.serial);
      await adbRequest(socket, reader, 'localabstract:' + name);
      // Static screens may legitimately emit no new frames. Keep only a first
      // frame deadline below; never mistake a motionless phone for disconnect.
      socket.setTimeout(0);
      return reader;
    } catch (error) {
      socket.destroy();
      if (Date.now() >= deadline) throw error;
      await delay(200, source.abort.signal);
    }
  }
  throw new Error('Android video was released');
}

async function runSource(source: Source) {
  const { options, abort } = source;
  const prefix = ['-H', options.host, '-P', String(options.port), '-s', options.serial];
  const remoteServer = '/data/local/tmp/aglit-scrcpy-' + options.serverVersion + '.jar';
  // Existing ADB server only; no adb start-server, port-forward listener,
  // desktop window, screenshot polling, or independently exposed HTTP endpoint.
  const commandOptions = { maxBuffer: 1024 * 1024, windowsHide: true, signal: abort.signal };
  const localServer = await readFile(options.serverPath, { signal: abort.signal });
  const expectedDigest = createHash('sha256').update(localServer).digest('hex');
  // Reuse only the exact packaged helper. Older Androids without sha256sum
  // and devices with a missing or stale file still use the existing upload.
  const remoteDigest = await execute(options.adbPath, [...prefix, 'shell', 'sha256sum', remoteServer], {
    ...commandOptions,
    timeout: 1_200,
  }).then(({ stdout }) => stdout.trim().split(/\s+/, 1)[0], () => undefined);
  abort.signal.throwIfAborted();
  if (remoteDigest !== expectedDigest) {
    await execute(options.adbPath, [...prefix, 'push', options.serverPath, remoteServer], {
      ...commandOptions,
      timeout: 30_000,
    });
  }
  let failures = 0;
  let lastTimestamp = 0n;
  while (!abort.signal.aborted) {
    const started = Date.now();
    const scid = (randomBytes(4).readUInt32BE() & 0x7fffffff).toString(16).padStart(8, '0');
    source.config = undefined;
    source.gop = undefined;
    source.gopBytes = 0;
    source.geometry = undefined;
    for (const client of source.clients) client.needsKey = true;
    const child = spawn(
      options.adbPath,
      [
        ...prefix,
        'shell',
        'CLASSPATH=' + remoteServer,
        'app_process',
        '/',
        'com.genymobile.scrcpy.Server',
        options.serverVersion,
        'scid=' + scid,
        'tunnel_forward=true',
        'audio=false',
        'control=false',
        'cleanup=false',
        'video_codec=h264',
        'max_size=0',
        'max_fps=30',
        'video_bit_rate=4000000',
        'video_codec_options=i-frame-interval=1,repeat-previous-frame-after:long=100000',
        'send_dummy_byte=false',
        'send_device_meta=false',
        'send_codec_meta=false',
        'send_frame_meta=true',
        'power_on=false',
      ],
      { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true }
    );
    source.child = child;
    let childError: Error | undefined;
    child.stderr?.on('data', () => undefined); // Drain; never expose native paths to viewers.
    child.once('error', error => {
      childError = error;
      source.socket?.destroy(error);
    });
    child.once('exit', () => source.socket?.destroy());
    let firstFrame: ReturnType<typeof setTimeout> | undefined;
    try {
      const reader = await connectVideo(source, 'scrcpy_' + scid);
      firstFrame = setTimeout(
        () => source.socket?.destroy(new Error('Android encoder produced no frame')),
        15_000
      );
      let codecConfig: Buffer | undefined;
      let timestampOffset: bigint | undefined;
      while (!abort.signal.aborted) {
        const header = await reader.read(12);
        const flags = header.readBigUInt64BE(0);
        const length = header.readUInt32BE(8);
        if (!length || length > MAX_PACKET) throw new Error('Invalid Android encoded packet');
        const payload = await reader.read(length);
        if (flags & (1n << 63n)) {
          const config = readAndroidVideoConfiguration(payload);
          source.geometry = { width: config.codedWidth, height: config.codedHeight };
          source.config = wire(1, Buffer.from(JSON.stringify(config)));
          codecConfig = payload;
          source.gop = undefined;
          source.gopBytes = 0;
          for (const client of source.clients) client.needsKey = true;
          continue;
        }
        if (!codecConfig || !source.config) throw new Error('Android encoder omitted SPS/PPS');
        const key = Boolean(flags & (1n << 62n));
        const pts = flags & ((1n << 62n) - 1n);
        timestampOffset ??= lastTimestamp + 1n - pts;
        // Rotation may recreate MediaCodec and reset its clock without closing
        // the socket. Keep the downstream decoder clock monotonic across it.
        if (pts + timestampOffset <= lastTimestamp) timestampOffset = lastTimestamp + 1n - pts;
        const timestamp = pts + timestampOffset;
        if (timestamp > BigInt(Number.MAX_SAFE_INTEGER))
          throw new Error('Invalid Android timestamp');
        lastTimestamp = timestamp;
        distribute(
          source,
          wire(key ? 2 : 3, key ? Buffer.concat([codecConfig, payload]) : payload, timestamp),
          key
        );
        clearTimeout(firstFrame);
      }
    } catch (error) {
      if (abort.signal.aborted) return;
      if (Date.now() - started > 30_000) failures = 0;
      if (++failures > 3) throw childError || error;
    } finally {
      clearTimeout(firstFrame);
      source.socket?.destroy();
      source.socket = undefined;
      child.kill();
      // Wait for the exact owned local process before a replacement encoder.
      await new Promise<void>(resolve => {
        if (child.exitCode !== null || child.signalCode !== null || !child.pid) {
          resolve();
          return;
        }
        const timer = setTimeout(() => child.kill('SIGKILL'), 1500);
        child.once('close', () => {
          clearTimeout(timer);
          resolve();
        });
      });
      if (source.child === child) source.child = undefined;
    }
    await delay(Math.min(2000, 250 * 2 ** failures), abort.signal);
  }
}
