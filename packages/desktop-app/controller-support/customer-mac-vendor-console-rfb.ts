import { createConnection, type Socket } from 'node:net';
import { createCipheriv } from 'node:crypto';
import { MAX_VENDOR_CONSOLE_PIXELS, type VendorConsoleInput } from './customer-mac-vendor-console-contract';

const MAX_BYTES = MAX_VENDOR_CONSOLE_PIXELS * 4;
const unavailable = () => new Error('The mini computer console is unavailable');

class RfbReader {
  private chunks: Buffer[] = [];
  private bytes = 0;
  private failed = false;
  private pending?: { size: number; resolve(value: Buffer): void; reject(error: Error): void; timer?: ReturnType<typeof setTimeout> };
  constructor(private socket: Socket) {
    socket.on('data', (chunk: Buffer) => {
      if (this.failed) { chunk.fill(0); return; }
      if (this.bytes + chunk.length > MAX_BYTES + 65536) { chunk.fill(0); this.close(); return; }
      this.chunks.push(chunk); this.bytes += chunk.length; this.pump();
    });
    socket.on('error', () => this.close()); socket.on('close', () => this.close());
  }
  private take(size: number): Buffer {
    const result = Buffer.allocUnsafe(size); let at = 0;
    while (at < size) {
      const chunk = this.chunks[0], count = Math.min(size - at, chunk.length);
      chunk.copy(result, at, 0, count); chunk.fill(0, 0, count); at += count; this.bytes -= count;
      if (count === chunk.length) this.chunks.shift(); else this.chunks[0] = chunk.subarray(count);
    }
    return result;
  }
  private pump() {
    const pending = this.pending;
    if (!pending || this.bytes < pending.size) return;
    this.pending = undefined; clearTimeout(pending.timer); pending.resolve(this.take(pending.size));
  }
  read(size: number, allowIdle = false): Promise<Buffer> {
    if (this.failed || this.pending || (allowIdle && size !== 1) || !Number.isSafeInteger(size) || size < 0 || size > MAX_BYTES) return Promise.reject(unavailable());
    if (this.bytes >= size) return Promise.resolve(this.take(size));
    return new Promise((resolve, reject) => {
      // A static screen may legitimately have no next update. Only its first
      // message byte may idle; headers and pixel payloads retain their deadline.
      this.pending = { size, resolve, reject, ...(!allowIdle ? { timer: setTimeout(() => this.close(), 15000) } : {}) };
    });
  }
  close() {
    if (this.failed) return; this.failed = true;
    if (this.pending) { clearTimeout(this.pending.timer); this.pending.reject(unavailable()); this.pending = undefined; }
    for (const chunk of this.chunks) chunk.fill(0); this.chunks = []; this.bytes = 0;
    this.socket.destroy();
  }
}

export interface VendorConsoleEndpoint { host: '127.0.0.1'; port: number; password: Buffer }
export type VmConsoleEndpoint = VendorConsoleEndpoint |
  { kind: 'openvmm'; host: '127.0.0.1'; port: number; password?: never };
export interface VendorConsoleTransportAuthority {
  signal: AbortSignal;
  assertLive(): Promise<void>;
  /** Native consumer proves this exact accepted socket belongs to its held hypervisor process. */
  assertConnected(localPort: number, remotePort: number): Promise<void>;
}

/** A private RFB connection only. It never controls the VM process or its lifecycle. */
export class VendorConsoleRfb {
  private reader: RfbReader;
  private pixels = Buffer.alloc(0);
  private coverage = new Uint8Array(0);
  private covered = 0;
  private keys = new Set<number>();
  private pointer = { x: 0, y: 0 };
  width = 0; height = 0;
  private closed = false;
  private abort = () => this.close();
  private constructor(private socket: Socket, private authority: VendorConsoleTransportAuthority, private openvmm: boolean) {
    this.reader = new RfbReader(socket); authority.signal.addEventListener('abort', this.abort, { once: true });
    if (authority.signal.aborted) this.close();
  }
  static async connect(endpoint: VmConsoleEndpoint, authority: VendorConsoleTransportAuthority): Promise<VendorConsoleRfb> {
    const openvmm = 'kind' in endpoint && endpoint.kind === 'openvmm';
    if (endpoint.host !== '127.0.0.1' || !Number.isSafeInteger(endpoint.port) || endpoint.port < 1024 || endpoint.port > 65535 ||
      (openvmm ? endpoint.password !== undefined : !Buffer.isBuffer(endpoint.password) || !endpoint.password.length || endpoint.password.length > 256) ||
      authority.signal.aborted) {
      if (Buffer.isBuffer(endpoint.password)) endpoint.password.fill(0); throw unavailable();
    }
    let client: VendorConsoleRfb | undefined;
    try {
      await authority.assertLive();
      if (authority.signal.aborted) throw unavailable();
      const socket = createConnection({ host: '127.0.0.1', port: endpoint.port, family: 4 }); socket.setNoDelay(true);
      client = new VendorConsoleRfb(socket, authority, openvmm);
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(fail, 10000);
        const cleanup = () => { clearTimeout(timer); socket.off('connect', ready); socket.off('error', fail); socket.off('close', fail); };
        const ready = () => { cleanup(); resolve(); };
        function fail() { cleanup(); reject(unavailable()); }
        socket.once('connect', ready); socket.once('error', fail); socket.once('close', fail);
      });
      if (socket.remoteAddress !== '127.0.0.1' || socket.remotePort !== endpoint.port || !socket.localPort || socket.localAddress !== '127.0.0.1') throw unavailable();
      // No client protocol or authentication byte precedes this kernel/native ownership proof.
      await authority.assertConnected(socket.localPort, endpoint.port); await authority.assertLive();
      await client.authenticate(endpoint.password); await authority.assertLive(); return client;
    } catch { client?.close(); throw unavailable(); }
    finally { endpoint.password?.fill(0); }
  }
  private async write(bytes: Buffer): Promise<void> {
    if (this.closed || this.authority.signal.aborted || this.socket.writableLength > 65536) throw unavailable();
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => { this.close(); reject(unavailable()); }, 5000);
      this.socket.write(bytes, error => { clearTimeout(timer); error ? reject(unavailable()) : resolve(); });
    });
  }
  private dimensions(width: number, height: number) {
    if (width < 1 || height < 1 || width > 4096 || height > 4096 || width * height > MAX_VENDOR_CONSOLE_PIXELS) throw unavailable();
    this.pixels.fill(0); this.width = width; this.height = height; this.pixels = Buffer.alloc(width * height * 4);
    this.coverage = new Uint8Array(width * height); this.covered = 0;
    this.pointer = { x: Math.min(this.pointer.x, width - 1), y: Math.min(this.pointer.y, height - 1) };
  }
  private async authenticate(password?: Buffer) {
    const banner = await this.reader.read(12), version = banner.toString('ascii');
    if (this.openvmm ? version !== 'RFB 003.008\n' :
      !['RFB 003.008\n', 'RFB 003.007\n', 'RFB 003.003\n'].includes(version)) throw unavailable();
    await this.write(banner);
    if (this.openvmm) {
      // OpenVMM offers local RFB security type 1. connect() proves the listener
      // and the exact accepted socket before sending any protocol bytes.
      const count = (await this.reader.read(1))[0];
      if (!count || count > 16 || !(await this.reader.read(count)).includes(1)) throw unavailable();
      await this.write(Buffer.from([1]));
    } else {
      if (!password) throw unavailable();
      await this.authenticatePassword(version, password);
    }
    if ((await this.reader.read(4)).readUInt32BE() !== 0) throw unavailable();
    await this.write(Buffer.from([1])); // Shared console connection.
    const init = await this.reader.read(24), nameBytes = init.readUInt32BE(20);
    if (nameBytes > 4096) throw unavailable(); this.dimensions(init.readUInt16BE(0), init.readUInt16BE(2));
    (await this.reader.read(nameBytes)).fill(0);
    const pixelFormat = Buffer.from([0, 0, 0, 0, 32, 24, 0, 1, 0, 255, 0, 255, 0, 255, 0, 8, 16, 0, 0, 0]);
    if (this.openvmm) { pixelFormat[14] = 16; pixelFormat[16] = 0; }
    await this.write(pixelFormat);
    const encodings = Buffer.alloc(12); encodings[0] = 2; encodings.writeUInt16BE(2, 2); encodings.writeInt32BE(0, 4); encodings.writeInt32BE(-223, 8);
    await this.write(encodings);
  }
  private async authenticatePassword(version: string, password: Buffer) {
    if (version === 'RFB 003.003\n') {
      const security = await this.reader.read(4); if (security.readUInt32BE() !== 2) throw unavailable();
    } else {
      const count = (await this.reader.read(1))[0]; if (!count || count > 32) throw unavailable();
      if (!(await this.reader.read(count)).includes(2)) throw unavailable(); await this.write(Buffer.from([2]));
    }
    const challenge = await this.reader.read(16), key = Buffer.alloc(24); let response: Buffer | undefined;
    try {
      for (let i = 0; i < Math.min(8, password.length); i++) {
        let byte = password[i], reversed = 0;
        for (let bit = 0; bit < 8; bit++) { reversed = reversed << 1 | byte & 1; byte >>= 1; }
        key[i] = key[i + 8] = key[i + 16] = reversed;
      }
      // EDE with the same DES key three times is single DES; no legacy provider is enabled.
      const cipher = createCipheriv('des-ede3', key, null); cipher.setAutoPadding(false);
      response = Buffer.concat([cipher.update(challenge), cipher.final()]);
      if (response.length !== 16) throw unavailable(); await this.write(response);
    } finally { password.fill(0); key.fill(0); challenge.fill(0); response?.fill(0); }
  }
  async frame(): Promise<Buffer | undefined> {
    await this.authority.assertLive();
    const request = Buffer.alloc(10); request[0] = 3; request.writeUInt16BE(this.width, 6); request.writeUInt16BE(this.height, 8); await this.write(request);
    let consumed = 0;
    for (let message = 0; message < 32; message++) {
      const type = (await this.reader.read(1, true))[0];
      if (type === 2) continue; // Bell has no payload.
      if (type === 3) {
        const header = await this.reader.read(7), size = header.readUInt32BE(3);
        if (size > 65536) throw unavailable(); (await this.reader.read(size)).fill(0); continue;
      }
      if (type !== 0) throw unavailable();
      const header = await this.reader.read(3), rectangles = header.readUInt16BE(1);
      if (rectangles > 2048) throw unavailable();
      for (let rectangle = 0; rectangle < rectangles; rectangle++) {
        const rect = await this.reader.read(12), x = rect.readUInt16BE(0), y = rect.readUInt16BE(2), width = rect.readUInt16BE(4), height = rect.readUInt16BE(6), encoding = rect.readInt32BE(8);
        if (encoding === -223) {
          if (x || y) throw unavailable(); this.dimensions(width, height); continue;
        }
        if (encoding !== 0 || !width || !height || x + width > this.width || y + height > this.height) throw unavailable();
        consumed += width * height * 4; if (consumed > MAX_BYTES * 2) throw unavailable();
        const raw = await this.reader.read(width * height * 4);
        try {
          for (let row = 0; row < height; row++) {
            const start = (y + row) * this.width + x;
            raw.copy(this.pixels, start * 4, row * width * 4, (row + 1) * width * 4);
            for (let pixel = start; pixel < start + width; pixel++) {
              if (!this.coverage[pixel]) { this.coverage[pixel] = 1; this.covered++; }
              const at = pixel * 4;
              if (this.openvmm) {
                const blue = this.pixels[at]; this.pixels[at] = this.pixels[at + 2]; this.pixels[at + 2] = blue;
              }
              this.pixels[at + 3] = 255;
            }
          }
        } finally { raw.fill(0); }
      }
      // RFB updates may cover only changed rectangles after the first frame.
      // Keep the initialized framebuffer; a resize must establish full coverage again.
      await this.authority.assertLive(); return this.covered === this.width * this.height ? this.pixels : undefined;
    }
    throw unavailable();
  }
  async input(input: Exclude<VendorConsoleInput, { kind: 'ready' | 'release' } | { kind: 'ack' }>): Promise<void> {
    if (input.kind === 'pointer') {
      if (input.x >= this.width || input.y >= this.height) throw unavailable();
      const bytes = Buffer.alloc(6); bytes[0] = 5; bytes[1] = input.mask; bytes.writeUInt16BE(input.x, 2); bytes.writeUInt16BE(input.y, 4);
      await this.write(bytes); this.pointer = { x: input.x, y: input.y };
    } else {
      if (input.down && this.keys.size >= 64 && !this.keys.has(input.keysym)) throw unavailable();
      const bytes = Buffer.alloc(8); bytes[0] = 4; bytes[1] = input.down ? 1 : 0; bytes.writeUInt32BE(input.keysym, 4); await this.write(bytes);
      if (input.down) this.keys.add(input.keysym); else this.keys.delete(input.keysym);
    }
  }
  async release() {
    for (const keysym of [...this.keys]) await this.input({ kind: 'key', keysym, down: false });
    await this.input({ kind: 'pointer', ...this.pointer, mask: 0 });
  }
  close() {
    if (this.closed) return; this.closed = true;
    this.authority.signal.removeEventListener('abort', this.abort); this.reader.close(); this.pixels.fill(0); this.keys.clear();
  }
}
