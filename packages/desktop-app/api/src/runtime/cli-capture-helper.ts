import { execFile } from 'child_process';
import * as fs from 'fs';
import os from 'os';
import path from 'path';
import sharp from 'sharp';
import { promisify } from 'util';

type CaptureMessage = {
  type: 'capture';
  requestId: string;
  args: string[];
  format: 'png' | 'jpeg' | 'webp';
  quality: number;
  timeoutMs?: number;
  maxBytes?: number;
};

type HelperResponse =
  | { type: 'result'; requestId: string; buffer: Buffer; format: string; byteLength: number }
  | { type: 'error'; requestId: string; error: { message: string; code?: unknown } };

const execFileAsync = promisify(execFile);
const QUALITY_FALLBACKS = [
  100, 95, 90, 85, 80, 75, 70, 65, 60, 55, 50, 45, 40, 35, 30, 25, 20, 15, 10, 5,
];

const toQualitySequence = (requested: number): number[] => {
  const normalized = Number.isFinite(requested)
    ? Math.max(5, Math.min(100, Math.round(requested)))
    : 85;
  const sequence = new Set<number>([normalized]);
  QUALITY_FALLBACKS.forEach(value => sequence.add(value));
  return Array.from(sequence.values());
};

const logError = (message: string, extra?: Record<string, unknown>) => {
  const payload = extra ? ` ${JSON.stringify(extra)}` : '';
  process.stderr.write(`❌ [CliCaptureHelper] ${message}${payload}\n`);
};

const logInfo = (message: string, extra?: Record<string, unknown>) => {
  if (process.env.AGLIT_VERBOSE_PROVIDER_LOGS === 'true') {
    const payload = extra ? ` ${JSON.stringify(extra)}` : '';
    process.stderr.write(`ℹ️ [CliCaptureHelper] ${message}${payload}\n`);
  }
};

const encodeWebp = async (
  buffer: Buffer,
  requestedQuality: number,
  maxBytes?: number
): Promise<Buffer> => {
  let lastBuffer = buffer;
  for (const quality of toQualitySequence(requestedQuality)) {
    const candidate = await sharp(buffer).webp({ quality, effort: 4 }).toBuffer();
    lastBuffer = candidate;
    if (!maxBytes || candidate.length <= maxBytes) {
      if (candidate.length > (maxBytes ?? Infinity)) {
        logInfo('WebP buffer exceeded max bytes even after compression', {
          quality,
          bytes: candidate.length,
          maxBytes,
        });
      }
      return candidate;
    }
  }
  logInfo('WebP encoding could not meet byte target; returning smallest attempt', {
    bytes: lastBuffer.length,
    maxBytes,
  });
  return lastBuffer;
};

const encodeJpeg = async (
  buffer: Buffer,
  requestedQuality: number,
  maxBytes?: number
): Promise<Buffer> => {
  let lastBuffer = buffer;
  for (const quality of toQualitySequence(requestedQuality)) {
    const candidate = await sharp(buffer).jpeg({ quality, mozjpeg: true }).toBuffer();
    lastBuffer = candidate;
    if (!maxBytes || candidate.length <= maxBytes) {
      if (candidate.length > (maxBytes ?? Infinity)) {
        logInfo('JPEG buffer exceeded max bytes even after compression', {
          quality,
          bytes: candidate.length,
          maxBytes,
        });
      }
      return candidate;
    }
  }
  logInfo('JPEG encoding could not meet byte target; returning smallest attempt', {
    bytes: lastBuffer.length,
    maxBytes,
  });
  return lastBuffer;
};

const convertBuffer = async (
  buffer: Buffer,
  format: 'png' | 'jpeg' | 'webp',
  quality: number,
  maxBytes?: number
): Promise<Buffer> => {
  if (format === 'png') {
    return buffer;
  }
  if (format === 'webp') {
    return encodeWebp(buffer, quality, maxBytes);
  }
  return encodeJpeg(buffer, quality, maxBytes);
};

const captureFrame = async (message: CaptureMessage): Promise<HelperResponse> => {
  const tmpPath = path.join(
    os.tmpdir(),
    `aglit-cli-capture-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.png`
  );
  try {
    const timeoutMs =
      typeof message.timeoutMs === 'number' ? Math.max(1000, message.timeoutMs) : 8000;
    logInfo('Executing screencapture', { args: message.args, timeoutMs });
    await execFileAsync('screencapture', [...message.args, tmpPath], {
      timeout: timeoutMs,
      maxBuffer: 1024 * 256,
    });
    const rawBuffer = await fs.promises.readFile(tmpPath);
    if (!rawBuffer || rawBuffer.length === 0) {
      throw new Error('screencapture produced an empty buffer');
    }
    const converted = await convertBuffer(
      rawBuffer,
      message.format,
      message.quality,
      message.maxBytes
    );
    return {
      type: 'result',
      requestId: message.requestId,
      buffer: converted,
      format: message.format,
      byteLength: converted.length,
    };
  } catch (error) {
    const normalizedError =
      error instanceof Error
        ? { message: error.message, stack: error.stack, name: error.name }
        : { message: String(error) };
    logError('CLI capture failed', { error: normalizedError, args: message.args });
    return {
      type: 'error',
      requestId: message.requestId,
      error: {
        message: error instanceof Error ? error.message : String(error),
        code: (error as { code?: unknown })?.code,
      },
    };
  } finally {
    fs.promises.unlink(tmpPath).catch(() => undefined);
  }
};

const respond = (payload: HelperResponse) => {
  if (process.send) {
    process.send(payload, undefined, undefined, () => {
      process.disconnect?.();
      process.exit(payload.type === 'result' ? 0 : 1);
    });
  } else {
    const serialized =
      payload.type === 'result'
        ? JSON.stringify({
            type: payload.type,
            requestId: payload.requestId,
            byteLength: payload.byteLength,
          })
        : JSON.stringify(payload);
    process.stdout.write(`${serialized}\n`);
    process.exit(payload.type === 'result' ? 0 : 1);
  }
};

process.on('message', (message: CaptureMessage) => {
  if (!message || message.type !== 'capture') {
    respond({
      type: 'error',
      requestId: message?.requestId ?? 'unknown',
      error: { message: 'Invalid message payload' },
    });
    return;
  }

  captureFrame(message)
    .then(respond)
    .catch(error => {
      respond({
        type: 'error',
        requestId: message.requestId,
        error: { message: error instanceof Error ? error.message : String(error) },
      });
    });
});

process.on('disconnect', () => {
  process.exit(0);
});
