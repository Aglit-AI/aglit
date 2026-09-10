import type { RegisteredDeviceConnection } from '@aglit-ai/types/device-registration';
import { recordRegisteredDeviceFrameSize } from './registered-device-geometry';
import { recordRegisteredDeviceActivity } from './registered-device-availability';

/** Observe wire-v1 geometry without buffering H.264 payloads in the relay. */
export class RegisteredDeviceVideoMetadata {
  private readonly header = Buffer.alloc(16);
  private headerBytes = 0;
  private remaining = 0;
  private kind = 0;
  private configuration: Buffer | null = null;
  private configurationBytes = 0;
  private dimensions: { width: number; height: number } | null = null;

  constructor(private readonly deviceId: string, private readonly connection: RegisteredDeviceConnection) {}

  push(chunk: Uint8Array): void {
    let offset = 0;
    while (offset < chunk.byteLength) {
      if (this.headerBytes < 16) {
        const count = Math.min(16 - this.headerBytes, chunk.byteLength - offset);
        this.header.set(chunk.subarray(offset, offset + count), this.headerBytes);
        this.headerBytes += count;
        offset += count;
        if (this.headerBytes < 16) continue;
        this.remaining = this.header.readUInt32BE(0);
        this.kind = this.header[4];
        if (this.remaining > 16 * 1024 * 1024 || this.header[5] !== 1 || this.header.readUInt16BE(6) !== 0 ||
            ![1, 2, 3, 4, 5].includes(this.kind)) throw new Error('Invalid native video framing');
        if (this.kind === 1 && this.remaining > 4096) throw new Error('Native video configuration is too large');
        this.configuration = this.kind === 1 ? Buffer.alloc(this.remaining) : null;
        this.configurationBytes = 0;
        if (!this.remaining) { this.finishPacket(); continue; }
      }
      const count = Math.min(this.remaining, chunk.byteLength - offset);
      if (this.configuration) {
        this.configuration.set(chunk.subarray(offset, offset + count), this.configurationBytes);
        this.configurationBytes += count;
      }
      this.remaining -= count;
      offset += count;
      if (!this.remaining) this.finishPacket();
    }
  }

  private finishPacket(): void {
    if (this.kind === 1 && this.configuration) {
      const config = JSON.parse(this.configuration.toString('utf8')) as Record<string, unknown>;
      const width = config.codedWidth;
      const height = config.codedHeight;
      if (typeof width !== 'number' || typeof height !== 'number' ||
          !Number.isInteger(width) || !Number.isInteger(height) ||
          width < 1 || height < 1 || width > 8192 || height > 8192) {
        throw new Error('Invalid native video geometry');
      }
      this.dimensions = { width, height };
    } else if (this.kind === 2 || this.kind === 3) {
      if (!this.dimensions) throw new Error('Native video configuration is missing');
      recordRegisteredDeviceFrameSize(this.deviceId, this.connection, this.dimensions);
      recordRegisteredDeviceActivity(this.deviceId, this.connection);
    }
    this.headerBytes = 0;
    this.configuration = null;
  }
}
