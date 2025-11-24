import { ChildProcess, fork } from 'child_process';
import { randomUUID } from 'crypto';
import * as fs from 'fs';
import path from 'path';
import { PathManager } from '../../utils/path-manager';

interface CliCaptureRequest {
  args: string[];
  format: 'png' | 'jpeg' | 'webp';
  quality: number;
  timeoutMs?: number;
  maxBytes?: number;
}

type CliCaptureResponse =
  | {
      type: 'result';
      requestId: string;
      buffer: Buffer;
      byteLength: number;
      format: string;
    }
  | {
      type: 'error';
      requestId: string;
      error: { message: string; code?: unknown };
    };

export class CliCaptureWorker {
  private helperPath: string | null = null;

  private resolveHelperPath(): string {
    if (this.helperPath && fs.existsSync(this.helperPath)) {
      return this.helperPath;
    }

    const candidates = PathManager.getCliCaptureHelperCandidates();
    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) {
        this.helperPath = candidate;
        return candidate;
      }
    }

    throw new Error(
      [
        'CLI capture helper not found. Expected at one of the following paths:',
        ...candidates.map(candidate => ` - ${candidate}`),
        'Re-run build scripts or reinstall the desktop app to restore runtime helpers.',
      ].join('\n')
    );
  }

  async capture(request: CliCaptureRequest): Promise<Buffer> {
    const helperPath = this.resolveHelperPath();
    const requestId = randomUUID();
    const child = fork(helperPath, [], {
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
      env: {
        ...process.env,
        AGLIT_SUPPRESS_STDIO_LOGS: '1',
      },
      serialization: 'advanced',
    });

    return new Promise<Buffer>((resolve, reject) => {
      let settled = false;
      const cleanup = () => {
        settled = true;
        timer?.unref?.();
        child.removeAllListeners();
        child.stderr?.removeAllListeners();
      };

      const timer = request.timeoutMs
        ? setTimeout(() => {
            if (settled) {
              return;
            }
            cleanup();
            child.kill('SIGKILL');
            reject(new Error(`CLI capture helper timed out after ${request.timeoutMs}ms`));
          }, request.timeoutMs + 250)
        : null;
      timer?.unref?.();

      child.stderr?.on('data', chunk => {
        const text = chunk?.toString?.();
        if (text && text.trim().length > 0) {
          console.warn('[CliCaptureWorker] helper stderr:', text.trim());
        }
      });

      child.once('error', error => {
        if (settled) {
          return;
        }
        cleanup();
        reject(error);
      });

      child.once('exit', code => {
        if (settled) {
          return;
        }
        cleanup();
        reject(
          new Error(`CLI capture helper exited before sending result (code: ${code ?? 'unknown'})`)
        );
      });

      const normalizeBuffer = (value: unknown): Buffer | null => {
        if (Buffer.isBuffer(value)) {
          return value;
        }
        if (value && typeof value === 'object') {
          const literal = value as { type?: string; data?: number[] };
          if (literal.type === 'Buffer' && Array.isArray(literal.data)) {
            return Buffer.from(literal.data);
          }
        }
        return null;
      };

      child.on('message', (message: CliCaptureResponse) => {
        if (!message || message.requestId !== requestId) {
          return;
        }
        if (message.type === 'error') {
          cleanup();
          const error = new Error(
            message.error?.message || 'CLI capture helper reported an unknown error'
          );
          (error as any).code = message.error?.code;
          reject(error);
          return;
        }
        const buffer = normalizeBuffer(message.buffer);
        if (!buffer) {
          cleanup();
          reject(new Error('CLI capture helper responded without a buffer payload'));
          return;
        }
        cleanup();
        resolve(buffer);
      });

      const payload = {
        type: 'capture' as const,
        requestId,
        args: request.args,
        format: request.format,
        quality: request.quality,
        timeoutMs: request.timeoutMs,
        maxBytes: request.maxBytes,
      };

      try {
        child.send(payload);
      } catch (error) {
        cleanup();
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }
}
