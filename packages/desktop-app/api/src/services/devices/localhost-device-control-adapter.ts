import Ajv from 'ajv';
import { readFileSync } from 'node:fs';
import type { RegisteredDeviceConnection } from '@aglit-ai/types/device-registration';
import type { DeviceAdapterManifest, DeviceCommand, DeviceControlAdapter, DeviceInputContext } from './device-control-adapter';

const schema = JSON.parse(readFileSync(require.resolve('@aglit-ai/types/schema/device-adapter.openapi.yaml'), 'utf8'));
const validator = new Ajv({ strict: false });
const validManifest = validator.compile<DeviceAdapterManifest>(schema.components.schemas.DeviceAdapterManifest);
const validCommand = validator.compile(schema.components.schemas.DeviceAdapterCommand);
export function validateDeviceCommand(command: unknown): asserts command is DeviceCommand {
  if (!validCommand(command)) throw Error('Invalid device adapter command');
}

/** Literal loopback only: no DNS resolution, redirects, credentials in URLs,
 * arbitrary paths or renderer-supplied destinations. Enrollment supplies routing. */
export function localhostAdapterOrigin(endpoint: string): string {
  const url = new URL(endpoint);
  if (url.protocol !== 'http:' || !['127.0.0.1', '[::1]'].includes(url.hostname) ||
      !url.port || url.username || url.password || url.pathname !== '/' || url.search || url.hash ||
      url.origin !== endpoint) throw Error('Device adapter requires an exact host-local origin');
  return url.origin;
}

type Connection = Extract<RegisteredDeviceConnection, { transport: 'local_adapter' }>;
export class LocalhostDeviceControlAdapter implements DeviceControlAdapter {
  private readonly origin: string;
  constructor(private readonly connection: Connection) {
    this.origin = localhostAdapterOrigin(connection.endpoint);
  }
  private async request(operation: string, options: RequestInit = {}): Promise<Response> {
    const token = process.env[this.connection.tokenEnv];
    if (!token || token.length > 4096 || /[\r\n]/.test(token)) throw Error('Device adapter credential unavailable');
    const timeoutMs = operation === 'input' ? 30000 : 15000;
    const response = await fetch(new URL('/v1/devices/' + encodeURIComponent(this.connection.nativeId) + '/' + operation, this.origin), {
      ...options, redirect: 'error', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      signal: options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) { await response.body?.cancel(); throw Error(`Device adapter ${operation} unavailable (HTTP ${response.status})`); }
    return response;
  }
  private async bytes(response: Response, max: number): Promise<Buffer> {
    if (!response.body) throw Error('Device adapter returned no body');
    const reader = response.body.getReader();
    const chunks: Buffer[] = []; let length = 0;
    try { for (;;) { const item = await reader.read(); if (item.done) break;
      length += item.value.length; if (length > max) throw Error('Device adapter payload too large');
      chunks.push(Buffer.from(item.value)); } }
    finally { await reader.cancel().catch(() => undefined); }
    return Buffer.concat(chunks);
  }
  async manifest(): Promise<DeviceAdapterManifest> {
    const response = await this.request('manifest');
    if (response.headers.get('content-type')?.split(';')[0].trim() !== 'application/json') {
      await response.body?.cancel(); throw Error('Invalid device adapter manifest format');
    }
    const value = JSON.parse((await this.bytes(response, 65536)).toString('utf8'));
    if (!validManifest(value) || value.nativeId !== this.connection.nativeId ||
        value.hostDeviceId !== this.connection.hostDeviceId ||
        new Set(value.buttons.map((b: {id: string}) => b.id)).size !== value.buttons.length)
      throw Error('Device adapter identity or manifest changed');
    return value as DeviceAdapterManifest;
  }
  async capture(): Promise<Buffer> {
    await this.manifest();
    const response = await this.request('capture');
    if (response.headers.get('content-type')?.split(';')[0].trim() !== 'image/png') {
      await response.body?.cancel(); throw Error('Device adapter capture must be PNG');
    }
    const frame = await this.bytes(response, 32 * 1024 * 1024);
    if (frame.length < 24 || frame.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a')
      throw Error('Device adapter returned an invalid PNG');
    return frame;
  }
  async video(signal: AbortSignal): Promise<ReadableStream<Uint8Array>> {
    if ((await this.manifest()).display.video !== 'aglit-native-video-v1')
      throw Error('This adapter supports screen capture only');
    // Startup deadline must not become a lifetime deadline on the video body.
    const token = process.env[this.connection.tokenEnv];
    if (!token) throw Error('Device adapter credential unavailable');
    const startup = new AbortController(); const timer = setTimeout(() => startup.abort(), 15000);
    try {
      const response = await fetch(new URL('/v1/devices/' + encodeURIComponent(this.connection.nativeId) + '/video', this.origin), {
        redirect: 'error', signal: AbortSignal.any([signal, startup.signal]), headers: { authorization: `Bearer ${token}` } });
      if (!response.ok || !response.body || response.headers.get('content-type')?.split(';')[0].trim() !== 'application/octet-stream') {
        await response.body?.cancel(); throw Error('Device adapter video unavailable');
      }
      return response.body;
    } finally { clearTimeout(timer); }
  }
  async input(command: DeviceCommand, context?: DeviceInputContext): Promise<void> {
    if ((command.type === 'tap' || command.type === 'swipe') && context?.frame) command = {
      ...command, coordinateSpaceWidth: context.frame.width, coordinateSpaceHeight: context.frame.height };
    validateDeviceCommand(command);
    const manifest = await this.manifest();
    if (!manifest.input.includes(command.type)) throw Error('Device adapter does not support this input');
    if (command.type === 'button') {
      const button = manifest.buttons.find(b => b.id === command.action);
      if (!button || button.confirmationRequired) throw Error('Button unavailable or requires a confirmed lifecycle operation');
    }
    const response = await this.request('input', { method: 'POST', body: JSON.stringify(command) });
    await response.body?.cancel();
    if (response.status !== 204) throw Error('Device adapter input did not return completion');
  }
}
