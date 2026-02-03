import { spawn, type ChildProcessWithoutNullStreams } from 'child_process';
import { randomUUID } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import * as readline from 'readline';

import { PathManager } from '../../../utils/path-manager';
import { withWindowsHideSpawn } from '../../../utils/subprocess';

type CameraCommandType = 'list' | 'start' | 'stop';

type CameraFrameEvent = {
  type: 'frame';
  streamId: string;
  path: string;
  width: number;
  height: number;
  timestamp: number;
};

type CameraSuccessResponse<T = unknown> = {
  type: 'success';
  requestId?: string;
  data?: T;
  message?: string;
};

type CameraErrorResponse = {
  type: 'error';
  requestId?: string;
  error: string;
};

type CameraHelperResponse = CameraFrameEvent | CameraSuccessResponse | CameraErrorResponse;

type PendingRequest = {
  resolve: (value: any) => void;
  reject: (reason?: unknown) => void;
  timer: NodeJS.Timeout;
};

export type CameraDevice = {
  id: string;
  name: string;
  position: string;
  isConnected: boolean;
  isSuspended: boolean;
};

export type CameraStartResponse = {
  streamId: string;
  deviceId: string;
  fps: number;
  width?: number;
  height?: number;
  outputDir: string;
};

export type CameraStopResponse = {
  streamId: string;
  stopped: boolean;
};

export class CameraCaptureWorker {
  private helperPath: string | null = null;
  private child: ChildProcessWithoutNullStreams | null = null;
  private rl: readline.Interface | null = null;
  private pending = new Map<string, PendingRequest>();
  private startPromise: Promise<void> | null = null;
  private frameHandler: ((event: CameraFrameEvent) => void) | null = null;
  private helperLogStream: fs.WriteStream | null = null;

  setFrameHandler(handler: ((event: CameraFrameEvent) => void) | null): void {
    this.frameHandler = handler;
  }

  private createHelperLogStream(): fs.WriteStream | null {
    try {
      const logDir = PathManager.getHelperLogDirectory();
      fs.mkdirSync(logDir, { recursive: true });
      return fs.createWriteStream(path.join(logDir, 'camera-capture-helper.log'), { flags: 'a' });
    } catch {
      return null;
    }
  }

  async listDevices(): Promise<CameraDevice[]> {
    const response = await this.sendCommand<CameraCommandType, { devices: CameraDevice[] }>('list');
    return response?.devices ?? [];
  }

  async startCapture(params: {
    streamId?: string;
    deviceId?: string;
    fps?: number;
    width?: number;
    height?: number;
    outputDir: string;
  }): Promise<CameraStartResponse> {
    const response = await this.sendCommand<'start', CameraStartResponse>('start', params);
    if (!response?.streamId) {
      throw new Error('Camera capture helper returned no streamId');
    }
    return response;
  }

  async stopCapture(streamId: string): Promise<CameraStopResponse> {
    const response = await this.sendCommand<'stop', CameraStopResponse>('stop', { streamId });
    return response ?? { streamId, stopped: false };
  }

  private resolveHelperPath(): string {
    if (this.helperPath && fs.existsSync(this.helperPath)) {
      return this.helperPath;
    }

    const candidates = PathManager.getCameraCaptureHelperCandidates();
    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) {
        this.helperPath = candidate;
        return candidate;
      }
    }

    const buildHint =
      process.platform === 'win32'
        ? 'Build the helper via `dotnet build packages/desktop-app/native/windows-camera-capture-helper/WindowsCameraCaptureHelper.csproj` or reinstall the desktop app.'
        : 'Build the helper via `swift build` in packages/desktop-app/native/camera-capture-helper or reinstall the desktop app.';

    throw new Error(
      [
        'Camera capture helper not found.',
        ...candidates.map(candidate => `- ${candidate}`),
        buildHint,
      ].join('\n')
    );
  }

  private async ensureProcess(): Promise<void> {
    if (this.child && !this.child.killed) {
      return;
    }

    if (this.startPromise) {
      return this.startPromise;
    }

    this.startPromise = new Promise<void>((resolve, reject) => {
      if (process.platform !== 'darwin' && process.platform !== 'win32') {
        reject(new Error('Camera capture helper is only available on macOS and Windows'));
        return;
      }

      const helperPath = this.resolveHelperPath();
      this.helperLogStream = this.createHelperLogStream();
      const child = spawn(helperPath, [], withWindowsHideSpawn({ stdio: 'pipe' }));
      if (!child.stdin || !child.stdout || !child.stderr) {
        reject(new Error('Camera capture helper streams unavailable'));
        return;
      }
      this.child = child as ChildProcessWithoutNullStreams;

      child.on('error', error => {
        this.cleanup(new Error(`Camera capture helper failed: ${error.message}`));
      });

      child.on('exit', code => {
        this.cleanup(new Error(`Camera capture helper exited with code ${code ?? 'unknown'}`));
      });

      if (child.stderr) {
        child.stderr.on('data', data => {
          this.helperLogStream?.write(data);
          const text = data.toString().trim();
          if (text.length > 0) {
            console.warn('[CameraCaptureWorker] helper stderr:', text);
          }
        });
      }

      if (!child.stdout) {
        this.cleanup(new Error('Camera capture helper stdout unavailable'));
        reject(new Error('Camera capture helper stdout unavailable'));
        return;
      }

      this.rl = readline.createInterface({ input: child.stdout });
      this.rl.on('line', line => this.handleResponse(line));

      resolve();
    });

    return this.startPromise;
  }

  private cleanup(error: Error): void {
    if (this.rl) {
      this.rl.removeAllListeners();
      this.rl.close();
      this.rl = null;
    }

    const child = this.child;
    if (child) {
      child.removeAllListeners();
      try {
        child.kill();
      } catch {
        // Ignore kill errors
      }
    }

    this.child = null;
    this.startPromise = null;
    if (this.helperLogStream) {
      this.helperLogStream.end();
      this.helperLogStream = null;
    }

    for (const [requestId, pending] of this.pending.entries()) {
      clearTimeout(pending.timer);
      pending.reject(error);
      this.pending.delete(requestId);
    }
  }

  private handleResponse(line: string): void {
    const trimmed = line.trim();
    if (!trimmed) {
      return;
    }

    let parsed: CameraHelperResponse;
    try {
      parsed = JSON.parse(trimmed) as CameraHelperResponse;
    } catch (error) {
      console.warn('[CameraCaptureWorker] Failed to parse helper output:', error);
      return;
    }

    if (parsed.type === 'frame') {
      this.frameHandler?.(parsed);
      return;
    }

    const requestId = parsed.requestId;
    if (!requestId) {
      return;
    }

    const pending = this.pending.get(requestId);
    if (!pending) {
      return;
    }

    clearTimeout(pending.timer);
    this.pending.delete(requestId);

    if (parsed.type === 'error') {
      pending.reject(new Error(parsed.error));
    } else {
      pending.resolve(parsed.data ?? {});
    }
  }

  private async sendCommand<T extends CameraCommandType, R>(
    type: T,
    payload?: Record<string, unknown>
  ): Promise<R> {
    await this.ensureProcess();

    const requestId = randomUUID();
    const command = {
      type,
      requestId,
      ...(payload ?? {}),
    };

    return new Promise<R>((resolve, reject) => {
      const child = this.child;
      if (!child || !child.stdin || child.killed) {
        reject(new Error('Camera capture helper unavailable'));
        return;
      }

      const timer = setTimeout(() => {
        this.pending.delete(requestId);
        reject(new Error('Camera capture helper timed out before responding'));
      }, 10000);
      timer.unref?.();

      this.pending.set(requestId, { resolve, reject, timer });

      try {
        child.stdin.write(`${JSON.stringify(command)}\n`);
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(requestId);
        reject(error);
      }
    });
  }
}
