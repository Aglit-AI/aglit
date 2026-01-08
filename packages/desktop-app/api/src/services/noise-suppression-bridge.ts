/**
 * Noise Suppression Bridge
 *
 * Provides DeepFilterNet-based noise suppression for voice audio.
 * Uses a persistent Python server for low-latency processing.
 *
 * Enable via: AGLIT_NOISE_SUPPRESSION=1
 */

import { spawn, spawnSync, ChildProcess } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as readline from 'readline';
import { randomUUID } from 'crypto';
import { PathManager } from '../utils/path-manager';

// ─── Configuration ───────────────────────────────────────────────────────────

/** Enable noise suppression (disabled by default until tested) */
export const NOISE_SUPPRESSION_ENABLED = process.env.AGLIT_NOISE_SUPPRESSION === '1';

/** Timeout for enhancement requests (ms) */
const REQUEST_TIMEOUT_MS = 30000;

/** Timeout for server startup (ms) */
const STARTUP_TIMEOUT_MS = 60000;

/** Max restart attempts */
const MAX_RESTARTS = 3;

// ─── Types ───────────────────────────────────────────────────────────────────

interface EnhanceRequest {
  id: string;
  audio_data?: string; // base64 (optional for ping/warmup commands)
  sample_rate?: number;
  cmd?: string;
}

interface EnhanceResponse {
  id: string;
  audio_data?: string; // base64
  time_ms?: number;
  error?: string;
  pong?: boolean;
  ready?: boolean;
}

interface PendingRequest {
  resolve: (response: EnhanceResponse) => void;
  reject: (error: Error) => void;
  timeout: NodeJS.Timeout;
}

// ─── Utility Functions ───────────────────────────────────────────────────────

function log(...args: unknown[]): void {
  console.log('🔇 [NoiseSuppression]', ...args);
}

function getVenvDir(): string {
  return path.join(PathManager.getUserDataPath(), 'python-venvs', 'deepfilter');
}

function getVenvPython(): string {
  return path.join(getVenvDir(), 'bin', 'python3');
}

/**
 * Find the preferred Python executable (3.11 or 3.12).
 */
function findPreferredPython(): string | null {
  const candidates: string[] = [];

  if (process.platform === 'darwin') {
    candidates.push(
      '/opt/homebrew/bin/python3.11',
      '/opt/homebrew/bin/python3.12',
      '/usr/local/bin/python3.11',
      '/usr/local/bin/python3.12'
    );
  }

  if (process.platform === 'linux') {
    candidates.push('/usr/bin/python3.11', '/usr/bin/python3.12');
  }

  candidates.push('python3.11', 'python3.12');

  for (const candidate of candidates) {
    try {
      const result = spawnSync(candidate, ['--version'], {
        encoding: 'utf8',
        timeout: 5000,
      });
      if (result.status === 0 && result.stdout) {
        return candidate;
      }
    } catch {
      // Try next
    }
  }

  return null;
}

function resolveServerPath(): string {
  const dir = __dirname;
  const candidates: string[] = [];

  // Development paths
  const cwd = process.cwd();
  if (cwd.endsWith('packages/desktop-app')) {
    candidates.push(path.resolve(cwd, 'api/scripts/deepfilter_server.py'));
  } else {
    candidates.push(path.resolve(cwd, 'packages/desktop-app/api/scripts/deepfilter_server.py'));
  }

  // Try PathManager for packaged app
  try {
    const appPath = PathManager.getAppInstallationPath();
    candidates.push(path.join(appPath, 'api/scripts/deepfilter_server.py'));
    candidates.push(path.join(appPath, 'scripts/deepfilter_server.py'));
  } catch {
    // PathManager may not be available
  }

  // Runtime paths
  candidates.push(
    path.resolve(dir, '../../scripts/deepfilter_server.py'),
    path.resolve(dir, '../../../scripts/deepfilter_server.py'),
    path.resolve(dir, '../scripts/deepfilter_server.py')
  );

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }

  return candidates[0];
}

// ─── DeepFilterServer Class ──────────────────────────────────────────────────

/**
 * Persistent DeepFilterNet server for low-latency noise suppression.
 */
class DeepFilterServer {
  private process: ChildProcess | null = null;
  private readline: readline.Interface | null = null;
  private isReady = false;
  private startPromise: Promise<void> | null = null;
  private pendingRequests = new Map<string, PendingRequest>();
  private restartCount = 0;

  /**
   * Ensure venv exists with DeepFilterNet installed.
   */
  private async ensureVenv(): Promise<string> {
    const venvDir = getVenvDir();
    const venvPython = getVenvPython();

    if (fs.existsSync(venvPython)) {
      return venvPython;
    }

    log('Creating DeepFilterNet venv...');

    const python = findPreferredPython();
    if (!python) {
      throw new Error('Python 3.11/3.12 not found');
    }

    // Create venv
    const createResult = spawnSync(python, ['-m', 'venv', venvDir], {
      encoding: 'utf8',
      timeout: 60000,
    });

    if (createResult.status !== 0) {
      throw new Error(`Failed to create venv: ${createResult.stderr}`);
    }

    // Install dependencies
    log('Installing DeepFilterNet...');
    const pipResult = spawnSync(
      venvPython,
      ['-m', 'pip', 'install', '--quiet', 'deepfilternet', 'scipy', 'torch'],
      {
        encoding: 'utf8',
        timeout: 300000, // 5 minutes for install
      }
    );

    if (pipResult.status !== 0) {
      throw new Error(`Failed to install dependencies: ${pipResult.stderr}`);
    }

    log('DeepFilterNet installed successfully');
    return venvPython;
  }

  /**
   * Start the DeepFilterNet server.
   */
  async start(): Promise<void> {
    if (this.startPromise) {
      return this.startPromise;
    }

    this.startPromise = this._start();
    return this.startPromise;
  }

  private async _start(): Promise<void> {
    return new Promise(async (resolve, reject) => {
      try {
        const venvPython = await this.ensureVenv();
        const scriptPath = resolveServerPath();

        if (!fs.existsSync(scriptPath)) {
          throw new Error(`Server script not found: ${scriptPath}`);
        }

        log(`Starting server: ${venvPython} ${scriptPath}`);

        this.process = spawn(venvPython, [scriptPath], {
          stdio: ['pipe', 'pipe', 'pipe'],
          env: { ...process.env, PYTHONUNBUFFERED: '1' },
        });

        this.readline = readline.createInterface({
          input: this.process.stdout!,
          crlfDelay: Infinity,
        });

        this.readline.on('line', line => {
          try {
            const response = JSON.parse(line) as EnhanceResponse & { status?: string };

            // Initial ready signal
            if (response.status === 'ready') {
              this.isReady = true;
              this.restartCount = 0;
              log('Server ready');
              resolve();
              return;
            }

            // Response to pending request
            const pending = this.pendingRequests.get(response.id);
            if (pending) {
              clearTimeout(pending.timeout);
              this.pendingRequests.delete(response.id);
              pending.resolve(response);
            }
          } catch {
            log(`Invalid response: ${line}`);
          }
        });

        this.process.stderr?.on('data', data => {
          const msg = data.toString().trim();
          if (msg) {
            log(`[Server] ${msg}`);
          }
        });

        this.process.on('error', err => {
          log(`Process error: ${err.message}`);
          this.cleanup();
          reject(err);
        });

        this.process.on('exit', (code, signal) => {
          log(`Process exited (code=${code}, signal=${signal})`);
          this.cleanup();

          // Reject pending requests
          for (const [id, pending] of this.pendingRequests) {
            clearTimeout(pending.timeout);
            pending.reject(new Error('Server process exited'));
          }
          this.pendingRequests.clear();

          // Attempt restart
          if (this.restartCount < MAX_RESTARTS && !signal) {
            this.restartCount++;
            log(`Attempting restart ${this.restartCount}/${MAX_RESTARTS}...`);
            this.startPromise = null;
            this.start().catch(console.error);
          }
        });

        // Startup timeout
        setTimeout(() => {
          if (!this.isReady) {
            log('Startup timeout');
            this.cleanup();
            reject(new Error('Server startup timeout'));
          }
        }, STARTUP_TIMEOUT_MS);
      } catch (err) {
        reject(err);
      }
    });
  }

  private cleanup(): void {
    if (this.readline) {
      try {
        this.readline.close();
      } catch {
        // Ignore
      }
      this.readline = null;
    }
    if (this.process) {
      try {
        this.process.kill();
      } catch {
        // Ignore
      }
      this.process = null;
    }
    this.isReady = false;
    this.startPromise = null;
  }

  /**
   * Enhance audio buffer using DeepFilterNet.
   *
   * @param audioBuffer PCM audio (16-bit signed int, mono)
   * @param sampleRate Sample rate (default 16000)
   * @returns Enhanced audio buffer
   */
  async enhance(audioBuffer: Buffer, sampleRate = 16000): Promise<{ audio: Buffer; timeMs: number }> {
    if (!this.isReady || !this.process) {
      await this.start();
    }

    const id = randomUUID();
    const audioB64 = audioBuffer.toString('base64');

    const request: EnhanceRequest = {
      id,
      audio_data: audioB64,
      sample_rate: sampleRate,
    };

    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pendingRequests.delete(id);
        reject(new Error('Enhancement request timeout'));
      }, REQUEST_TIMEOUT_MS);

      this.pendingRequests.set(id, {
        resolve: response => {
          if (response.error) {
            reject(new Error(response.error));
            return;
          }

          if (!response.audio_data) {
            reject(new Error('No audio data in response'));
            return;
          }

          const enhancedBuffer = Buffer.from(response.audio_data, 'base64');
          resolve({
            audio: enhancedBuffer,
            timeMs: response.time_ms || 0,
          });
        },
        reject,
        timeout,
      });

      try {
        this.process!.stdin!.write(JSON.stringify(request) + '\n');
      } catch (e: any) {
        clearTimeout(timeout);
        this.pendingRequests.delete(id);
        reject(new Error(`Failed to send request: ${e.message}`));
      }
    });
  }

  /**
   * Warm up the server by loading the model.
   */
  async warmup(): Promise<void> {
    if (!this.isReady || !this.process) {
      await this.start();
    }

    const id = randomUUID();
    const request: EnhanceRequest = { id, cmd: 'warmup' };

    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pendingRequests.delete(id);
        reject(new Error('Warmup timeout'));
      }, STARTUP_TIMEOUT_MS);

      this.pendingRequests.set(id, {
        resolve: response => {
          if (response.error) {
            reject(new Error(response.error));
          } else {
            log('Model warmed up');
            resolve();
          }
        },
        reject,
        timeout,
      });

      try {
        this.process!.stdin!.write(JSON.stringify(request) + '\n');
      } catch (e: any) {
        clearTimeout(timeout);
        this.pendingRequests.delete(id);
        reject(new Error(`Failed to send warmup: ${e.message}`));
      }
    });
  }

  /**
   * Check if server is responsive.
   */
  async ping(): Promise<boolean> {
    if (!this.isReady || !this.process) {
      return false;
    }

    try {
      const id = randomUUID();
      const request: EnhanceRequest = { id, cmd: 'ping' };

      return new Promise(resolve => {
        const timeout = setTimeout(() => {
          this.pendingRequests.delete(id);
          resolve(false);
        }, 5000);

        this.pendingRequests.set(id, {
          resolve: response => resolve(!!response.pong),
          reject: () => resolve(false),
          timeout,
        });

        this.process!.stdin!.write(JSON.stringify(request) + '\n');
      });
    } catch {
      return false;
    }
  }

  /**
   * Stop the server.
   */
  stop(): void {
    log('Stopping server...');
    this.cleanup();
  }
}

// ─── Singleton Instance ──────────────────────────────────────────────────────

let serverInstance: DeepFilterServer | null = null;

function getServer(): DeepFilterServer {
  if (!serverInstance) {
    serverInstance = new DeepFilterServer();
  }
  return serverInstance;
}

// ─── Public API ──────────────────────────────────────────────────────────────

/**
 * Enhance audio by suppressing background noise.
 *
 * @param audioBuffer PCM audio (16-bit signed int, mono)
 * @param sampleRate Sample rate (default 16000)
 * @returns Enhanced audio buffer and processing time
 */
export async function enhanceAudio(
  audioBuffer: Buffer,
  sampleRate = 16000
): Promise<{ audio: Buffer; timeMs: number }> {
  if (!NOISE_SUPPRESSION_ENABLED) {
    return { audio: audioBuffer, timeMs: 0 };
  }

  return getServer().enhance(audioBuffer, sampleRate);
}

/**
 * Warm up the noise suppression model.
 * Call during app startup for faster first enhancement.
 */
export async function prewarmNoiseSuppression(): Promise<void> {
  if (!NOISE_SUPPRESSION_ENABLED) {
    return;
  }

  log('Prewarming noise suppression...');
  await getServer().warmup();
}

/**
 * Check if noise suppression is available and responsive.
 */
export async function isNoiseSuppressionAvailable(): Promise<boolean> {
  if (!NOISE_SUPPRESSION_ENABLED) {
    return false;
  }

  return getServer().ping();
}

/**
 * Stop the noise suppression server.
 */
export function stopNoiseSuppression(): void {
  serverInstance?.stop();
  serverInstance = null;
}

/**
 * Check if noise suppression is enabled via config.
 */
export function isNoiseSuppressionEnabled(): boolean {
  return NOISE_SUPPRESSION_ENABLED;
}
