import { spawn, spawnSync, ChildProcess } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { PathManager } from '../utils/path-manager';
import { randomUUID } from 'crypto';
import * as readline from 'readline';

/**
 * STT Backend Selection
 * - 'whisper': Local mlx-whisper (Apple Silicon GPU), better accuracy, speaker diarization (default)
 * - 'moonshine': Faster but less accurate, not recommended for wake word detection
 */
const STT_BACKEND = (process.env.AGLIT_STT_BACKEND || 'whisper') as 'moonshine' | 'whisper';
const STT_LOG_ENABLED = false;

function sttLog(...args: unknown[]): void {
  if (!STT_LOG_ENABLED) return;
  console.log(...args);
}

function logResourceSnapshot(context: string): void {
  const usage = process.memoryUsage();
  const snapshot = {
    rssMb: Math.round(usage.rss / 1024 / 1024),
    heapUsedMb: Math.round(usage.heapUsed / 1024 / 1024),
    heapTotalMb: Math.round(usage.heapTotal / 1024 / 1024),
    externalMb: Math.round(usage.external / 1024 / 1024),
    freeMemMb: Math.round(os.freemem() / 1024 / 1024),
    totalMemMb: Math.round(os.totalmem() / 1024 / 1024),
  };
  console.warn(`⚠️ [STTServer] Resource snapshot (${context}):`, snapshot);
}

// Default STT model - must match Python server preload to avoid cold starts
// Use AGLIT_STT_MODEL env var to override (same as Python server)
const DEFAULT_STT_MODEL = (process.env.AGLIT_STT_MODEL || 'small') as
  | 'tiny'
  | 'base'
  | 'small'
  | 'medium'
  | 'large'
  | 'turbo';
const REQUIRE_STT_OWNER = process.env.AGLIT_SEPARATE_API === '1';
const IS_STT_OWNER = process.env.AGLIT_STT_OWNER === '1';

function getScriptPath(): string {
  if (STT_BACKEND === 'moonshine') {
    return process.env.MOONSHINE_SCRIPT || resolveMoonshineScriptPath();
  }
  return process.env.WHISPER_SCRIPT || resolveWhisperScriptPath();
}

function getSttPidFilePath(): string {
  return path.join(PathManager.getUserDataPath(), 'stt-server.pid');
}

function readSttPid(): number | null {
  try {
    const raw = fs.readFileSync(getSttPidFilePath(), 'utf8').trim();
    const pid = Number(raw);
    return Number.isFinite(pid) ? pid : null;
  } catch {
    return null;
  }
}

function writeSttPid(pid: number): void {
  try {
    fs.writeFileSync(getSttPidFilePath(), `${pid}\n`, 'utf8');
  } catch (err) {
    console.warn('⚠️ [STTServer] Failed to write pid file:', err);
  }
}

function clearSttPid(expectedPid?: number): void {
  try {
    const current = readSttPid();
    if (expectedPid && current && current !== expectedPid) return;
    fs.unlinkSync(getSttPidFilePath());
  } catch {
    // Ignore if missing.
  }
}

function isPidRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function killOtherServerProcesses(serverScript: string, keepPid?: number): void {
  try {
    const { spawnSync } = require('child_process');
    const result = spawnSync('pgrep', ['-f', serverScript], { encoding: 'utf8' });
    if (result.status !== 0 || !result.stdout) return;
    const pids = result.stdout
      .split(/\s+/)
      .map((value: string) => Number(value))
      .filter((value: number) => Number.isFinite(value) && value > 0 && value !== keepPid);
    if (pids.length === 0) return;
    for (const pid of pids) {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        // Ignore if it already exited.
      }
    }
    if (pids.length > 0) {
      console.warn(`⚠️ [STTServer] Killed stale server PIDs: ${pids.join(', ')}`);
    }
  } catch (err) {
    console.warn('⚠️ [STTServer] Failed to check for stale server processes:', err);
  }
}

function getVenvDir(): string {
  const venvNames: Record<string, string> = {
    moonshine: 'moonshine',
    whisper: 'whisper',
  };
  return path.join(
    PathManager.getAppInstallationPath(),
    'python-venvs',
    venvNames[STT_BACKEND] || 'whisper'
  );
}
function getVenvPython(): string {
  return path.join(getVenvDir(), 'bin', 'python3');
}

function isDiarizeVenvReady(pythonPath: string): boolean {
  try {
    const result = spawnSync(
      pythonPath,
      ['-c', 'import numpy, faster_whisper, resemblyzer, librosa, sklearn'],
      { encoding: 'utf8', timeout: 5000 }
    );
    return result.status === 0;
  } catch {
    return false;
  }
}

function getVenvPythonForInvocation(args: string[]): string {
  if (STT_BACKEND === 'whisper' && args.includes('--diarize-local')) {
    const diarizeDir = path.join(
      PathManager.getAppInstallationPath(),
      'python-venvs',
      'whisper-diarize-local'
    );
    const diarizePython = path.join(diarizeDir, 'bin', 'python3');
    if (fsExists(diarizePython) && isDiarizeVenvReady(diarizePython)) {
      return diarizePython;
    }
  }
  return getVenvPython();
}

function getDiarizeLocalPython(): string | null {
  const diarizeDir = path.join(
    PathManager.getAppInstallationPath(),
    'python-venvs',
    'whisper-diarize-local'
  );
  const diarizePython = path.join(diarizeDir, 'bin', 'python3');
  if (!fsExists(diarizePython)) {
    return null;
  }
  return diarizePython;
}

function isDiarizeLocalReady(): boolean {
  const diarizePython = getDiarizeLocalPython();
  if (!diarizePython) {
    return false;
  }
  return isDiarizeVenvReady(diarizePython);
}

/**
 * Get the appropriate model for the current STT backend.
 * Maps Whisper-only models to Moonshine equivalents when needed.
 */
function resolveModelForBackend(
  requestedModel?: 'tiny' | 'base' | 'small' | 'medium' | 'large' | 'turbo'
): string {
  const model = requestedModel || DEFAULT_STT_MODEL;

  if (STT_BACKEND === 'moonshine') {
    // Moonshine only supports 'tiny' and 'base'
    // Map larger Whisper models to 'base' (Moonshine's most accurate)
    if (model === 'small' || model === 'medium' || model === 'large' || model === 'turbo') {
      return 'base';
    }
  }

  return model;
}

/**
 * Find the preferred Python executable (3.11 or 3.12).
 * Python 3.13+ has issues with some dependencies used by mlx-whisper.
 * Returns the full path to the Python executable, or null if not found.
 */
function findPreferredPython(): string | null {
  const candidates: string[] = [];

  // macOS homebrew and system Python paths - prefer 3.11/3.12
  if (process.platform === 'darwin') {
    candidates.push('/opt/homebrew/bin/python3.11');
    candidates.push('/opt/homebrew/bin/python3.12');
    candidates.push(
      '/opt/homebrew/Cellar/python@3.11/3.11.5/Frameworks/Python.framework/Versions/3.11/bin/python3.11'
    );
    candidates.push(
      '/opt/homebrew/Cellar/python@3.12/3.12.0/Frameworks/Python.framework/Versions/3.12/bin/python3.12'
    );
    candidates.push('/Library/Frameworks/Python.framework/Versions/3.11/bin/python3.11');
    candidates.push('/Library/Frameworks/Python.framework/Versions/3.12/bin/python3.12');
    candidates.push('/usr/local/bin/python3.11');
    candidates.push('/usr/local/bin/python3.12');
  }

  // Linux paths
  if (process.platform === 'linux') {
    candidates.push('/usr/bin/python3.11');
    candidates.push('/usr/bin/python3.12');
  }

  // Generic - rely on PATH (last resort)
  candidates.push('python3.11');
  candidates.push('python3.12');

  for (const candidate of candidates) {
    try {
      const result = spawnSync(candidate, ['--version'], {
        encoding: 'utf8',
        timeout: 5000,
      });
      if (result.status === 0 && result.stdout) {
        const version = result.stdout.trim();
        sttLog(`🐍 [STTBridge] Found Python: ${candidate} (${version})`);
        return candidate;
      }
    } catch {
      // Candidate not available, try next
    }
  }

  return null;
}

let setupPromise: Promise<void> | null = null;

function resolveMoonshineScriptPath(): string {
  const dir = __dirname;
  const candidates: string[] = [];

  // Development paths - check if cwd is workspace root or package root
  const cwd = process.cwd();
  if (cwd.endsWith('packages/desktop-app')) {
    // Running from packages/desktop-app (electron dev mode)
    candidates.push(path.resolve(cwd, 'api/scripts/moonshine_transcribe.py'));
  } else {
    // Running from workspace root
    candidates.push(path.resolve(cwd, 'packages/desktop-app/api/scripts/moonshine_transcribe.py'));
  }

  // Try PathManager.getAppInstallationPath() for packaged app
  try {
    const appPath = PathManager.getAppInstallationPath();
    candidates.push(path.join(appPath, 'api/scripts/moonshine_transcribe.py'));
    candidates.push(path.join(appPath, 'scripts/moonshine_transcribe.py'));
  } catch {
    // PathManager may not be available yet
  }

  // Runtime/dist paths (for built/packaged application)
  candidates.push(
    path.resolve(dir, '../../scripts/moonshine_transcribe.py'),
    path.resolve(dir, '../../../scripts/moonshine_transcribe.py'),
    path.resolve(dir, '../../../../scripts/moonshine_transcribe.py'),
    path.resolve(dir, '../scripts/moonshine_transcribe.py')
  );

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }

  return candidates[0];
}

function resolveMoonshineServerPath(): string {
  const dir = __dirname;
  const candidates: string[] = [];

  // Development paths - check if cwd is workspace root or package root
  const cwd = process.cwd();
  if (cwd.endsWith('packages/desktop-app')) {
    // Running from packages/desktop-app (electron dev mode)
    candidates.push(path.resolve(cwd, 'api/scripts/moonshine_server.py'));
  } else {
    // Running from workspace root
    candidates.push(path.resolve(cwd, 'packages/desktop-app/api/scripts/moonshine_server.py'));
  }

  // Try PathManager.getAppInstallationPath() for packaged app
  try {
    const appPath = PathManager.getAppInstallationPath();
    candidates.push(path.join(appPath, 'api/scripts/moonshine_server.py'));
    candidates.push(path.join(appPath, 'scripts/moonshine_server.py'));
  } catch {
    // PathManager may not be available yet
  }

  // Runtime/dist paths (for built/packaged application)
  candidates.push(
    path.resolve(dir, '../../scripts/moonshine_server.py'),
    path.resolve(dir, '../../../scripts/moonshine_server.py'),
    path.resolve(dir, '../../../../scripts/moonshine_server.py'),
    path.resolve(dir, '../scripts/moonshine_server.py')
  );

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }

  return candidates[0];
}

function resolveWhisperServerPath(): string {
  const dir = __dirname;
  const candidates: string[] = [];

  // Development paths
  const cwd = process.cwd();
  if (cwd.endsWith('packages/desktop-app')) {
    candidates.push(path.resolve(cwd, 'api/scripts/whisper_server.py'));
  } else {
    candidates.push(path.resolve(cwd, 'packages/desktop-app/api/scripts/whisper_server.py'));
  }

  // Try PathManager.getAppInstallationPath() for packaged app
  try {
    const appPath = PathManager.getAppInstallationPath();
    candidates.push(path.join(appPath, 'api/scripts/whisper_server.py'));
    candidates.push(path.join(appPath, 'scripts/whisper_server.py'));
  } catch {
    // PathManager may not be available yet
  }

  // Runtime/dist paths
  candidates.push(
    path.resolve(dir, '../../scripts/whisper_server.py'),
    path.resolve(dir, '../../../scripts/whisper_server.py'),
    path.resolve(dir, '../../../../scripts/whisper_server.py'),
    path.resolve(dir, '../scripts/whisper_server.py')
  );

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }

  return candidates[0];
}

function resolveServerPath(): string {
  return STT_BACKEND === 'moonshine' ? resolveMoonshineServerPath() : resolveWhisperServerPath();
}

// ============================================================================
// Persistent STT Server (supports both Moonshine and Whisper)
// ============================================================================

interface MoonshineRequest {
  id: string;
  audio_path?: string;
  model?: string;
  language?: string;
  cmd?: 'ping' | 'shutdown';
}

interface MoonshineResponse {
  id: string;
  text?: string;
  language?: string;
  language_probability?: number;
  duration?: number;
  elapsed?: number;
  segments?: Array<{ start: number; end: number; text: string }>;
  error?: string;
  ready?: boolean;
  pong?: boolean;
  shutdown?: boolean;
  fatal?: boolean;
}

class MoonshineServer {
  private process: ChildProcess | null = null;
  private rl: readline.Interface | null = null;
  private stderrLines: string[] = [];
  private readonly maxStderrLines = 30;
  private consecutiveTimeouts = 0;
  private readonly maxConsecutiveTimeouts = 2;
  private lastRequestAt = 0;
  private pendingRequests: Map<
    string,
    {
      resolve: (response: MoonshineResponse) => void;
      reject: (error: Error) => void;
      timeout: NodeJS.Timeout;
    }
  > = new Map();
  private startPromise: Promise<void> | null = null;
  private isReady = false;
  private restartCount = 0;
  private maxRestarts = 3;

  async start(): Promise<void> {
    if (this.startPromise) {
      return this.startPromise;
    }

    this.startPromise = this._start();
    return this.startPromise;
  }

  private async _start(): Promise<void> {
    if (REQUIRE_STT_OWNER && !IS_STT_OWNER) {
      throw new Error(
        'STT server start blocked: AGLIT_SEPARATE_API is enabled and this process is not the STT owner.'
      );
    }

    // Kill any orphaned server processes from previous runs
    try {
      const { execSync } = require('child_process');
      const serverScript =
        STT_BACKEND === 'moonshine' ? 'moonshine_server.py' : 'whisper_server.py';
      execSync(`pkill -f "${serverScript}" 2>/dev/null || true`, { stdio: 'ignore' });
    } catch {
      // Ignore errors - no orphans to kill
    }

    const existingPid = readSttPid();
    if (existingPid && isPidRunning(existingPid)) {
      console.warn(`⚠️ [STTServer] Found existing pid ${existingPid}; killing it.`);
      try {
        process.kill(existingPid, 'SIGKILL');
      } catch {
        // Ignore if it already exited.
      }
      clearSttPid(existingPid);
    }

    // Ensure Python environment is ready
    await ensurePythonEnvironment();

    const serverPath = resolveServerPath();
    if (!fs.existsSync(serverPath)) {
      throw new Error(`STT server script not found at ${serverPath}`);
    }

    sttLog(`🎤 [STTServer] Starting persistent ${STT_BACKEND} server...`);
    console.log(`🎤 [STTServer] Spawn: ${getVenvPython()} ${serverPath} (backend=${STT_BACKEND})`);

    return new Promise((resolve, reject) => {
      this.process = spawn(getVenvPython(), [serverPath], {
        stdio: ['pipe', 'pipe', 'pipe'],
        env: { ...process.env },
      });
      console.log(`🎤 [STTServer] PID ${this.process.pid}`);
      if (this.process.pid) {
        writeSttPid(this.process.pid);
        killOtherServerProcesses(path.basename(serverPath), this.process.pid);
      }

      this.rl = readline.createInterface({
        input: this.process.stdout!,
        crlfDelay: Infinity,
      });

      this.rl.on('line', line => {
        try {
          // Pre-process line to handle NaN values which are not valid JSON
          const sanitizedLine = line.replace(/: NaN/g, ': null');
          const response: MoonshineResponse = JSON.parse(sanitizedLine);

          if (response.ready) {
            sttLog(
              `✅ [STTServer] Ready (preload: ${response.pong ? 'cached' : `${(response as any).preload_time?.toFixed(1)}s`})`
            );
            this.isReady = true;
            this.restartCount = 0;
            resolve();
            return;
          }

          if (response.fatal) {
            console.error(`❌ [STTServer] Fatal error: ${response.error}`);
            this.cleanup();
            reject(new Error(response.error || 'Fatal server error'));
            return;
          }

          const pending = this.pendingRequests.get(response.id);
          if (pending) {
            clearTimeout(pending.timeout);
            this.pendingRequests.delete(response.id);
            this.consecutiveTimeouts = 0;
            pending.resolve(response);
          }
        } catch (e) {
          console.warn(`⚠️ [STTServer] Invalid response: ${line}`);
        }
      });

      this.process.stderr?.on('data', (data: Buffer) => {
        const lines = data
          .toString()
          .split(/\r?\n/)
          .map(line => line.trim())
          .filter((line): line is string => Boolean(line));
        for (const line of lines) {
          this.stderrLines.push(line);
          if (/killed|oom|out of memory/i.test(line)) {
            console.warn(`⚠️ [STTServer] ${line}`);
          }
        }
        if (this.stderrLines.length > this.maxStderrLines) {
          this.stderrLines = this.stderrLines.slice(-this.maxStderrLines);
        }
        // Only log actual errors by default to keep logs lean.
        for (const line of lines) {
          if (line.toLowerCase().includes('error')) {
            sttLog(`🎤 [STTServer] ${line}`);
          }
        }
      });

      this.process.on('error', err => {
        console.error(`❌ [STTServer] Process error: ${err.message}`);
        this.cleanup();
        reject(err);
      });

      this.process.on('exit', (code, signal) => {
        sttLog(`🎤 [STTServer] Process exited (code=${code}, signal=${signal})`);
        if (signal === 'SIGKILL' || code === 137) {
          console.warn('⚠️ [STTServer] Process killed (possible OOM or OS kill).');
        }
        logResourceSnapshot('server-exit');
        clearSttPid(this.process?.pid || undefined);
        if (this.pendingRequests.size > 0) {
          console.warn(`⚠️ [STTServer] Pending requests: ${this.pendingRequests.size}`);
        }
        if (this.stderrLines.length > 0) {
          console.warn(`⚠️ [STTServer] Last stderr lines:\n${this.stderrLines.join('\n')}`);
        }
        this.cleanup();

        // Reject any pending requests
        for (const [id, pending] of this.pendingRequests) {
          clearTimeout(pending.timeout);
          pending.reject(new Error('Server process exited'));
        }
        this.pendingRequests.clear();

        // Try to restart if not shutting down
        if (this.restartCount < this.maxRestarts && !signal) {
          this.restartCount++;
          sttLog(`🎤 [STTServer] Attempting restart ${this.restartCount}/${this.maxRestarts}...`);
          this.startPromise = null;
          this.start().catch(console.error);
        }
      });

      // Timeout for initial startup - 3 minutes to allow for slow model downloads
      const startupTimeoutMs = parseInt(process.env.AGLIT_STT_STARTUP_TIMEOUT_MS || '300000', 10);
      setTimeout(() => {
        if (!this.isReady) {
          console.error(`❌ [STTServer] Startup timeout after ${startupTimeoutMs}ms`);
          logResourceSnapshot('startup-timeout');
          this.cleanup();
          reject(new Error('Server startup timeout'));
        }
      }, startupTimeoutMs);
    });
  }

  async transcribe(
    audioPath: string,
    model: string = DEFAULT_STT_MODEL,
    language?: string
  ): Promise<MoonshineResponse> {
    if (!this.isReady || !this.process) {
      await this.start();
    }

    const id = randomUUID();
    const request: MoonshineRequest = {
      id,
      audio_path: audioPath,
      model,
      language,
    };

    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pendingRequests.delete(id);
        this.consecutiveTimeouts += 1;
        logResourceSnapshot('request-timeout');
        if (this.consecutiveTimeouts >= this.maxConsecutiveTimeouts) {
          void this.shutdown();
        }
        reject(new Error('Transcription request timeout'));
      }, STT_REQUEST_TIMEOUT_MS);

      this.pendingRequests.set(id, { resolve, reject, timeout });

      try {
        this.lastRequestAt = Date.now();
        this.process!.stdin!.write(JSON.stringify(request) + '\n');
      } catch (e: any) {
        clearTimeout(timeout);
        this.pendingRequests.delete(id);
        reject(new Error(`Failed to send request: ${e.message}`));
      }
    });
  }

  /**
   * Transcribe directly from PCM buffer (16-bit, mono, 16kHz) - faster, skips file I/O
   * @param disableVad - If true, disables Whisper's internal VAD. Use when caller has already done VAD.
   */
  async transcribeBuffer(
    audioBuffer: Buffer,
    model: string = DEFAULT_STT_MODEL,
    language?: string,
    sampleRate: number = 16000,
    disableVad: boolean = false
  ): Promise<MoonshineResponse> {
    if (!this.isReady || !this.process) {
      await this.start();
    }

    const id = randomUUID();
    const audioData = audioBuffer.toString('base64');
    const request = {
      id,
      audio_data: audioData,
      model,
      language,
      sample_rate: sampleRate,
      disable_vad: disableVad,
    };

    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pendingRequests.delete(id);
        this.consecutiveTimeouts += 1;
        logResourceSnapshot('request-timeout-buffer');
        if (this.consecutiveTimeouts >= this.maxConsecutiveTimeouts) {
          void this.shutdown();
        }
        reject(new Error('Transcription request timeout'));
      }, STT_REQUEST_TIMEOUT_MS);

      this.pendingRequests.set(id, { resolve, reject, timeout });

      try {
        this.lastRequestAt = Date.now();
        this.process!.stdin!.write(JSON.stringify(request) + '\n');
      } catch (e: any) {
        clearTimeout(timeout);
        this.pendingRequests.delete(id);
        reject(new Error(`Failed to send request: ${e.message}`));
      }
    });
  }

  /**
   * Transcribe with streaming callbacks - uses persistent server for speed,
   * emits segments via callbacks for compatibility with streaming API.
   */
  async transcribeStreaming(
    audioPath: string,
    model: string = DEFAULT_STT_MODEL,
    language?: string,
    handlers?: {
      onInfo?: (info: { language?: string; duration?: number }) => void;
      onSegment?: (segment: { start: number; end: number; text: string }) => void;
      onDone?: () => void;
    }
  ): Promise<MoonshineResponse> {
    const response = await this.transcribe(audioPath, model, language);

    if (!response.error && handlers) {
      // Emit info
      handlers.onInfo?.({
        language: response.language,
        duration: response.duration,
      });

      // Emit segments
      if (response.segments) {
        for (const segment of response.segments) {
          handlers.onSegment?.(segment);
        }
      }

      // Signal done
      handlers.onDone?.();
    }

    return response;
  }

  async ping(): Promise<boolean> {
    if (!this.isReady || !this.process) {
      return false;
    }

    try {
      const id = randomUUID();
      const request: MoonshineRequest = { id, cmd: 'ping' };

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
   * Keep the model warm by running a quick inference on silent audio.
   * This prevents the first real transcription from being slow after idle.
   */
  async warmup(): Promise<boolean> {
    if (!this.isReady || !this.process) {
      return false;
    }

    try {
      const id = randomUUID();
      const request = { id, cmd: 'warmup' };

      return new Promise(resolve => {
        const timeout = setTimeout(() => {
          this.pendingRequests.delete(id);
          resolve(false);
        }, 60000); // 60 second timeout for warmup (model may need to reload)

        this.pendingRequests.set(id, {
          resolve: response => {
            const success = !!(response as any).warmup;
            resolve(success);
          },
          reject: () => resolve(false),
          timeout,
        });

        this.lastRequestAt = Date.now();
        this.process!.stdin!.write(JSON.stringify(request) + '\n');
      });
    } catch {
      return false;
    }
  }

  async shutdown(): Promise<void> {
    if (!this.process) return;

    try {
      const id = randomUUID();
      this.process.stdin!.write(JSON.stringify({ id, cmd: 'shutdown' }) + '\n');
    } catch {
      // Ignore
    }

    this.cleanup();
  }

  private cleanup(): void {
    this.isReady = false;
    this.startPromise = null;
    this.stderrLines = [];
    this.consecutiveTimeouts = 0;

    if (this.rl) {
      this.rl.close();
      this.rl = null;
    }

    if (this.process) {
      try {
        this.process.kill();
      } catch {
        // Ignore
      }
      this.process = null;
    }
  }

  get ready(): boolean {
    return this.isReady;
  }

  isIdle(minIdleMs: number): boolean {
    if (this.pendingRequests.size > 0) {
      return false;
    }
    return Date.now() - this.lastRequestAt >= minIdleMs;
  }

  hasPendingRequests(): boolean {
    return this.pendingRequests.size > 0;
  }
}

// Singleton instance - use global to survive hot-reloads in dev mode
// Without this, each hot-reload resets the module and loses the server reference
declare global {
  // eslint-disable-next-line no-var
  var __moonshineServer: MoonshineServer | undefined;
  // eslint-disable-next-line no-var
  var __moonshineServerStartupErrorLogged: boolean | undefined;
  // eslint-disable-next-line no-var
  var __moonshineExitHandlerRegistered: boolean | undefined;
}

function getMoonshineServer(): MoonshineServer {
  if (!global.__moonshineServer) {
    global.__moonshineServer = new MoonshineServer();
  }
  return global.__moonshineServer;
}

// Register exit handler to kill Python process on app exit (only once)
if (!global.__moonshineExitHandlerRegistered) {
  global.__moonshineExitHandlerRegistered = true;

  const cleanup = () => {
    if (global.__moonshineServer) {
      sttLog('🎤 [STTServer] Shutting down on process exit...');
      global.__moonshineServer.shutdown().catch(() => {});
    }
  };

  process.on('exit', cleanup);
  process.on('SIGINT', () => {
    cleanup();
    process.exit(0);
  });
  process.on('SIGTERM', () => {
    cleanup();
    process.exit(0);
  });
  process.on('beforeExit', cleanup);
}

// Track if we've already logged the server startup error to avoid spam
function isServerStartupErrorLogged(): boolean {
  return global.__moonshineServerStartupErrorLogged === true;
}

function setServerStartupErrorLogged(): void {
  global.__moonshineServerStartupErrorLogged = true;
}

// Use persistent server for both Moonshine and Whisper transcription
const USE_PERSISTENT_SERVER = true;
const STT_REQUEST_TIMEOUT_MS = parseInt(process.env.AGLIT_STT_REQUEST_TIMEOUT_MS || '45000', 10);
const RETRYABLE_SERVER_ERRORS = [
  'Server process exited',
  'Transcription request timeout',
  'Failed to send request',
  'Server startup timeout',
];

function isRetryableServerError(error: string | undefined): boolean {
  if (!error) return false;
  return RETRYABLE_SERVER_ERRORS.some(fragment => error.includes(fragment));
}

function getBufferDurationMs(audioBuffer: Buffer, sampleRate = 16000, bytesPerSample = 2): number {
  const frames = Math.floor(audioBuffer.length / bytesPerSample);
  return Math.round((frames / sampleRate) * 1000);
}

function getAudioPathInfo(audioPath: string): { sizeBytes: number } | null {
  try {
    const stats = fs.statSync(audioPath);
    return { sizeBytes: stats.size };
  } catch {
    return null;
  }
}

function resolveWhisperScriptPath(): string {
  const dir = __dirname;
  const candidates: string[] = [];

  // Try PathManager.getAppInstallationPath() first (most reliable)
  try {
    const appPath = PathManager.getAppInstallationPath();
    candidates.push(path.join(appPath, 'scripts/whisper_transcribe.py'));
    candidates.push(path.join(appPath, 'api/scripts/whisper_transcribe.py'));
  } catch {
    // PathManager may not be available yet
  }

  // Runtime/dist paths (for built/packaged application)
  candidates.push(
    path.resolve(dir, '../../scripts/whisper_transcribe.py'),
    path.resolve(dir, '../../../scripts/whisper_transcribe.py'),
    path.resolve(dir, '../../../../scripts/whisper_transcribe.py'),
    path.resolve(dir, '../scripts/whisper_transcribe.py')
  );

  // Development paths
  candidates.push(
    path.resolve(process.cwd(), 'packages/desktop-app/api/scripts/whisper_transcribe.py'),
    path.resolve(process.cwd(), 'scripts/whisper_transcribe.py')
  );

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }

  return candidates[0];
}

function resolveInstaller(): string | null {
  const installerNames: Record<string, string> = {
    moonshine: 'install-moonshine.js',
    whisper: 'install-whisper.js',
  };
  const installerName = installerNames[STT_BACKEND] || 'install-whisper.js';
  const dir = __dirname;
  const candidates: string[] = [];

  // Try PathManager.getAppInstallationPath() first (most reliable)
  try {
    const appPath = PathManager.getAppInstallationPath();
    candidates.push(path.join(appPath, `scripts/${installerName}`));
  } catch {
    // PathManager may not be available yet
  }

  // Runtime/dist paths (for built/packaged application)
  candidates.push(
    path.resolve(dir, `../../scripts/${installerName}`),
    path.resolve(dir, `../../../scripts/${installerName}`),
    path.resolve(dir, `../../../../scripts/${installerName}`),
    path.resolve(dir, `../scripts/${installerName}`)
  );

  // Development paths
  candidates.push(
    path.resolve(process.cwd(), `scripts/${installerName}`),
    path.resolve(process.cwd(), `../../../scripts/${installerName}`)
  );

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }

  return null;
}

/**
 * Check if Python environment is ready using async spawn (non-blocking)
 */
async function isPythonEnvReady(timeoutMs?: number): Promise<boolean> {
  if (!fs.existsSync(getVenvPython())) {
    return false;
  }

  // Check for the appropriate backend module
  // Moonshine supports both transformers (preferred) and moonshine_onnx (fallback)
  const checkCommands: Record<string, string> = {
    moonshine:
      'try:\n' +
      '  from transformers import MoonshineForConditionalGeneration; print("ok")\n' +
      'except ImportError:\n' +
      '  import moonshine_onnx; print("ok")',
    whisper: 'import mlx_whisper; print("ok")',
  };
  const checkCommand = checkCommands[STT_BACKEND] || checkCommands.whisper;

  const effectiveTimeoutMs =
    typeof timeoutMs === 'number' ? timeoutMs : STT_BACKEND === 'whisper' ? 15000 : 5000;

  return new Promise(resolve => {
    const proc = spawn(getVenvPython(), ['-c', checkCommand], {
      timeout: effectiveTimeoutMs,
    });

    let resolved = false;
    const cleanup = (result: boolean) => {
      if (!resolved) {
        resolved = true;
        resolve(result);
      }
    };

    proc.on('close', code => cleanup(code === 0));
    proc.on('error', () => cleanup(false));

    // Fallback timeout
    setTimeout(() => cleanup(false), effectiveTimeoutMs + 1000);
  });
}

// Track installation failures to prevent infinite retries
function getInstallFailureMarker(): string {
  return path.join(getVenvDir(), '.install-failed');
}

function getInstallLockPath(): string {
  return path.join(getVenvDir(), '.install-lock');
}

function acquireInstallLock(maxWaitMs: number = 2 * 60 * 1000): () => void {
  const lockPath = getInstallLockPath();
  const start = Date.now();

  while (true) {
    try {
      fs.mkdirSync(getVenvDir(), { recursive: true });
      const fd = fs.openSync(lockPath, 'wx');
      fs.writeFileSync(
        fd,
        JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() })
      );
      fs.closeSync(fd);
      return () => {
        try {
          if (fs.existsSync(lockPath)) {
            fs.unlinkSync(lockPath);
          }
        } catch {
          // Ignore cleanup errors
        }
      };
    } catch {
      // Lock exists. If it's stale, remove it.
      try {
        const stat = fs.statSync(lockPath);
        const ageMs = Date.now() - stat.mtimeMs;
        if (ageMs > maxWaitMs) {
          fs.unlinkSync(lockPath);
          continue;
        }
      } catch {
        // Ignore and keep waiting
      }

      if (Date.now() - start > maxWaitMs) {
        throw new Error('Timed out waiting for STT install lock.');
      }

      // Small sleep before retrying.
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500);
    }
  }
}

function hasInstallationFailed(): boolean {
  const marker = getInstallFailureMarker();
  if (!fs.existsSync(marker)) {
    return false;
  }
  // Check if marker is less than 24 hours old (allow retry after a day)
  try {
    const stat = fs.statSync(marker);
    const ageMs = Date.now() - stat.mtimeMs;
    const oneDayMs = 24 * 60 * 60 * 1000;
    return ageMs < oneDayMs;
  } catch {
    return false;
  }
}

function readInstallationFailureDetails(): { error?: string; timestamp?: string } | null {
  const marker = getInstallFailureMarker();
  if (!fs.existsSync(marker)) {
    return null;
  }
  try {
    const raw = fs.readFileSync(marker, 'utf8');
    const parsed = JSON.parse(raw) as { error?: string; timestamp?: string };
    return parsed;
  } catch {
    return null;
  }
}

function markInstallationFailed(error: string): void {
  try {
    fs.mkdirSync(getVenvDir(), { recursive: true });
    fs.writeFileSync(
      getInstallFailureMarker(),
      JSON.stringify({ error, timestamp: new Date().toISOString() }),
      'utf8'
    );
  } catch {
    // Ignore
  }
}

function clearInstallationFailure(): void {
  try {
    const marker = getInstallFailureMarker();
    if (fs.existsSync(marker)) {
      fs.unlinkSync(marker);
    }
  } catch {
    // Ignore
  }
}

async function ensurePythonEnvironment(): Promise<void> {
  // Return existing setup promise if already in progress
  if (setupPromise) {
    return setupPromise;
  }

  // Check if environment already exists and is ready (async, non-blocking)
  if (await isPythonEnvReady()) {
    clearInstallationFailure(); // Clear any old failure markers
    return; // Environment is ready
  }

  // Check if installation previously failed (don't retry for 24 hours)
  if (hasInstallationFailed()) {
    // One more readiness check with a longer timeout before giving up.
    if (await isPythonEnvReady(20000)) {
      clearInstallationFailure();
      return;
    }
    const details = readInstallationFailureDetails();
    if (details?.error) {
      console.warn(
        `⚠️ [STTBridge] Previous ${STT_BACKEND} install failed: ${details.error} (${details.timestamp ?? 'unknown time'})`
      );
    }
    console.warn(
      `⚠️ [STTBridge] ${STT_BACKEND} installation previously failed. ` +
        `Delete ${getInstallFailureMarker()} to retry.`
    );
    throw new Error(`${STT_BACKEND} installation previously failed. See logs for details.`);
  }

  const backendNames: Record<string, string> = {
    moonshine: 'Moonshine',
    whisper: 'Whisper',
  };
  const backendName = backendNames[STT_BACKEND] || 'Whisper';

  // Create the setup promise
  setupPromise = (async () => {
    const releaseLock = acquireInstallLock();
    try {
      sttLog(`🔧 Setting up ${backendName} environment...`);

      // Try to use the installer script if available
      const installerPath = resolveInstaller();
      if (installerPath) {
        sttLog(`📦 Using ${backendName} installer script...`);
        const timeoutMs = 600000; // 10 minutes for installation
        const installResult = spawnSync('node', [installerPath], {
          encoding: 'utf8',
          timeout: timeoutMs,
          stdio: 'inherit', // Show output in real-time
        });

        if (installResult.status === 0) {
          sttLog(`✅ ${backendName} installed successfully via installer script`);
          return;
        } else {
          console.warn('⚠️ Installer script failed, falling back to manual installation');
        }
      } else {
        sttLog('⚠️ Installer script not found, using manual installation');
      }

      // Fallback to manual installation
      await manualInstallation();
    } catch (error: any) {
      setupPromise = null; // Reset so it can be retried
      // Mark installation as failed to prevent infinite retries
      markInstallationFailed(error?.message || String(error));
      console.error(
        `❌ [STTBridge] ${backendName} installation failed. ` +
          `Will not retry for 24 hours. Set AGLIT_STT_BACKEND=moonshine as fallback.`
      );
      throw error;
    } finally {
      releaseLock();
    }
  })();

  return setupPromise;
}

async function manualInstallation(): Promise<void> {
  const backendNames: Record<string, string> = {
    moonshine: 'Moonshine',
    whisper: 'Whisper',
  };
  const backendName = backendNames[STT_BACKEND] || 'Whisper';
  sttLog(`🔧 Manual ${backendName} installation...`);

  // Find Python 3.11 or 3.12 (preferred for compatibility)
  // Python 3.13+ has issues with some dependencies (e.g., espeakng-loader for Kokoro)
  let systemPython = findPreferredPython();
  if (!systemPython) {
    // Fall back to generic python3 (may be 3.13+)
    systemPython = process.env.PYTHON3 || 'python3';
    console.warn(
      `⚠️ [STTBridge] Python 3.11/3.12 not found, falling back to ${systemPython}. ` +
        `For best compatibility, install Python 3.11 or 3.12.`
    );
  }

  // Verify Python is available
  const pythonCheck = spawnSync(systemPython, ['--version'], { encoding: 'utf8' });
  if (pythonCheck.status !== 0) {
    throw new Error(
      `Python not found. Please install Python 3.11 or 3.12 (tried: ${systemPython})`
    );
  }
  sttLog(`🐍 [STTBridge] Using Python: ${systemPython} (${pythonCheck.stdout?.trim()})`);

  // Create venv directory
  fs.mkdirSync(getVenvDir(), { recursive: true });

  const venvPython = getVenvPython();
  if (!fs.existsSync(venvPython)) {
    // Create virtual environment
    sttLog('📦 Creating virtual environment...');
    const venvResult = spawnSync(systemPython, ['-m', 'venv', getVenvDir()], {
      encoding: 'utf8',
      timeout: 30000,
    });

    if (venvResult.status !== 0) {
      const stderr = venvResult.stderr?.trim();
      const stdout = venvResult.stdout?.trim();
      const errorMessage = [
        'Failed to create virtual environment.',
        stderr ? `stderr: ${stderr}` : null,
        stdout ? `stdout: ${stdout}` : null,
      ]
        .filter(Boolean)
        .join(' ');
      throw new Error(errorMessage);
    }
  } else {
    sttLog(`📦 Using existing virtual environment at ${getVenvDir()}`);
  }

  if (STT_BACKEND === 'moonshine') {
    // Install moonshine-onnx (5-15x faster than Whisper, lower memory)
    sttLog('📥 Installing Moonshine ONNX (this may take a minute)...');
    const installResult = spawnSync(
      getVenvPython(),
      [
        '-m',
        'pip',
        'install',
        '--quiet',
        'useful-moonshine-onnx@git+https://github.com/usefulsensors/moonshine.git#subdirectory=moonshine-onnx',
      ],
      {
        encoding: 'utf8',
        timeout: 300000, // 5 minutes for installation
      }
    );

    if (installResult.status !== 0) {
      const stderr = installResult.stderr?.trim();
      const stdout = installResult.stdout?.trim();
      throw new Error(
        `Failed to install moonshine-onnx.` +
          (stderr ? ` stderr: ${stderr}` : '') +
          (stdout ? ` stdout: ${stdout}` : '')
      );
    }

    // Verify installation
    const verifyResult = spawnSync(getVenvPython(), ['-c', 'import moonshine_onnx; print("ok")'], {
      encoding: 'utf8',
      timeout: 5000,
    });

    if (verifyResult.status !== 0) {
      const stderr = verifyResult.stderr?.trim();
      const stdout = verifyResult.stdout?.trim();
      throw new Error(
        `Failed to verify moonshine-onnx installation.` +
          (stderr ? ` stderr: ${stderr}` : '') +
          (stdout ? ` stdout: ${stdout}` : '')
      );
    }

    sttLog('✅ Moonshine ONNX Python environment ready');
  } else {
    // Install mlx-whisper (Apple Silicon GPU acceleration)
    sttLog('📥 Installing mlx-whisper (this may take a few minutes)...');
    const installResult = spawnSync(
      getVenvPython(),
      ['-m', 'pip', 'install', '--quiet', 'mlx-whisper'],
      {
        encoding: 'utf8',
        timeout: 300000, // 5 minutes for installation
      }
    );

    if (installResult.status !== 0) {
      const stderr = installResult.stderr?.trim();
      const stdout = installResult.stdout?.trim();
      throw new Error(
        `Failed to install mlx-whisper.` +
          (stderr ? ` stderr: ${stderr}` : '') +
          (stdout ? ` stdout: ${stdout}` : '')
      );
    }

    // Verify installation (mlx_whisper import can be slow with GPU init)
    const verifyResult = spawnSync(getVenvPython(), ['-c', 'import mlx_whisper; print("ok")'], {
      encoding: 'utf8',
      timeout: 300000, // 5 minutes - GPU init can be very slow
    });

    if (verifyResult.status !== 0) {
      const stderr = verifyResult.stderr?.trim();
      const stdout = verifyResult.stdout?.trim();
      const signal = verifyResult.signal;
      throw new Error(
        `Failed to verify mlx-whisper installation (status=${verifyResult.status}, signal=${signal}).` +
          (stderr ? ` stderr: ${stderr}` : '') +
          (stdout ? ` stdout: ${stdout}` : '')
      );
    }

    sttLog('✅ MLX-Whisper Python environment ready (Apple Silicon GPU)');
  }
}

interface WhisperInvocationOptions {
  args: string[];
  cwd?: string;
}

interface WhisperInvocationResult<T> {
  data?: T;
  error?: string;
}

type WhisperStreamHandler<T> = (payload: T) => void;

interface WhisperStreamingOptions<T> extends WhisperInvocationOptions {
  onData: WhisperStreamHandler<T>;
}

async function runPythonScriptStreaming<T>(
  options: WhisperStreamingOptions<T>
): Promise<WhisperInvocationResult<null>> {
  try {
    await ensurePythonEnvironment();
  } catch (error: any) {
    return { error: `Failed to set up Python environment: ${error.message}` };
  }

  return new Promise(resolve => {
    if (!fsExists(getScriptPath())) {
      resolve({ error: `Whisper helper script not found at ${getScriptPath()}` });
      return;
    }

    const python = spawn(getVenvPython(), [getScriptPath(), ...options.args], {
      cwd: options.cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env },
    });

    let stderr = '';
    let killed = false;
    let buffer = '';
    const baseTimeoutMs = Number(process.env.AGLIT_WHISPER_TIMEOUT_MS) || 120000; // 2 minutes for first load
    const diarizeTimeoutMs = Number(process.env.AGLIT_WHISPER_DIARIZE_TIMEOUT_MS) || 300000; // 5 minutes for diarization
    const timeoutMs = options.args.includes('--diarize-local') ? diarizeTimeoutMs : baseTimeoutMs;
    const timeout = setTimeout(() => {
      if (!killed) {
        killed = true;
        python.kill('SIGTERM');
        console.warn(`⚠️ [WhisperBridge] Python streaming timed out after ${timeoutMs}ms`);
        resolve({ error: 'Transcription timed out' });
      }
    }, timeoutMs);

    python.stdout.setEncoding('utf8');
    python.stdout.on('data', chunk => {
      buffer += chunk;
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        try {
          const parsed = JSON.parse(trimmed) as T;
          options.onData(parsed);
        } catch (error) {
          console.warn('⚠️ [WhisperBridge] Failed to parse streaming chunk:', error);
        }
      }
    });

    python.stderr.setEncoding('utf8');
    python.stderr.on('data', chunk => {
      stderr += chunk;
      // Log stderr in real-time for debugging
      if (chunk.trim()) {
        sttLog(`[STT:stderr] ${chunk.trim()}`);
      }
    });

    python.on('close', code => {
      if (killed) {
        return;
      }
      clearTimeout(timeout);
      if (code !== 0 && code !== null) {
        const message = stderr.trim() || `Python exited with code ${code}`;
        resolve({ error: message });
        return;
      }
      resolve({ data: null });
    });

    python.on('error', error => {
      console.error('❌ [WhisperBridge] Failed to start Python process:', error);
      resolve({ error: String(error) });
    });
  });
}

async function runPythonScript<T>(
  options: WhisperInvocationOptions
): Promise<WhisperInvocationResult<T>> {
  // Ensure Python environment is set up before running
  try {
    await ensurePythonEnvironment();
  } catch (error: any) {
    return { error: `Failed to set up Python environment: ${error.message}` };
  }

  return new Promise(resolve => {
    const scriptPath = getScriptPath();
    const pythonPath = getVenvPythonForInvocation(options.args);

    sttLog(`🐍 [STTBridge] Running: ${pythonPath} ${scriptPath} ${options.args.join(' ')}`);

    if (!fsExists(scriptPath)) {
      resolve({ error: `Whisper helper script not found at ${scriptPath}` });
      return;
    }

    const python = spawn(pythonPath, [scriptPath, ...options.args], {
      cwd: options.cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env },
    });

    let stdout = '';
    let stderr = '';
    let killed = false;

    const baseTimeoutMs = Number(process.env.AGLIT_WHISPER_TIMEOUT_MS) || 120000; // 2 minutes for first load
    const diarizeTimeoutMs = Number(process.env.AGLIT_WHISPER_DIARIZE_TIMEOUT_MS) || 300000; // 5 minutes for diarization
    const timeoutMs = options.args.includes('--diarize-local') ? diarizeTimeoutMs : baseTimeoutMs;
    // Timeout after configured interval to prevent hanging
    const timeout = setTimeout(() => {
      if (!killed) {
        killed = true;
        python.kill('SIGTERM');
        console.warn(`⚠️ [WhisperBridge] Python process timed out after ${timeoutMs}ms`);
        resolve({ error: 'Transcription timed out' });
      }
    }, timeoutMs);

    python.stdout.setEncoding('utf8');
    python.stdout.on('data', chunk => {
      stdout += chunk;
    });

    python.stderr.setEncoding('utf8');
    python.stderr.on('data', chunk => {
      stderr += chunk;
    });

    python.on('close', code => {
      if (killed) {
        return;
      }
      // Only treat stderr as warning/error if exit code is non-zero
      // Whisper writes download progress to stderr, which is normal
      if (code !== 0 && code !== null) {
        console.warn(`⚠️ [WhisperBridge] Python exited with code ${code}`);
        if (stderr.trim().length > 0) {
          console.warn('⚠️ [WhisperBridge] Python stderr:', stderr.trim());
        }
        const trimmedStdout = stdout.trim();
        if (trimmedStdout) {
          try {
            const parsed = JSON.parse(trimmedStdout) as { error?: string };
            if (parsed?.error) {
              resolve({ error: parsed.error });
              return;
            }
          } catch {
            // Ignore parse failures; fall back to stderr message.
          }
        }
        const message = stderr.trim() || `Python exited with code ${code}`;
        resolve({ error: message });
        return;
      }

      const trimmed = stdout.trim();

      if (!trimmed) {
        resolve({ error: 'Python helper returned no data' });
        return;
      }

      try {
        const parsed = JSON.parse(trimmed) as T;
        if ((parsed as any)?.error) {
          const errorMessage = String((parsed as any).error);
          console.warn('⚠️ [WhisperBridge] Python error:', errorMessage);
          resolve({ error: errorMessage });
          return;
        }
        resolve({ data: parsed });
      } catch (error) {
        console.error('❌ [WhisperBridge] Failed to parse Python output:', error);
        resolve({ error: 'Failed to parse Whisper helper output' });
      }
    });

    python.on('error', error => {
      console.error('❌ [WhisperBridge] Failed to start Python process:', error);
      resolve({ error: String(error) });
    });
  });
}

function fsExists(targetPath: string): boolean {
  try {
    return fs.existsSync(targetPath);
  } catch {
    return false;
  }
}

export interface WhisperTranscriptionSegment {
  start: number;
  end: number;
  text: string;
}

export interface WhisperTranscriptionResult {
  text: string;
  language?: string;
  language_probability?: number;
  segments: WhisperTranscriptionSegment[];
}

// ============================================================================
// Transcription Quality Filtering
// ============================================================================

/**
 * Minimum language detection confidence threshold.
 * Below this, transcription is likely unreliable.
 */
const MIN_LANGUAGE_CONFIDENCE = 0.35;

/**
 * Confidence thresholds for filtering unreliable transcriptions.
 * These are based on segment-level metrics from Whisper.
 */
const MAX_NO_SPEECH_PROB = 0.6; // If avg no_speech_prob > 0.6, likely hallucination
const MIN_AVG_LOGPROB = -2.0; // If avg_logprob < -2.0, very low confidence

/**
 * Filter and validate transcription result using confidence scores.
 * Returns cleaned result, or empty text if unreliable.
 */
function filterTranscriptionResult(
  result: WhisperTranscriptionResult,
  languageProbability?: number
): WhisperTranscriptionResult {
  // Check language confidence
  const confidence = languageProbability ?? result.language_probability ?? 1.0;

  if (confidence < MIN_LANGUAGE_CONFIDENCE) {
    sttLog(
      `⚠️ [STTBridge] Low language confidence (${(confidence * 100).toFixed(0)}%) - rejecting`
    );
    return {
      ...result,
      text: '',
      segments: [],
    };
  }

  // Check segment-level confidence scores
  const segments = result.segments || [];
  if (segments.length > 0) {
    // Calculate average no_speech_prob and avg_logprob across segments
    let totalNoSpeechProb = 0;
    let totalAvgLogprob = 0;
    let hasConfidenceScores = false;

    for (const seg of segments) {
      const segAny = seg as any; // Segments may have no_speech_prob and avg_logprob
      if (typeof segAny.no_speech_prob === 'number') {
        totalNoSpeechProb += segAny.no_speech_prob;
        hasConfidenceScores = true;
      }
      if (typeof segAny.avg_logprob === 'number') {
        totalAvgLogprob += segAny.avg_logprob;
      }
    }

    if (hasConfidenceScores) {
      const avgNoSpeechProb = totalNoSpeechProb / segments.length;
      const avgLogprob = totalAvgLogprob / segments.length;

      if (avgNoSpeechProb > MAX_NO_SPEECH_PROB) {
        sttLog(
          `⚠️ [STTBridge] High no_speech_prob (${(avgNoSpeechProb * 100).toFixed(0)}%) - rejecting: "${result.text.slice(0, 50)}..."`
        );
        return {
          ...result,
          text: '',
          segments: [],
        };
      }

      if (avgLogprob < MIN_AVG_LOGPROB) {
        sttLog(
          `⚠️ [STTBridge] Low avg_logprob (${avgLogprob.toFixed(2)}) - rejecting: "${result.text.slice(0, 50)}..."`
        );
        return {
          ...result,
          text: '',
          segments: [],
        };
      }
    }
  }

  return result;
}

export interface TranscribeOptions {
  /**
   * Model size to use for transcription.
   * - Moonshine: 'tiny' (27M params) or 'base' (62M params)
   * - Whisper: 'tiny', 'base', 'small', 'medium', 'large', 'turbo'
   *
   * If using Moonshine backend with a Whisper-only model (small/medium/large/turbo),
   * it will fall back to 'base'.
   */
  model?: 'tiny' | 'base' | 'small' | 'medium' | 'large' | 'turbo';
  language?: string;
  /** Enable speaker diarization (identifies different speakers) - Whisper only */
  diarize?: boolean;
  /** Number of speakers (if known) - helps clustering accuracy - Whisper only */
  numSpeakers?: number;
  /** Skip confidence-based filtering (useful for wake word detection where we tolerate lower confidence) */
  skipConfidenceFilter?: boolean;
}

export interface WhisperSpeakerSegment {
  start: number;
  end: number;
  text: string;
  speaker: string; // e.g., "SPEAKER_00"
}

export interface WhisperDiarizedResult {
  text: string; // Full text with [SPEAKER_XX]: prefixes
  language?: string;
  speakers: string[]; // List of unique speakers
  speaker_count: number;
  segments: WhisperSpeakerSegment[];
  speaker_embeddings?: Record<string, number[]>;
  diarization_backend?: string;
}

/**
 * Transcribe audio file to text using STT (Moonshine or Whisper)
 *
 * @param audioPath - Path to audio file (supports mp3, wav, webm, flac, etc.)
 * @param options - Transcription options
 * @returns Transcription result with text, language, and segments
 */
export async function transcribeAudio(
  audioPath: string,
  options: TranscribeOptions = {}
): Promise<WhisperInvocationResult<WhisperTranscriptionResult>> {
  // Use persistent server for faster Moonshine transcription
  if (USE_PERSISTENT_SERVER) {
    try {
      // Use Moonshine persistent server
      const server = getMoonshineServer();
      let response = await server.transcribe(
        audioPath,
        resolveModelForBackend(options.model),
        options.language
      );

      if (response.error && isRetryableServerError(response.error)) {
        const info = getAudioPathInfo(audioPath);
        console.warn(
          `⚠️ [STTBridge] Retrying after server error: ${response.error} (file=${path.basename(
            audioPath
          )}, size=${info?.sizeBytes ?? 'unknown'} bytes, model=${options.model ?? 'default'})`
        );
        await server.shutdown().catch(() => {});
        await server.start();
        response = await server.transcribe(
          audioPath,
          resolveModelForBackend(options.model),
          options.language
        );
      }

      if (response.error) {
        const info = getAudioPathInfo(audioPath);
        console.warn(
          `⚠️ [STTBridge] Moonshine error: ${response.error} (file=${path.basename(
            audioPath
          )}, size=${info?.sizeBytes ?? 'unknown'} bytes, model=${options.model ?? 'default'})`
        );
        return { error: response.error };
      }

      const rawResult: WhisperTranscriptionResult = {
        text: response.text || '',
        language: response.language,
        language_probability: response.language_probability,
        segments: response.segments || [],
      };

      // Apply quality filtering to remove hallucinations
      const result = filterTranscriptionResult(rawResult, response.language_probability);

      return { data: result };
    } catch (error: any) {
      // Only log the error once to avoid spam
      if (!isServerStartupErrorLogged()) {
        setServerStartupErrorLogged();
        console.error(`❌ [STTBridge] Persistent server error: ${error.message}`);
      }
      if (isRetryableServerError(error?.message)) {
        try {
          const server = getMoonshineServer();
          const info = getAudioPathInfo(audioPath);
          console.warn(
            `⚠️ [STTBridge] Retrying after server error: ${error.message} (file=${path.basename(
              audioPath
            )}, size=${info?.sizeBytes ?? 'unknown'} bytes, model=${options.model ?? 'default'})`
          );
          await server.shutdown().catch(() => {});
          await server.start();
          const response = await server.transcribe(
            audioPath,
            resolveModelForBackend(options.model),
            options.language
          );
          if (response.error) {
            console.warn(`⚠️ [STTBridge] Moonshine error after retry: ${response.error}`);
            return { error: response.error };
          }
          const rawResult: WhisperTranscriptionResult = {
            text: response.text || '',
            language: response.language,
            language_probability: response.language_probability,
            segments: response.segments || [],
          };
          const result = filterTranscriptionResult(rawResult, response.language_probability);
          return { data: result };
        } catch (retryError: any) {
          console.error(`❌ [STTBridge] Retry failed: ${retryError.message}`);
        }
      }
      // Fall back to spawning a new process
    }
  }

  // Fallback: spawn a new Python process
  const args = [audioPath];

  if (options.model) {
    args.push('--model', options.model);
  }

  if (options.language) {
    args.push('--language', options.language);
  }

  return await runPythonScript<WhisperTranscriptionResult>({ args });
}

/**
 * Transcribe audio directly from PCM buffer - faster, skips file I/O
 * Buffer should be 16-bit PCM, mono, 16kHz
 */
export async function transcribeAudioBuffer(
  audioBuffer: Buffer,
  options: TranscribeOptions = {}
): Promise<WhisperInvocationResult<WhisperTranscriptionResult>> {
  if (!USE_PERSISTENT_SERVER) {
    return { error: 'Buffer transcription requires persistent Moonshine server' };
  }

  try {
    const server = getMoonshineServer();
    // Disable Whisper's internal VAD since the caller (voice-websocket-service)
    // has already done VAD/speech detection before sending audio here.
    // This prevents Whisper from rejecting audio that we've already determined has speech.
    let response = await server.transcribeBuffer(
      audioBuffer,
      resolveModelForBackend(options.model),
      options.language,
      16000, // sample rate
      true // disableVad - caller already did VAD
    );

    if (response.error && isRetryableServerError(response.error)) {
      const durationMs = getBufferDurationMs(audioBuffer, 16000, 2);
      console.warn(
        `⚠️ [STTBridge] Retrying after server error: ${response.error} (buffer=${audioBuffer.length} bytes, ~${durationMs}ms, model=${options.model ?? 'default'})`
      );
      await server.shutdown().catch(() => {});
      await server.start();
      response = await server.transcribeBuffer(
        audioBuffer,
        resolveModelForBackend(options.model),
        options.language,
        16000,
        true
      );
    }

    if (response.error) {
      const durationMs = getBufferDurationMs(audioBuffer, 16000, 2);
      console.warn(
        `⚠️ [STTBridge] Moonshine buffer error: ${response.error} (buffer=${audioBuffer.length} bytes, ~${durationMs}ms, model=${options.model ?? 'default'})`
      );
      return { error: response.error };
    }

    const rawResult: WhisperTranscriptionResult = {
      text: response.text || '',
      language: response.language,
      language_probability: response.language_probability,
      segments: response.segments || [],
    };

    // Apply quality filtering to remove hallucinations (unless skipped for wake word detection)
    const result = options.skipConfidenceFilter
      ? rawResult
      : filterTranscriptionResult(rawResult, response.language_probability);

    return { data: result };
  } catch (error: any) {
    const durationMs = getBufferDurationMs(audioBuffer, 16000, 2);
    console.error(
      `❌ [STTBridge] Buffer transcription error: ${error.message} (buffer=${audioBuffer.length} bytes, ~${durationMs}ms, model=${options.model ?? 'default'})`
    );
    if (isRetryableServerError(error?.message)) {
      try {
        const server = getMoonshineServer();
        console.warn(
          `⚠️ [STTBridge] Retrying after server error: ${error.message} (buffer=${audioBuffer.length} bytes, ~${durationMs}ms, model=${options.model ?? 'default'})`
        );
        await server.shutdown().catch(() => {});
        await server.start();
        const response = await server.transcribeBuffer(
          audioBuffer,
          resolveModelForBackend(options.model),
          options.language,
          16000,
          true
        );
        if (response.error) {
          console.warn(`⚠️ [STTBridge] Moonshine buffer error after retry: ${response.error}`);
          return { error: response.error };
        }
        const rawResult: WhisperTranscriptionResult = {
          text: response.text || '',
          language: response.language,
          language_probability: response.language_probability,
          segments: response.segments || [],
        };
        const result = options.skipConfidenceFilter
          ? rawResult
          : filterTranscriptionResult(rawResult, response.language_probability);
        return { data: result };
      } catch (retryError: any) {
        console.error(`❌ [STTBridge] Buffer retry failed: ${retryError.message}`);
      }
    }
    return { error: error.message };
  }
}

export async function transcribeAudioStreaming(
  audioPath: string,
  options: TranscribeOptions,
  handlers: {
    onInfo?: (info: {
      language?: string;
      language_probability?: number;
      duration?: number;
    }) => void;
    onSegment?: (segment: WhisperTranscriptionSegment) => void;
    onDone?: () => void;
  }
): Promise<WhisperInvocationResult<null>> {
  sttLog(
    `🎤 [STTBridge] transcribeAudioStreaming (persistent) path: ${audioPath}, options:`,
    options
  );

  // Use persistent Moonshine server for fast transcription with streaming callbacks
  if (USE_PERSISTENT_SERVER) {
    try {
      const server = getMoonshineServer();
      const response = await server.transcribeStreaming(
        audioPath,
        resolveModelForBackend(options.model),
        options.language,
        {
          onInfo: info => {
            handlers.onInfo?.({
              language: info.language,
              duration: info.duration,
            });
          },
          onSegment: segment => {
            handlers.onSegment?.(segment);
          },
          onDone: handlers.onDone,
        }
      );

      if (response.error) {
        console.error(`❌ [STTBridge] Streaming error: ${response.error}`);
        return { error: response.error };
      }

      return { data: null };
    } catch (error: any) {
      console.error(`❌ [STTBridge] Streaming failed: ${error.message}`);
      // Fall through to legacy spawned process
    }
  }

  // Fallback: spawn a new Python process (slower)
  sttLog(`🎤 [STTBridge] Falling back to spawned process for streaming`);
  const args = [audioPath, '--streaming'];
  if (options.model) {
    args.push('--model', options.model);
  }
  if (options.language) {
    args.push('--language', options.language);
  }

  return runPythonScriptStreaming<{ type: string; [key: string]: any }>({
    args,
    onData: payload => {
      if (!payload || typeof payload !== 'object') {
        return;
      }
      if (payload.type === 'info') {
        handlers.onInfo?.({
          language: payload.language,
          language_probability: payload.language_probability,
          duration: payload.duration,
        });
      } else if (payload.type === 'segment') {
        if (typeof payload.text === 'string') {
          handlers.onSegment?.({
            start: Number(payload.start ?? 0),
            end: Number(payload.end ?? 0),
            text: payload.text,
          });
        }
      } else if (payload.type === 'done') {
        handlers.onDone?.();
      } else if (payload.type === 'error') {
        console.error(`❌ [STTBridge] Streaming error:`, payload.message);
      }
    },
  });
}

/**
 * Transcribe audio with speaker diarization (identifies who said what)
 *
 * @param audioPath - Path to audio file
 * @param options - Transcription options including diarization settings
 * @returns Diarized result with speaker-labeled segments
 */
export async function transcribeAudioWithDiarization(
  audioPath: string,
  options: TranscribeOptions = {}
): Promise<WhisperInvocationResult<WhisperDiarizedResult>> {
  if (!isDiarizeLocalReady()) {
    return {
      error:
        'Local diarization dependencies are not installed. Run: AGLIT_USER_DATA_PATH=~/.aglit-ai-dev node packages/desktop-app/api/scripts/setup-python-deps.js --env whisper-diarize-local',
    };
  }

  const args = [audioPath, '--diarize-local']; // Use local diarization (no API needed)

  if (options.model) {
    args.push('--model', options.model);
  }

  if (options.language) {
    args.push('--language', options.language);
  }

  if (options.numSpeakers) {
    args.push('--num-speakers', String(options.numSpeakers));
  }

  return runPythonScript<WhisperDiarizedResult>({ args });
}

/**
 * Check if Whisper is available
 */
export async function isWhisperAvailable(): Promise<boolean> {
  try {
    await ensurePythonEnvironment();
    return true;
  } catch {
    return false;
  }
}

/**
 * Prewarm STT environment at app startup.
 * Only prewarms the currently selected backend.
 * - For Moonshine: starts the persistent Moonshine server (which preloads the model).
 * - For Whisper: sets up the Python venv and installs the backend.
 *
 * Call this early in app startup (after the server is running) to avoid
 * blocking delays when the user first uses voice chat.
 */
// Periodic warmup interval to keep model hot
const WARMUP_INTERVAL_MS = 60_000; // 1 minute
// Tolerate 3 warmup failures before restarting (occasional timeouts are normal)
const MAX_WARMUP_FAILURES = 3;

declare global {
  // eslint-disable-next-line no-var
  var __sttWarmupIntervalId: NodeJS.Timeout | null | undefined;
  // eslint-disable-next-line no-var
  var __sttPrewarmStarted: boolean | undefined;
  // eslint-disable-next-line no-var
  var __sttWarmupFailureCount: number | undefined;
}

if (global.__sttWarmupIntervalId === undefined) {
  global.__sttWarmupIntervalId = null;
}
if (global.__sttPrewarmStarted === undefined) {
  global.__sttPrewarmStarted = false;
}
if (global.__sttWarmupFailureCount === undefined) {
  global.__sttWarmupFailureCount = 0;
}

export async function prewarmWhisper(): Promise<void> {
  if (global.__sttPrewarmStarted) {
    return;
  }
  global.__sttPrewarmStarted = true;
  const backendNames: Record<string, string> = {
    moonshine: 'Moonshine',
    whisper: 'Whisper',
  };
  const backendName = backendNames[STT_BACKEND] || 'Whisper';
  sttLog(
    `🎤 [STTBridge] Prewarming ${backendName} environment (selected backend: ${STT_BACKEND})...`
  );

  try {
    if (USE_PERSISTENT_SERVER) {
      // Moonshine persistent server
      const server = getMoonshineServer();
      await server.start();
      sttLog(`✅ [STTBridge] ${backendName} persistent server ready`);

      // Start periodic warmup to keep model hot
      if (!global.__sttWarmupIntervalId) {
        global.__sttWarmupIntervalId = setInterval(() => {
          void (async () => {
            try {
              if (server.hasPendingRequests() || !server.isIdle(10_000)) {
                return;
              }
              const ok = await server.warmup();
              if (!ok) {
                global.__sttWarmupFailureCount = (global.__sttWarmupFailureCount || 0) + 1;
                console.warn(
                  `⚠️ [STTBridge] Warmup failed (${global.__sttWarmupFailureCount}/${MAX_WARMUP_FAILURES})`
                );
              } else {
                global.__sttWarmupFailureCount = 0;
              }
            } catch (err) {
              global.__sttWarmupFailureCount = (global.__sttWarmupFailureCount || 0) + 1;
              console.warn(
                `⚠️ [STTBridge] Warmup error (${global.__sttWarmupFailureCount}/${MAX_WARMUP_FAILURES}):`,
                err
              );
            }

            if ((global.__sttWarmupFailureCount || 0) >= MAX_WARMUP_FAILURES) {
              if (server.hasPendingRequests() || !server.isIdle(5_000)) {
                return;
              }
              global.__sttWarmupFailureCount = 0;
              console.warn('⚠️ [STTBridge] Warmup watchdog restarting STT server');
              try {
                await server.shutdown();
                await server.start();
              } catch (err) {
                console.warn('⚠️ [STTBridge] Warmup watchdog restart failed:', err);
              }
            }
          })();
        }, WARMUP_INTERVAL_MS);
      }
    } else {
      // For Whisper, just ensure the environment is set up
      await ensurePythonEnvironment();
      sttLog(`✅ [STTBridge] ${backendName} environment ready`);
    }

    // Install audio preprocessing deps in background (for existing installations)
    ensurePreprocessingDeps().catch(err => {
      console.warn(`⚠️ [STTBridge] Audio preprocessing deps install failed:`, err.message);
    });
  } catch (error: any) {
    console.warn(`⚠️ [STTBridge] Failed to prewarm ${backendName}:`, error.message);
    // Don't throw - prewarming is best-effort
  }
}

// Track preprocessing deps installation
let preprocessingDepsPromise: Promise<void> | null = null;

/**
 * Check if audio preprocessing dependencies are available.
 * Returns true if noisereduce can be imported.
 */
async function isPreprocessingAvailable(): Promise<boolean> {
  if (!fs.existsSync(getVenvPython())) {
    return false;
  }

  return new Promise(resolve => {
    const proc = spawn(getVenvPython(), ['-c', 'import noisereduce; print("ok")'], {
      timeout: 5000,
    });

    let resolved = false;
    const cleanup = (result: boolean) => {
      if (!resolved) {
        resolved = true;
        resolve(result);
      }
    };

    proc.on('close', code => cleanup(code === 0));
    proc.on('error', () => cleanup(false));
    setTimeout(() => cleanup(false), 6000);
  });
}

/**
 * Install audio preprocessing dependencies (scipy, noisereduce) in background.
 * These improve STT quality with high-pass filtering and spectral denoising.
 * Safe to call multiple times - will only install once.
 */
export async function ensurePreprocessingDeps(): Promise<void> {
  // Return existing promise if already in progress
  if (preprocessingDepsPromise) {
    return preprocessingDepsPromise;
  }

  // Check if already installed
  if (await isPreprocessingAvailable()) {
    sttLog('✅ [STTBridge] Audio preprocessing deps already available');
    return;
  }

  // Check if venv exists
  if (!fs.existsSync(getVenvPython())) {
    sttLog('⚠️ [STTBridge] Skipping preprocessing deps - venv not ready yet');
    return;
  }

  preprocessingDepsPromise = (async () => {
    sttLog('📥 [STTBridge] Installing audio preprocessing deps (scipy, noisereduce)...');

    const packages =
      STT_BACKEND === 'whisper' ? ['scipy', 'noisereduce', 'librosa'] : ['scipy', 'noisereduce'];

    return new Promise<void>((resolve, reject) => {
      const proc = spawn(
        getVenvPython(),
        ['-m', 'pip', 'install', '--quiet', '--disable-pip-version-check', ...packages],
        { timeout: 300000 } // 5 minutes
      );

      let stderr = '';
      proc.stderr?.on('data', chunk => {
        stderr += chunk.toString();
      });

      proc.on('close', code => {
        if (code === 0) {
          sttLog('✅ [STTBridge] Audio preprocessing deps installed');
          resolve();
        } else {
          console.warn(`⚠️ [STTBridge] Failed to install preprocessing deps: ${stderr}`);
          // Don't reject - this is optional functionality
          resolve();
        }
      });

      proc.on('error', err => {
        console.warn(`⚠️ [STTBridge] Preprocessing deps install error:`, err.message);
        resolve(); // Don't reject - optional
      });
    });
  })();

  return preprocessingDepsPromise;
}

/**
 * Get the current STT backend being used.
 */
export function getSTTBackend(): 'moonshine' | 'whisper' {
  return STT_BACKEND;
}
