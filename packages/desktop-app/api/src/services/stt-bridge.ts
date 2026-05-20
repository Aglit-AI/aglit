import { spawn, spawnSync, ChildProcess } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { PathManager } from '../utils/path-manager';
import { fixVenvConfig } from '../utils/python-env';
import { buildPathEnv, withWindowsHideSpawn } from '../utils/subprocess';
import { randomUUID } from 'crypto';
import * as readline from 'readline';

/**
 * STT Backend Selection
 * - Whisper only (mlx-whisper on Apple Silicon)
 */
const STT_BACKEND = 'whisper' as const;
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

function getScriptPath(): string {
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

function normalizeProcessCommand(value: string): string {
  return (value || '').replace(/\\/g, '/').toLowerCase();
}

function getWhisperProcessScopeMatchers(): string[] {
  const matchers = [
    normalizeProcessCommand(getVenvDir()),
    normalizeProcessCommand(getVenvPython()),
    normalizeProcessCommand(PathManager.getUserDataPath()),
  ].filter(Boolean);
  return Array.from(new Set(matchers));
}

function commandMatchesWhisperScope(commandLine: string, matchers: string[]): boolean {
  const normalized = normalizeProcessCommand(commandLine);
  return matchers.some(matcher => matcher.length > 0 && normalized.includes(matcher));
}

function killOtherServerProcesses(serverScript: string, keepPid?: number): void {
  try {
    const { spawnSync: spawnSyncLocal } = require('child_process');
    const scopeMatchers = getWhisperProcessScopeMatchers();
    const entries: Array<{ pid: number; commandLine: string }> = [];

    if (process.platform === 'win32') {
      const escapedScript = serverScript.replace(/'/g, "''");
      const psScript = [
        `$target = '${escapedScript}';`,
        '$items = Get-CimInstance Win32_Process -ErrorAction SilentlyContinue |',
        '  Where-Object { $_.CommandLine -and $_.CommandLine -like "*$target*" } |',
        '  ForEach-Object { [pscustomobject]@{ pid = $_.ProcessId; commandLine = $_.CommandLine } };',
        '$items | ConvertTo-Json -Compress',
      ].join(' ');
      const result = spawnSyncLocal('powershell', ['-NoProfile', '-Command', psScript], {
        encoding: 'utf8',
        shell: true,
      });
      if (result.status === 0 && result.stdout) {
        const payload = result.stdout.trim();
        if (payload) {
          const parsed = JSON.parse(payload);
          const values = Array.isArray(parsed) ? parsed : [parsed];
          for (const value of values) {
            const pid = Number.parseInt(value?.pid, 10);
            if (!Number.isFinite(pid) || pid <= 0 || pid === keepPid) {
              continue;
            }
            entries.push({
              pid,
              commandLine: String(value?.commandLine || ''),
            });
          }
        }
      }
    } else {
      const result = spawnSyncLocal('ps', ['-ax', '-o', 'pid=', '-o', 'command='], {
        encoding: 'utf8',
      });
      if (result.status !== 0 || !result.stdout) {
        return;
      }
      const lines = result.stdout.split(/\r?\n/);
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed || !trimmed.includes(serverScript)) {
          continue;
        }
        const parts = trimmed.split(/\s+/, 2);
        const pid = Number.parseInt(parts[0] || '', 10);
        if (!Number.isFinite(pid) || pid <= 0 || pid === keepPid) {
          continue;
        }
        entries.push({
          pid,
          commandLine: trimmed.slice(parts[0]?.length || 0).trim(),
        });
      }
    }

    const pidsToKill = entries
      .filter(entry => commandMatchesWhisperScope(entry.commandLine, scopeMatchers))
      .map(entry => entry.pid);

    if (pidsToKill.length === 0) return;
    for (const pid of pidsToKill) {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        // Ignore if it already exited.
      }
    }
    if (pidsToKill.length > 0) {
      console.warn(`⚠️ [STTServer] Killed stale server PIDs: ${pidsToKill.join(', ')}`);
    }
  } catch (err) {
    console.warn('⚠️ [STTServer] Failed to check for stale server processes:', err);
  }
}

function getVenvDir(): string {
  return path.join(PathManager.getPythonVenvsPath(), 'whisper');
}
function getVenvPython(): string {
  const binDir = process.platform === 'win32' ? 'Scripts' : 'bin';
  const pythonBin = process.platform === 'win32' ? 'python.exe' : 'python3';
  return path.join(getVenvDir(), binDir, pythonBin);
}

/**
 * Get the bundled Python home directory for PYTHONHOME environment variable.
 * Required for python-build-standalone distributions to find their stdlib.
 * Returns undefined only when bundled standalone Python is unavailable.
 */
function getBundledPythonHome(): string | undefined {
  return PathManager.getBundledPythonHomePath();
}

interface FfmpegRuntimeResolution {
  binaryPath: string | null;
  candidates: string[];
  resolutionError?: string;
}

let cachedFfmpegRuntimeResolution: FfmpegRuntimeResolution | null = null;

function getFfmpegRuntimeResolution(): FfmpegRuntimeResolution {
  if (cachedFfmpegRuntimeResolution) {
    return cachedFfmpegRuntimeResolution;
  }

  const candidates = PathManager.getFfmpegBinaryCandidates();
  try {
    const binaryPath = PathManager.getFfmpegBinaryPath();
    cachedFfmpegRuntimeResolution = { binaryPath, candidates };
  } catch (error: any) {
    cachedFfmpegRuntimeResolution = {
      binaryPath: null,
      candidates,
      resolutionError: error?.message ? String(error.message) : String(error),
    };
  }

  return cachedFfmpegRuntimeResolution;
}

function isFfmpegMissingError(message: string): boolean {
  return (
    /No such file or directory:\s*['"]ffmpeg(?:\.exe)?['"]/i.test(message) ||
    /ffmpeg(?:\.exe)?:\s*not found/i.test(message) ||
    /'ffmpeg' is not recognized/i.test(message) ||
    /\bcannot find ffmpeg\b/i.test(message)
  );
}

function decorateFfmpegError(message: string): string {
  if (!message || !isFfmpegMissingError(message)) {
    return message;
  }

  const resolution = getFfmpegRuntimeResolution();
  if (resolution.binaryPath) {
    return `${message} (Resolved ffmpeg at ${resolution.binaryPath} and injected it into the Python subprocess PATH. Restart the app if this persists.)`;
  }

  const candidateSummary =
    resolution.candidates.length > 0
      ? ` Candidates checked: ${resolution.candidates.join(', ')}.`
      : '';
  const resolverSummary = resolution.resolutionError
    ? ` Resolver error: ${resolution.resolutionError}.`
    : '';
  return `${message} (STT could not resolve ffmpeg for Python subprocesses.${resolverSummary}${candidateSummary})`;
}

/**
 * Get environment variables for Python processes, including PYTHONHOME if needed.
 */
function getPythonEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  const pythonHome = getBundledPythonHome();
  if (pythonHome) {
    env.PYTHONHOME = pythonHome;
  }

  const ffmpegResolution = getFfmpegRuntimeResolution();
  if (ffmpegResolution.binaryPath) {
    const ffmpegBinary = ffmpegResolution.binaryPath;
    const ffmpegDir = path.isAbsolute(ffmpegBinary) ? path.dirname(ffmpegBinary) : '';
    if (ffmpegDir) {
      const mergedPath = buildPathEnv(
        [ffmpegDir],
        env.PATH ?? env.Path ?? process.env.PATH ?? process.env.Path
      );
      env.PATH = mergedPath;
      if (process.platform === 'win32') {
        env.Path = mergedPath;
      }
    }

    if (!env.FFMPEG_BINARY) {
      env.FFMPEG_BINARY = ffmpegBinary;
    }
    if (!env.IMAGEIO_FFMPEG_EXE) {
      env.IMAGEIO_FFMPEG_EXE = ffmpegBinary;
    }
  }

  return env;
}

function isDiarizeVenvReady(pythonPath: string): boolean {
  try {
    const result = spawnSync(
      pythonPath,
      ['-c', 'import numpy, faster_whisper, resemblyzer, librosa, sklearn'],
      { encoding: 'utf8', timeout: 5000, env: getPythonEnv() }
    );
    return result.status === 0;
  } catch {
    return false;
  }
}

function getDiarizePythonPath(): string {
  const diarizeDir = path.join(PathManager.getPythonVenvsPath(), 'whisper-diarize-local');
  const binDir = process.platform === 'win32' ? 'Scripts' : 'bin';
  const pythonBin = process.platform === 'win32' ? 'python.exe' : 'python3';
  return path.join(diarizeDir, binDir, pythonBin);
}

function getVenvPythonForInvocation(args: string[]): string {
  if (STT_BACKEND === 'whisper' && args.includes('--diarize-local')) {
    const diarizePython = getDiarizePythonPath();
    if (fsExists(diarizePython) && isDiarizeVenvReady(diarizePython)) {
      return diarizePython;
    }
  }
  return getVenvPython();
}

function getDiarizeLocalPython(): string | null {
  const diarizePython = getDiarizePythonPath();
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
 * Resolve model selection for Whisper.
 */
function resolveModelForBackend(
  requestedModel?: 'tiny' | 'base' | 'small' | 'medium' | 'large' | 'turbo'
): string {
  const model = requestedModel || DEFAULT_STT_MODEL;
  return model;
}

function resolveWhisperServerPath(): string {
  const runtimePath = PathManager.getRuntimeScriptPath('whisper_server.py');
  if (runtimePath) {
    return runtimePath;
  }
  return PathManager.getRuntimePath('dist-electron', 'desktop-app', 'scripts', 'whisper_server.py');
}

function resolveServerPath(): string {
  return resolveWhisperServerPath();
}

// ============================================================================
// Persistent STT Server (Whisper)
// ============================================================================

interface WhisperRequest {
  id: string;
  audio_path?: string;
  model?: string;
  language?: string;
  cmd?: 'ping' | 'shutdown';
}

interface WhisperResponse {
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

class WhisperServer {
  private process: ChildProcess | null = null;
  private rl: readline.Interface | null = null;
  private startupTimeout: NodeJS.Timeout | null = null;
  private stderrLines: string[] = [];
  private readonly maxStderrLines = 30;
  private consecutiveTimeouts = 0;
  private readonly maxConsecutiveTimeouts = 2;
  private lastRequestAt = 0;
  private pendingRequests: Map<
    string,
    {
      resolve: (response: WhisperResponse) => void;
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
    const startMs = Date.now();
    let settled = false;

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
    const envStartMs = Date.now();
    await ensurePythonEnvironment();
    const envElapsedMs = Date.now() - envStartMs;
    if (envElapsedMs > 1000) {
      console.warn(`⏱️ [STTServer] Environment ready in ${envElapsedMs}ms`);
    }

    const serverPath = resolveServerPath();
    if (!fs.existsSync(serverPath)) {
      throw new Error(`STT server script not found at ${serverPath}`);
    }

    sttLog(`🎤 [STTServer] Starting persistent ${STT_BACKEND} server...`);
    console.log(`🎤 [STTServer] Spawn: ${getVenvPython()} ${serverPath} (backend=${STT_BACKEND})`);

    return new Promise((resolve, reject) => {
      const resolveOnce = () => {
        if (settled) return;
        settled = true;
        if (this.startupTimeout) {
          clearTimeout(this.startupTimeout);
          this.startupTimeout = null;
        }
        resolve();
      };
      const rejectOnce = (err: Error) => {
        if (settled) return;
        settled = true;
        if (this.startupTimeout) {
          clearTimeout(this.startupTimeout);
          this.startupTimeout = null;
        }
        reject(err);
      };

      this.process = spawn(
        getVenvPython(),
        [serverPath],
        withWindowsHideSpawn({
          stdio: ['pipe', 'pipe', 'pipe'],
          env: getPythonEnv(),
        })
      );
      console.log(`🎤 [STTServer] PID ${this.process.pid}`);
      const spawnedProcess = this.process;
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
          // Some libs (notably Hugging Face hub) can emit download progress to stdout.
          // stdout must remain JSON-only for the Node bridge. If a line contains a JSON
          // object with leading/trailing noise, try to recover by extracting the JSON.
          let rawLine = line;

          // Pre-process line to handle NaN values which are not valid JSON
          rawLine = rawLine.replace(/: NaN/g, ': null');

          const firstBrace = rawLine.indexOf('{');
          const lastBrace = rawLine.lastIndexOf('}');
          if (firstBrace === -1 || lastBrace === -1 || lastBrace <= firstBrace) {
            throw new Error('non_json_stdout');
          }
          const sanitizedLine =
            firstBrace === 0 && lastBrace === rawLine.length - 1
              ? rawLine
              : rawLine.slice(firstBrace, lastBrace + 1);

          const response: WhisperResponse = JSON.parse(sanitizedLine);

          if (response.ready) {
            const elapsedMs = Date.now() - startMs;
            const preload = (response as any).preload_time;
            const preloadInfo =
              typeof preload === 'number'
                ? ` preload=${preload.toFixed(1)}s`
                : response.pong
                  ? ' preload=cached'
                  : '';
            if (elapsedMs > 5000) {
              console.warn(`✅ [STTServer] Ready in ${elapsedMs}ms${preloadInfo}`);
            } else {
              sttLog(`✅ [STTServer] Ready in ${elapsedMs}ms${preloadInfo}`);
            }
            this.isReady = true;
            this.restartCount = 0;
            resolveOnce();
            return;
          }

          if (response.fatal) {
            console.error(`❌ [STTServer] Fatal error: ${response.error}`);
            this.cleanup();
            rejectOnce(new Error(response.error || 'Fatal server error'));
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
        rejectOnce(err);
      });

      this.process.on('exit', (code, signal) => {
        sttLog(`🎤 [STTServer] Process exited (code=${code}, signal=${signal})`);
        const wasReady = this.isReady;
        const stderrTailLines = this.stderrLines.slice(-this.maxStderrLines);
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

        // If we never reached "ready", fail the startup promise immediately.
        // Otherwise callers can hang until the startup timeout, even if the process crashed fast.
        if (!wasReady) {
          const stderrTail =
            stderrTailLines.length > 0 ? `\nLast stderr lines:\n${stderrTailLines.join('\n')}` : '';
          rejectOnce(
            new Error(
              `STT server exited before ready (code=${code}, signal=${signal}).${stderrTail}`
            )
          );
          return;
        }

        // Try to restart if it was previously ready and exited unexpectedly.
        if (this.restartCount < this.maxRestarts && !signal) {
          this.restartCount++;
          sttLog(`🎤 [STTServer] Attempting restart ${this.restartCount}/${this.maxRestarts}...`);
          this.startPromise = null;
          this.start().catch(console.error);
        }
      });

      // Timeout for initial startup - 3 minutes to allow for slow model downloads
      const startupTimeoutMs = parseInt(process.env.AGLIT_STT_STARTUP_TIMEOUT_MS || '300000', 10);
      if (this.startupTimeout) {
        clearTimeout(this.startupTimeout);
      }
      this.startupTimeout = setTimeout(() => {
        // Ignore stale timers from older start attempts.
        if (settled) {
          return;
        }
        if (!this.process || this.process !== spawnedProcess) {
          return;
        }
        if (!this.isReady) {
          console.error(`❌ [STTServer] Startup timeout after ${startupTimeoutMs}ms`);
          logResourceSnapshot('startup-timeout');
          this.cleanup();
          rejectOnce(new Error('Server startup timeout'));
        }
      }, startupTimeoutMs);
    });
  }

  async transcribe(
    audioPath: string,
    model: string = DEFAULT_STT_MODEL,
    language?: string
  ): Promise<WhisperResponse> {
    if (!this.isReady || !this.process) {
      await this.start();
    }

    const id = randomUUID();
    const request: WhisperRequest = {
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
  ): Promise<WhisperResponse> {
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
  ): Promise<WhisperResponse> {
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
      const request: WhisperRequest = { id, cmd: 'ping' };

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
    if (this.startupTimeout) {
      clearTimeout(this.startupTimeout);
      this.startupTimeout = null;
    }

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
  var __whisperServer: WhisperServer | undefined;
  // eslint-disable-next-line no-var
  var __whisperServerStartupErrorLogged: boolean | undefined;
  // eslint-disable-next-line no-var
  var __whisperExitHandlerRegistered: boolean | undefined;
}

function getWhisperServer(): WhisperServer {
  if (!global.__whisperServer) {
    global.__whisperServer = new WhisperServer();
  }
  return global.__whisperServer;
}

// Register exit handler to kill Python process on app exit (only once)
if (!global.__whisperExitHandlerRegistered) {
  global.__whisperExitHandlerRegistered = true;

  const cleanup = () => {
    if (global.__whisperServer) {
      sttLog('🎤 [STTServer] Shutting down on process exit...');
      global.__whisperServer.shutdown().catch(() => {});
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
  return global.__whisperServerStartupErrorLogged === true;
}

function setServerStartupErrorLogged(): void {
  global.__whisperServerStartupErrorLogged = true;
}

// Use persistent server for Whisper transcription
const USE_PERSISTENT_SERVER = true;
const STT_REQUEST_TIMEOUT_MS = parseInt(process.env.AGLIT_STT_REQUEST_TIMEOUT_MS || '45000', 10);
const RETRYABLE_SERVER_ERRORS = [
  'Server process exited',
  'Transcription request timeout',
  'Failed to send request',
  'Server startup timeout',
];

function parseOptionalBoolean(value: string | undefined): boolean | null {
  if (value === undefined) {
    return null;
  }
  const normalized = value.trim().toLowerCase();
  if (!normalized) {
    return null;
  }
  if (['1', 'true', 'yes', 'on'].includes(normalized)) {
    return true;
  }
  if (['0', 'false', 'no', 'off'].includes(normalized)) {
    return false;
  }
  return null;
}

function isManagedLinuxPackagedRuntime(): boolean {
  return (
    process.platform === 'linux' &&
    !PathManager.isDevMode() &&
    (parseOptionalBoolean(process.env.AGLIT_MANAGED_DEVICE) === true ||
      process.argv.includes('--aglit-managed-start-hidden'))
  );
}

function shouldSkipBackgroundWhisperPrewarm(): boolean {
  const explicitPrewarm = parseOptionalBoolean(process.env.AGLIT_STT_BACKGROUND_WARMUP);
  if (explicitPrewarm !== null) {
    return !explicitPrewarm;
  }
  return isManagedLinuxPackagedRuntime();
}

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
  const runtimePath = PathManager.getRuntimeScriptPath('whisper_transcribe.py');
  if (runtimePath) {
    return runtimePath;
  }
  return PathManager.getRuntimePath(
    'dist-electron',
    'desktop-app',
    'scripts',
    'whisper_transcribe.py'
  );
}

/**
 * Check if Python environment is ready using async spawn (non-blocking)
 */
function getWhisperHealthCheckCommand(): string {
  if (process.platform === 'darwin') {
    return 'import importlib.util, sys; spec = importlib.util.find_spec("mlx_whisper"); sys.exit(0 if spec else 1)';
  }
  if (process.platform === 'win32') {
    return [
      'import importlib.util, sys',
      'import colorama, tqdm',
      'spec = importlib.util.find_spec("whisper")',
      'sys.exit(0 if (spec and hasattr(colorama, "init")) else 1)',
    ].join('; ');
  }
  return 'import importlib.util, sys; spec = importlib.util.find_spec("whisper"); sys.exit(0 if spec else 1)';
}

async function isPythonEnvReady(timeoutMs?: number): Promise<boolean> {
  if (!fs.existsSync(getVenvPython())) {
    return false;
  }

  // Use importlib checks to avoid slow imports (mlx_whisper can take >10s to import).
  // On Windows, also validate tqdm/colorama interoperability to catch update-time venv corruption.
  const checkCommand = getWhisperHealthCheckCommand();

  const effectiveTimeoutMs = typeof timeoutMs === 'number' ? timeoutMs : 15000;

  return new Promise(resolve => {
    const proc = spawn(
      getVenvPython(),
      ['-c', checkCommand],
      withWindowsHideSpawn({
        timeout: effectiveTimeoutMs,
        env: getPythonEnv(),
      })
    );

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

/**
 * Find a working Python 3.11+ command for creating venvs on Windows/Linux.
 */
async function findSystemPython(): Promise<{ executable: string; args: string[] } | null> {
  const candidates: Array<{ executable: string; args: string[] }> = [];

  // Prefer bundled python-build-standalone when available (packaged app and dev-runtime-emulation).
  // This avoids relying on a separately installed system Python, and makes STT recovery possible
  // even if runtime asset extraction failed.
  try {
    const bundledHome = PathManager.getBundledPythonHomePath();
    if (bundledHome) {
      const bundledExec =
        process.platform === 'win32'
          ? path.join(bundledHome, 'python.exe')
          : path.join(bundledHome, 'bin', 'python3.11');
      if (fs.existsSync(bundledExec)) {
        candidates.push({ executable: bundledExec, args: [] });
      }
    }
  } catch {
    // Ignore; bundled python is optional.
  }

  if (process.platform === 'win32') {
    candidates.push({ executable: 'py', args: ['-3.12'] });
    candidates.push({ executable: 'py', args: ['-3.11'] });
    candidates.push({ executable: 'python3', args: [] });
    candidates.push({ executable: 'python', args: [] });
  } else {
    candidates.push({ executable: 'python3.12', args: [] });
    candidates.push({ executable: 'python3.11', args: [] });
    candidates.push({ executable: 'python3', args: [] });
  }

  for (const candidate of candidates) {
    try {
      const result = spawnSync(candidate.executable, [...candidate.args, '--version'], {
        encoding: 'utf8',
        timeout: 10000,
      });
      if (result.status === 0 && result.stdout) {
        const version = result.stdout.trim();
        sttLog(
          `🐍 [STTBridge] Found Python: ${candidate.executable} ${candidate.args.join(' ')} → ${version}`
        );
        return candidate;
      }
    } catch {
      // Not found, try next
    }
  }
  return null;
}

/**
 * Create the Whisper venv on Windows/Linux with openai-whisper.
 * On macOS, venvs are pre-bundled with mlx-whisper.
 */
function getWhisperPackages(): { label: string; packages: string[] } {
  if (process.platform === 'darwin') {
    return { label: 'mlx-whisper', packages: ['mlx-whisper'] };
  }
  if (process.platform === 'win32') {
    return {
      label: 'openai-whisper',
      packages: ['openai-whisper', 'numpy', 'scipy', 'tqdm', 'colorama>=0.4.6'],
    };
  }
  return { label: 'openai-whisper', packages: ['openai-whisper', 'numpy', 'scipy', 'tqdm'] };
}

function installWhisperPackages(): void {
  const { label, packages } = getWhisperPackages();

  console.log(`📥 [STTBridge] Installing ${label} (this may take a few minutes)...`);
  const pipResult = spawnSync(getVenvPython(), ['-m', 'pip', 'install', '--upgrade', 'pip'], {
    encoding: 'utf8',
    timeout: 120000,
    env: getPythonEnv(),
  });
  if (pipResult.status !== 0) {
    console.warn(`⚠️ [STTBridge] pip upgrade warning: ${pipResult.stderr}`);
  }

  const installResult = spawnSync(getVenvPython(), ['-m', 'pip', 'install', ...packages], {
    encoding: 'utf8',
    timeout: 600000,
    env: getPythonEnv(),
  });
  if (installResult.status !== 0) {
    throw new Error(`Failed to install ${label}: ${installResult.stderr || installResult.error}`);
  }
}

async function createWhisperVenv(): Promise<void> {
  const venvDir = getVenvDir();
  const python = await findSystemPython();
  if (!python) {
    throw new Error('Python 3.11+ not found. Please install Python 3.11 or 3.12 for Whisper STT.');
  }

  console.log(`🎤 [STTBridge] Creating Whisper venv at ${venvDir}...`);
  fs.mkdirSync(venvDir, { recursive: true });

  // Create virtual environment
  const venvResult = spawnSync(python.executable, [...python.args, '-m', 'venv', venvDir], {
    encoding: 'utf8',
    timeout: 120000,
    env: getPythonEnv(),
  });
  if (venvResult.status !== 0) {
    throw new Error(`Failed to create venv: ${venvResult.stderr || venvResult.error}`);
  }

  installWhisperPackages();
  console.log(`✅ [STTBridge] Whisper venv created successfully`);
}

/**
 * Verify that the Python environment is ready.
 * Runtime assets are the source of truth in both dev and packaged runs.
 */
async function ensurePythonEnvironment(maxWaitMs = 120000): Promise<void> {
  const packagedRuntime = !PathManager.isDevMode();
  // Fix pyvenv.cfg if it was created on a different platform (e.g., synced from macOS to Windows)
  fixVenvConfig('whisper');
  fixVenvConfig('whisper-diarize-local');

  if (await isPythonEnvReady()) {
    return;
  }

  const venvPath = getVenvDir();
  const pythonPath = getVenvPython();

  // Wait for bundled venv extraction (runs in background on startup)
  if (!fs.existsSync(pythonPath)) {
    const startWait = Date.now();
    const checkIntervalMs = 2000;

    sttLog(`⏳ [STTBridge] Waiting for Whisper venv extraction (up to ${maxWaitMs / 1000}s)...`);

    while (Date.now() - startWait < maxWaitMs) {
      await new Promise(resolve => setTimeout(resolve, checkIntervalMs));

      if (fs.existsSync(pythonPath)) {
        sttLog(
          `✅ [STTBridge] Whisper venv available after ${Math.round((Date.now() - startWait) / 1000)}s`
        );
        if (await isPythonEnvReady()) {
          return;
        }
        continue;
      }
    }

    // Recovery path: if runtime asset extraction failed (network, permissions, etc.),
    // try bootstrapping a venv locally using bundled python-build-standalone (preferred)
    // or system Python. This keeps STT from being permanently broken.
    const allowBootstrap = (process.env.AGLIT_STT_BOOTSTRAP_VENV || '').trim() !== '0';
    if (allowBootstrap) {
      try {
        console.warn(
          `⚠️ [STTBridge] Whisper venv missing after waiting; attempting bootstrap install...`
        );
        try {
          fs.rmSync(venvPath, { recursive: true, force: true });
        } catch {}
        await createWhisperVenv();
        if (await isPythonEnvReady(60000)) {
          console.warn(`✅ [STTBridge] Whisper venv bootstrapped successfully`);
          return;
        }
      } catch (bootstrapError: any) {
        console.warn(
          `⚠️ [STTBridge] Whisper venv bootstrap failed: ${
            bootstrapError?.message ?? String(bootstrapError)
          }`
        );
      }
    }

    throw new Error(
      `Whisper Python environment not found at ${venvPath}. ` +
        `The venv should be provided by runtime assets (stt.tar.gz) and extracted on startup. ` +
        `Run 'node scripts/bundle-python-venvs.js' to create the bundle.`
    );
  }

  // Python exists but whisper package not installed - wait and retry
  const backendName = process.platform === 'darwin' ? 'mlx_whisper' : 'whisper';
  const startWait = Date.now();
  while (Date.now() - startWait < maxWaitMs) {
    await new Promise(resolve => setTimeout(resolve, 2000));
    if (await isPythonEnvReady()) {
      sttLog(
        `✅ [STTBridge] Whisper venv fully ready after ${Math.round((Date.now() - startWait) / 1000)}s`
      );
      return;
    }
  }

  // One last recovery attempt: if we have a Python binary but are missing the required module,
  // try bootstrapping/reinstalling the venv.
  const allowBootstrap = (process.env.AGLIT_STT_BOOTSTRAP_VENV || '').trim() !== '0';
  if (allowBootstrap) {
    try {
      console.warn(
        `⚠️ [STTBridge] Whisper venv incomplete (${backendName} missing); attempting bootstrap reinstall...`
      );
      try {
        fs.rmSync(venvPath, { recursive: true, force: true });
      } catch {}
      await createWhisperVenv();
      if (await isPythonEnvReady(60000)) {
        console.warn(`✅ [STTBridge] Whisper venv bootstrapped successfully`);
        return;
      }
    } catch (bootstrapError: any) {
      console.warn(
        `⚠️ [STTBridge] Whisper venv bootstrap failed: ${
          bootstrapError?.message ?? String(bootstrapError)
        }`
      );
    }
  }

  throw new Error(
    `Whisper Python environment at ${venvPath} is incomplete (${backendName} not found). ` +
      (process.platform === 'darwin'
        ? `The venv should be pre-built with mlx_whisper installed.`
        : packagedRuntime
          ? `This build expects the bundled runtime assets (stt.tar.gz). Restart the app to re-run extraction or reinstall if extraction keeps failing.`
          : `This dev run also expects bundled runtime assets (stt.tar.gz). Rebuild runtime assets and restart.`)
  );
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

    const python = spawn(
      getVenvPython(),
      [getScriptPath(), ...options.args],
      withWindowsHideSpawn({
        cwd: options.cwd,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: getPythonEnv(),
      })
    );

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

    const stdout = python.stdout;
    const stderrStream = python.stderr;
    if (!stdout || !stderrStream) {
      clearTimeout(timeout);
      resolve({ error: 'Python process streams unavailable' });
      return;
    }

    stdout.setEncoding('utf8');
    stdout.on('data', chunk => {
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

    stderrStream.setEncoding('utf8');
    stderrStream.on('data', chunk => {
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
        resolve({ error: decorateFfmpegError(message) });
        return;
      }
      resolve({ data: null });
    });

    python.on('error', error => {
      console.error('❌ [WhisperBridge] Failed to start Python process:', error);
      resolve({ error: decorateFfmpegError(String(error)) });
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

    const python = spawn(
      pythonPath,
      [scriptPath, ...options.args],
      withWindowsHideSpawn({
        cwd: options.cwd,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: getPythonEnv(),
      })
    );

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

    const stdoutStream = python.stdout;
    const stderrStream = python.stderr;
    if (!stdoutStream || !stderrStream) {
      clearTimeout(timeout);
      resolve({ error: 'Python process streams unavailable' });
      return;
    }

    stdoutStream.setEncoding('utf8');
    stdoutStream.on('data', chunk => {
      stdout += chunk;
    });

    stderrStream.setEncoding('utf8');
    stderrStream.on('data', chunk => {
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
              resolve({ error: decorateFfmpegError(parsed.error) });
              return;
            }
          } catch {
            // Ignore parse failures; fall back to stderr message.
          }
        }
        const message = stderr.trim() || `Python exited with code ${code}`;
        resolve({ error: decorateFfmpegError(message) });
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
          resolve({ error: decorateFfmpegError(errorMessage) });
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
      resolve({ error: decorateFfmpegError(String(error)) });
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
   * - Whisper: 'tiny', 'base', 'small', 'medium', 'large', 'turbo'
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
 * Transcribe audio file to text using Whisper
 *
 * @param audioPath - Path to audio file (supports mp3, wav, webm, flac, etc.)
 * @param options - Transcription options
 * @returns Transcription result with text, language, and segments
 */
export async function transcribeAudio(
  audioPath: string,
  options: TranscribeOptions = {}
): Promise<WhisperInvocationResult<WhisperTranscriptionResult>> {
  // Use persistent server for faster Whisper transcription
  if (USE_PERSISTENT_SERVER) {
    try {
      const server = getWhisperServer();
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
          `⚠️ [STTBridge] Whisper error: ${response.error} (file=${path.basename(
            audioPath
          )}, size=${info?.sizeBytes ?? 'unknown'} bytes, model=${options.model ?? 'default'})`
        );
        return { error: decorateFfmpegError(response.error) };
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
          const server = getWhisperServer();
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
            console.warn(`⚠️ [STTBridge] Whisper error after retry: ${response.error}`);
            return { error: decorateFfmpegError(response.error) };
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
    return { error: 'Buffer transcription requires persistent Whisper server' };
  }

  try {
    const server = getWhisperServer();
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
        `⚠️ [STTBridge] Whisper buffer error: ${response.error} (buffer=${audioBuffer.length} bytes, ~${durationMs}ms, model=${options.model ?? 'default'})`
      );
      return { error: decorateFfmpegError(response.error) };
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
        const server = getWhisperServer();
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
          console.warn(`⚠️ [STTBridge] Whisper buffer error after retry: ${response.error}`);
          return { error: decorateFfmpegError(response.error) };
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
    return { error: decorateFfmpegError(error.message) };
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

  // Use persistent Whisper server for fast transcription with streaming callbacks
  if (USE_PERSISTENT_SERVER) {
    try {
      const server = getWhisperServer();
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
        return { error: decorateFfmpegError(response.error) };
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
 * Prewarm Whisper STT environment at app startup.
 * Starts the persistent server (which preloads the model) or prepares the venv.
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
  var __sttPrewarmPromise: Promise<void> | null | undefined;
  // eslint-disable-next-line no-var
  var __sttPrewarmReady: boolean | undefined;
  // eslint-disable-next-line no-var
  var __sttWarmupFailureCount: number | undefined;
}

if (global.__sttWarmupIntervalId === undefined) {
  global.__sttWarmupIntervalId = null;
}
if (global.__sttPrewarmPromise === undefined) {
  global.__sttPrewarmPromise = null;
}
if (global.__sttPrewarmReady === undefined) {
  global.__sttPrewarmReady = false;
}
if (global.__sttWarmupFailureCount === undefined) {
  global.__sttWarmupFailureCount = 0;
}

export async function prewarmWhisper(): Promise<void> {
  if (shouldSkipBackgroundWhisperPrewarm()) {
    console.log('🎤 [STTBridge] Skipping background Whisper prewarm for managed Linux runtime.');
    return;
  }

  if (global.__sttPrewarmReady) {
    return;
  }
  if (global.__sttPrewarmPromise) {
    return global.__sttPrewarmPromise;
  }

  global.__sttPrewarmPromise = (async () => {
    sttLog('🎤 [STTBridge] Prewarming Whisper environment...');

    if (USE_PERSISTENT_SERVER) {
      const server = getWhisperServer();
      await server.start();
      sttLog('✅ [STTBridge] Whisper persistent server ready');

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
      await ensurePythonEnvironment();
      sttLog('✅ [STTBridge] Whisper environment ready');
    }

    // Install audio preprocessing deps in background (for existing installations)
    ensurePreprocessingDeps().catch(err => {
      console.warn(`⚠️ [STTBridge] Audio preprocessing deps install failed:`, err.message);
    });
    global.__sttPrewarmReady = true;
  })()
    .catch((error: any) => {
      global.__sttPrewarmReady = false;
      const message = error instanceof Error ? error.message : String(error);
      console.warn('⚠️ [STTBridge] Failed to prewarm Whisper:', message);
      throw error instanceof Error ? error : new Error(message);
    })
    .finally(() => {
      global.__sttPrewarmPromise = null;
    });

  return global.__sttPrewarmPromise;
}

// Track preprocessing deps installation
let preprocessingDepsPromise: Promise<void> | null = null;

/**
 * Check if audio preprocessing dependencies are available.
 * Returns true if onnxruntime (for Silero VAD) can be imported.
 */
async function isPreprocessingAvailable(): Promise<boolean> {
  if (!fs.existsSync(getVenvPython())) {
    return false;
  }

  return new Promise(resolve => {
    const proc = spawn(
      getVenvPython(),
      ['-c', 'import onnxruntime; print("ok")'],
      withWindowsHideSpawn({
        timeout: 5000,
        env: getPythonEnv(),
      })
    );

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
 * Install audio preprocessing dependencies (scipy, onnxruntime) in background.
 * These improve STT quality with high-pass filtering and Silero VAD.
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
    sttLog('📥 [STTBridge] Installing audio preprocessing deps (scipy, onnxruntime)...');

    const packages = ['scipy', 'onnxruntime'];

    return new Promise<void>((resolve, reject) => {
      const proc = spawn(
        getVenvPython(),
        ['-m', 'pip', 'install', '--quiet', '--disable-pip-version-check', ...packages],
        withWindowsHideSpawn({ timeout: 300000, env: getPythonEnv() }) // 5 minutes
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
export function getSTTBackend(): 'whisper' {
  return STT_BACKEND;
}
