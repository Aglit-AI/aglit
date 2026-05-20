import { spawn, ChildProcess } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as readline from 'readline';
import { randomUUID } from 'crypto';
import { PathManager } from '../../../../../utils/path-manager';
import { getPythonEnv, fixVenvConfig } from '../../../../../utils/python-env';
import { withWindowsHideSpawn } from '../../../../../utils/subprocess';
import { setTimeout as delay } from 'timers/promises';
import { execFile } from 'child_process';
import { expandTechnicalSeparatorsForSpeech } from '../../../../voice/speech-text-normalizer';
import {
  ensureKokoroMLXModels,
  getMLXAvailabilityDetails,
  isMLXAvailable,
  synthesizeMLX,
  warmupMLX,
} from './kokoro-mlx-bridge';

function getVenvDir(): string {
  return path.join(PathManager.getPythonVenvsPath(), 'kokoro-tts');
}
function getVenvPython(): string {
  const binDir = process.platform === 'win32' ? 'Scripts' : 'bin';
  const pythonBin = process.platform === 'win32' ? 'python.exe' : 'python3';
  return path.join(getVenvDir(), binDir, pythonBin);
}
function getModelDir(): string {
  return path.join(getVenvDir(), 'models');
}

const DEFAULT_RUNTIME_ASSET_TAG = 'models';
let cachedRuntimePackageMetadata: Record<string, unknown> | null = null;

function normalizeOptionalString(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function getRuntimePackageMetadata(): Record<string, unknown> {
  if (cachedRuntimePackageMetadata) {
    return cachedRuntimePackageMetadata;
  }
  const appPath = PathManager.getAppInstallationPath();
  const candidates = [
    path.join(appPath, 'app.asar', 'package.json'),
    path.join(appPath, 'package.json'),
    path.join(appPath, '..', 'package.json'),
  ];
  for (const candidate of candidates) {
    try {
      if (!fs.existsSync(candidate)) {
        continue;
      }
      const parsed = JSON.parse(fs.readFileSync(candidate, 'utf8')) as Record<string, unknown>;
      if (parsed && typeof parsed === 'object') {
        cachedRuntimePackageMetadata = parsed;
        return cachedRuntimePackageMetadata;
      }
    } catch {
      // keep searching
    }
  }
  cachedRuntimePackageMetadata = {};
  return cachedRuntimePackageMetadata;
}

function getRuntimeAssetConfig(): {
  repo: string | null;
  tag: string | null;
  version: string | null;
} {
  const metadata = getRuntimePackageMetadata();
  const runtimeAssets =
    metadata && typeof metadata.runtimeAssets === 'object'
      ? (metadata.runtimeAssets as Record<string, unknown>)
      : null;
  if (!runtimeAssets) {
    return { repo: null, tag: null, version: null };
  }
  const platformConfig =
    (runtimeAssets[process.platform] as Record<string, unknown> | undefined) ||
    (runtimeAssets.default as Record<string, unknown> | undefined) ||
    null;
  if (!platformConfig || typeof platformConfig !== 'object') {
    return { repo: null, tag: null, version: null };
  }
  return {
    repo: normalizeOptionalString(platformConfig.repo),
    tag: normalizeOptionalString(platformConfig.tag),
    version: normalizeOptionalString(platformConfig.version),
  };
}

function resolveRuntimeAssetRepo(): string {
  const runtimeOverride =
    (process.platform === 'darwin' && process.env.AGLIT_RUNTIME_ASSET_REPO_MAC) ||
    (process.platform === 'win32' && process.env.AGLIT_RUNTIME_ASSET_REPO_WIN) ||
    (process.platform === 'linux' && process.env.AGLIT_RUNTIME_ASSET_REPO_LINUX) ||
    process.env.AGLIT_RUNTIME_ASSET_REPO;
  if (runtimeOverride && String(runtimeOverride).trim()) {
    return String(runtimeOverride).trim();
  }

  const releaseOverride =
    (process.platform === 'darwin' && process.env.AGLIT_RELEASE_REPO_MAC) ||
    (process.platform === 'win32' && process.env.AGLIT_RELEASE_REPO_WIN) ||
    (process.platform === 'linux' && process.env.AGLIT_RELEASE_REPO_LINUX) ||
    process.env.AGLIT_RELEASE_REPO;
  if (releaseOverride && String(releaseOverride).trim()) {
    return String(releaseOverride).trim();
  }

  const configured = getRuntimeAssetConfig().repo;
  if (configured) {
    return configured;
  }
  if (process.platform === 'darwin') {
    return 'Aglit-AI/desktop-app-release-mac-models';
  }
  if (process.platform === 'win32') {
    return 'Aglit-AI/desktop-app-release-win-models';
  }
  return 'Aglit-AI/desktop-app-release-linux-models';
}

function resolveRuntimeAssetTag(): string {
  const explicitTag = normalizeOptionalString(
    process.env.AGLIT_MODEL_ASSET_TAG || process.env.AGLIT_RUNTIME_ASSET_TAG
  );
  if (explicitTag) {
    return explicitTag;
  }
  const configuredRuntimeAssets = getRuntimeAssetConfig();
  const configured = configuredRuntimeAssets.tag || configuredRuntimeAssets.version;
  if (configured) {
    return configured;
  }
  const explicitVersion = normalizeOptionalString(
    process.env.AGLIT_MODEL_ASSET_VERSION ||
      process.env.AGLIT_RUNTIME_ASSET_VERSION ||
      process.env.AGLIT_APP_VERSION
  );
  if (explicitVersion) {
    return explicitVersion.startsWith('v') ? explicitVersion : `v${explicitVersion}`;
  }
  return DEFAULT_RUNTIME_ASSET_TAG;
}

function resolveRuntimeAssetBaseUrl(): string | null {
  const override =
    process.env.AGLIT_RUNTIME_ASSET_BASE_URL ||
    process.env.AGLIT_RUNTIME_ASSETS_URL ||
    process.env.AGLIT_VENV_ASSET_BASE_URL;
  if (override && String(override).trim()) {
    return String(override).trim().replace(/\/+$/, '');
  }

  const repo = resolveRuntimeAssetRepo();
  const tag = resolveRuntimeAssetTag();
  if (!repo || !tag) {
    return null;
  }
  return `https://github.com/${repo}/releases/download/${tag}`;
}

function resolveKokoroOnnxAssetUrl(assetName: string): string | null {
  const base = resolveRuntimeAssetBaseUrl();
  if (!base) {
    return null;
  }
  return `${base}/${assetName}`;
}
function getKokoroPidDir(): string {
  return path.join(PathManager.getUserDataPath(), 'runtime');
}
function getKokoroPidFile(): string {
  return path.join(getKokoroPidDir(), 'kokoro-server.pid');
}
function ensureKokoroPidDir(): void {
  const dir = getKokoroPidDir();
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

function isPidAlive(pid: number): boolean {
  if (!Number.isFinite(pid) || pid <= 0) {
    return false;
  }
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

function getKokoroScopeMatchers(): string[] {
  const matchers = [
    normalizeProcessCommand(getVenvDir()),
    normalizeProcessCommand(getVenvPython()),
    normalizeProcessCommand(PathManager.getUserDataPath()),
  ].filter(Boolean);
  return Array.from(new Set(matchers));
}

function commandMatchesKokoroScope(commandLine: string, matchers: string[]): boolean {
  const normalized = normalizeProcessCommand(commandLine);
  return matchers.some(matcher => matcher.length > 0 && normalized.includes(matcher));
}

async function terminatePid(pid: number, reason: string): Promise<void> {
  if (!isPidAlive(pid)) {
    return;
  }

  try {
    console.warn(`[KokoroServer] Terminating stale process ${pid} (${reason})`);
    process.kill(pid, 'SIGTERM');
  } catch {
    return;
  }

  const maxWaitMs = 2000;
  const start = Date.now();
  while (Date.now() - start < maxWaitMs) {
    if (!isPidAlive(pid)) {
      return;
    }
    await delay(100);
  }

  try {
    process.kill(pid, 'SIGKILL');
  } catch {
    // Ignore if already gone
  }
}

async function cleanupStaleKokoroServer(): Promise<void> {
  const pidFile = getKokoroPidFile();
  if (!fs.existsSync(pidFile)) {
    return;
  }

  try {
    const raw = fs.readFileSync(pidFile, 'utf8').trim();
    const pid = Number.parseInt(raw, 10);
    if (!Number.isFinite(pid)) {
      fs.unlinkSync(pidFile);
      return;
    }
    if (!isPidAlive(pid)) {
      fs.unlinkSync(pidFile);
      return;
    }
    // Check if this is our own server from a previous hot-reload
    // If the global already knows about this PID, don't kill it
    if (global.__kokoroServerPid === pid) {
      console.log(`🔊 [KokoroServer] Reusing existing server (pid=${pid})`);
      return;
    }
    await terminatePid(pid, 'pid file indicates an orphaned server');
    if (!isPidAlive(pid)) {
      fs.unlinkSync(pidFile);
    }
  } catch {
    // Ignore pid file errors; we'll try starting anyway
  }
}

async function listKokoroServerProcesses(): Promise<Array<{ pid: number; commandLine: string }>> {
  return new Promise(resolve => {
    if (process.platform === 'win32') {
      // On Windows, use PowerShell CIM for pid + command line details.
      const psScript = [
        '$items = Get-CimInstance Win32_Process -ErrorAction SilentlyContinue |',
        "  Where-Object { $_.CommandLine -and $_.CommandLine -like '*kokoro_server.py*' } |",
        '  ForEach-Object { [pscustomobject]@{ pid = $_.ProcessId; commandLine = $_.CommandLine } };',
        '$items | ConvertTo-Json -Compress',
      ].join(' ');
      execFile(
        'powershell',
        ['-NoProfile', '-Command', psScript],
        { shell: true },
        (err, stdout) => {
          if (err || !stdout) {
            resolve([]);
            return;
          }
          try {
            const payload = stdout.trim();
            if (!payload) {
              resolve([]);
              return;
            }
            const parsed = JSON.parse(payload);
            const values = Array.isArray(parsed) ? parsed : [parsed];
            const entries = values
              .map(value => ({
                pid: Number.parseInt(value?.pid, 10),
                commandLine: String(value?.commandLine || ''),
              }))
              .filter(entry => Number.isFinite(entry.pid) && entry.pid > 0);
            resolve(entries);
          } catch {
            resolve([]);
          }
        }
      );
    } else {
      // Unix: use ps command
      execFile('ps', ['-ax', '-o', 'pid=', '-o', 'command='], (err, stdout) => {
        if (err || !stdout) {
          resolve([]);
          return;
        }
        const entries: Array<{ pid: number; commandLine: string }> = [];
        const lines = stdout.split('\n');
        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed) continue;
          if (!trimmed.includes('kokoro_server.py')) continue;
          const parts = trimmed.split(/\s+/, 2);
          const pid = Number.parseInt(parts[0] || '', 10);
          if (Number.isFinite(pid)) {
            entries.push({
              pid,
              commandLine: trimmed.slice(parts[0]?.length || 0).trim(),
            });
          }
        }
        resolve(entries);
      });
    }
  });
}

async function cleanupOtherKokoroServers(): Promise<void> {
  const pidFile = getKokoroPidFile();
  let currentPid: number | null = global.__kokoroServerPid ?? null;
  try {
    if (!currentPid && fs.existsSync(pidFile)) {
      const raw = fs.readFileSync(pidFile, 'utf8').trim();
      const pid = Number.parseInt(raw, 10);
      if (Number.isFinite(pid)) {
        currentPid = pid;
      }
    }
  } catch {
    // Ignore pid file errors; we'll still scan processes
  }

  const scopeMatchers = getKokoroScopeMatchers();
  const processes = await listKokoroServerProcesses();
  const stalePids = processes
    .filter(processEntry => processEntry.pid !== currentPid)
    .filter(processEntry => commandMatchesKokoroScope(processEntry.commandLine, scopeMatchers))
    .map(processEntry => processEntry.pid);
  if (stalePids.length === 0) {
    return;
  }

  for (const pid of stalePids) {
    await terminatePid(pid, 'detected duplicate kokoro_server.py process');
  }
}

function resolveKokoroServerPath(): string {
  const runtimePath = PathManager.getRuntimeScriptPath('kokoro_server.py');
  if (runtimePath) {
    return runtimePath;
  }
  const canonicalPath = PathManager.getRuntimePath(
    'dist-electron',
    'desktop-app',
    'scripts',
    'kokoro_server.py'
  );
  console.warn('[KokoroServer] Script not found at canonical runtime path:', canonicalPath);
  return canonicalPath;
}

// ============================================================================
// Persistent Kokoro TTS Server (Python/ONNX fallback)
// ============================================================================

interface KokoroRequest {
  id: string;
  text?: string;
  output_path?: string;
  voice?: string;
  speed?: number;
  lang?: string;
  cmd?: 'ping' | 'shutdown';
}

/** Animation marker from TTS response (action namespace) */
export interface TTSAnimation {
  name: string;
  time: number;
  loop?: boolean;
  duration?: number;
}

/** Knowledge marker from TTS response (knowledge namespace) */
export interface TTSKnowledge {
  topic: string;
  position: number;
  context?: string;
}

/** Emotion marker from TTS response (emotion namespace) */
export interface TTSEmotion {
  name: string;
  position: number;
  intensity?: number;
}

/** Generic marker for unknown namespaces */
export interface TTSMarker {
  value: string;
  position: number;
  option?: string;
}

/** Phoneme timing for lip sync */
export interface TTSPhoneme {
  /** IPA phoneme (e.g., "ə", "oʊ", "h") */
  phoneme: string;
  /** Start time in seconds */
  start: number;
  /** End time in seconds */
  end: number;
}

/**
 * Parse action markers from text for cached audio playback.
 * This extracts ${action:name} markers and estimates their timing based on position.
 * Supports fallback syntax: ${action:name || 'fallback'}
 *
 * @param text - Text containing ${action:name} markers
 * @param estimatedDuration - Estimated audio duration in seconds (default 3s for intro phrases)
 * @returns Array of TTSAnimation objects with timing
 */
export function parseActionMarkers(text: string, estimatedDuration = 3.0): TTSAnimation[] {
  if (!text || !text.includes('${action:')) {
    return [];
  }

  const animations: TTSAnimation[] = [];
  // Pattern: ${action:name} or ${action:name:option} or ${action:name || 'fallback'}
  const pattern = /\$\{action:(\w+)(?::([^}|]+))?(?:\s*\|\|\s*['"][^'"]+['"])?\}/gi;
  const textWithoutMarkers = text.replace(pattern, '');
  const totalLength = textWithoutMarkers.length || 1;

  let match;
  let cleanTextSoFar = 0;

  // Reset lastIndex for global regex
  pattern.lastIndex = 0;

  // Track position in original text
  let lastEnd = 0;

  while ((match = pattern.exec(text)) !== null) {
    // Calculate clean text before this marker
    cleanTextSoFar += text
      .slice(lastEnd, match.index)
      .replace(/\$\{action:\w+(?::[^}|]+)?(?:\s*\|\|\s*['"][^'"]+['"])?\}/g, '').length;

    const name = match[1].toLowerCase();
    const option = match[2];
    const position = cleanTextSoFar / totalLength;
    const time = position * estimatedDuration;

    const animation: TTSAnimation = {
      name,
      time: Math.round(time * 1000) / 1000, // Round to 3 decimal places
      duration: estimatedDuration - time, // Play for remainder of audio
    };

    if (option) {
      if (option.toLowerCase() === 'loop') {
        animation.loop = true;
      } else {
        const dur = parseFloat(option);
        if (!isNaN(dur)) {
          animation.duration = dur;
        }
      }
    }

    animations.push(animation);
    lastEnd = match.index + match[0].length;
  }

  return animations;
}

interface KokoroResponse {
  id: string;
  output_path?: string;
  duration?: number;
  elapsed?: number;
  error?: string;
  ready?: boolean;
  pong?: boolean;
  shutdown?: boolean;
  fatal?: boolean;
  /** Animation timeline parsed from ${action:name} markers */
  animations?: TTSAnimation[];
  /** Knowledge injection markers parsed from ${knowledge:topic} */
  knowledge?: TTSKnowledge[];
  /** Emotion markers parsed from ${emotion:name} */
  emotions?: TTSEmotion[];
  /** Other namespaced markers */
  markers?: Record<string, TTSMarker[]>;
  /** Phoneme timing for lip sync */
  phonemes?: TTSPhoneme[];
}

class KokoroServer {
  private process: ChildProcess | null = null;
  private rl: readline.Interface | null = null;
  private pendingRequests: Map<
    string,
    {
      resolve: (response: KokoroResponse) => void;
      timeout: NodeJS.Timeout;
    }
  > = new Map();
  /** Deduplicate concurrent requests for the same text+voice combo */
  private pendingByTextVoice = new Map<string, Promise<KokoroResponse>>();
  private startPromise: Promise<void> | null = null;
  private isReady = false;
  private restartCount = 0;
  private maxRestarts = 3;
  private keepaliveInterval: NodeJS.Timeout | null = null;
  private lastSynthesisTime = 0;
  /** Cached keepalive audio path - generated once, reused for all keepalives */
  private static keepaliveAudioPath: string | null = null;
  private cleanupHandlersRegistered = false;

  // Keepalive interval (60 seconds)
  private static readonly KEEPALIVE_INTERVAL_MS = 60000;
  // Only send keepalive if no synthesis in last 55 seconds
  private static readonly KEEPALIVE_IDLE_THRESHOLD_MS = 55000;

  async start(): Promise<void> {
    if (this.startPromise) {
      return this.startPromise;
    }

    this.startPromise = this._start();
    return this.startPromise;
  }

  private async _start(): Promise<void> {
    const startMs = Date.now();
    await cleanupStaleKokoroServer();
    await cleanupOtherKokoroServers();

    // Ensure Python environment is ready
    await ensureKokoroEnvironment();
    const envElapsedMs = Date.now() - startMs;
    if (envElapsedMs > 1000) {
      console.log(`⏱️ [KokoroServer] Environment ready in ${envElapsedMs}ms`);
    }

    const serverPath = resolveKokoroServerPath();
    if (!fs.existsSync(serverPath)) {
      throw new Error(`Kokoro server script not found at ${serverPath}`);
    }

    console.log('🔊 [KokoroServer] Starting persistent TTS server...');
    console.log(`🔊 [KokoroServer] Spawn: ${getVenvPython()} ${serverPath}`);
    console.log(`🔊 [KokoroServer] Model dir: ${getModelDir()}`);

    return new Promise((resolve, reject) => {
      const env = {
        ...getPythonEnv(),
        KOKORO_MODEL_DIR: getModelDir(),
        AGLIT_KOKORO_USE_COREML:
          process.env.AGLIT_KOKORO_USE_COREML ?? (process.platform === 'darwin' ? '1' : '0'),
      };

      this.process = spawn(
        getVenvPython(),
        [serverPath],
        withWindowsHideSpawn({
          stdio: ['pipe', 'pipe', 'pipe'],
          env,
        })
      );
      if (this.process.pid) {
        try {
          ensureKokoroPidDir();
          fs.writeFileSync(getKokoroPidFile(), String(this.process.pid));
          // Store in global so hot-reloads don't kill our own server
          global.__kokoroServerPid = this.process.pid;
        } catch {
          // Ignore pid file failures
        }
      }
      this.registerCleanupHandlers();

      this.rl = readline.createInterface({
        input: this.process.stdout!,
        crlfDelay: Infinity,
      });

      this.rl.on('line', line => {
        try {
          const response: KokoroResponse = JSON.parse(line);

          if (response.ready) {
            const elapsedMs = Date.now() - startMs;
            console.log(`✅ [KokoroServer] Ready in ${elapsedMs}ms`);
            this.isReady = true;
            this.restartCount = 0;
            this.startKeepalive();
            resolve();
            return;
          }

          if (response.fatal) {
            console.error(`❌ [KokoroServer] Fatal error: ${response.error}`);
            this.cleanup();
            reject(new Error(response.error || 'Fatal server error'));
            return;
          }

          const pending = this.pendingRequests.get(response.id);
          if (pending) {
            clearTimeout(pending.timeout);
            this.pendingRequests.delete(response.id);
            pending.resolve(response);
          }
        } catch (e) {
          console.warn(`⚠️ [KokoroServer] Invalid response: ${line}`);
        }
      });

      this.process.stderr?.on('data', data => {
        const msg = data.toString().trim();
        if (msg) {
          console.log(`🔊 [KokoroServer] ${msg}`);
        }
      });

      this.process.on('error', err => {
        console.error(`❌ [KokoroServer] Process error: ${err.message}`);
        this.cleanup();
        reject(err);
      });

      this.process.on('exit', (code, signal) => {
        console.log(`🔊 [KokoroServer] Process exited (code=${code}, signal=${signal})`);
        this.cleanup();

        // Reject any pending requests
        for (const [id, pending] of this.pendingRequests) {
          clearTimeout(pending.timeout);
          pending.resolve({ id, error: 'Server process exited' });
        }
        this.pendingRequests.clear();

        // Try to restart if not shutting down
        if (this.restartCount < this.maxRestarts && !signal) {
          this.restartCount++;
          console.log(
            `🔊 [KokoroServer] Attempting restart ${this.restartCount}/${this.maxRestarts}...`
          );
          this.startPromise = null;
          this.start().catch(console.error);
        }
      });

      // Timeout for initial startup
      setTimeout(() => {
        if (!this.isReady) {
          const elapsedMs = Date.now() - startMs;
          console.error(`❌ [KokoroServer] Startup timeout after ${elapsedMs}ms`);
          this.cleanup();
          reject(new Error('Server startup timeout'));
        }
      }, 120000); // 2 minutes for initial model load
    });
  }

  async synthesize(
    text: string,
    outputPath: string,
    voice: string = 'am_adam:0.5+af_nicole:0.5',
    speed: number = 1.5, // Match DEFAULT_SPEED constant
    lang: string = 'en-us'
  ): Promise<KokoroResponse> {
    // Deduplicate by text+voice combo - return existing pending request if same text/voice
    const dedupeKey = `${text}::${voice}`;
    const existingRequest = this.pendingByTextVoice.get(dedupeKey);
    if (existingRequest) {
      // Silently return existing request - deduplication is expected behavior
      return existingRequest;
    }

    if (!this.isReady || !this.process) {
      await this.start();
    }

    const id = randomUUID();
    const request: KokoroRequest = {
      id,
      text,
      output_path: outputPath,
      voice,
      speed,
      lang,
    };

    const promise = new Promise<KokoroResponse>(resolve => {
      const timeout = setTimeout(() => {
        this.pendingRequests.delete(id);
        resolve({ id, error: 'TTS request timeout' });
      }, 15000); // 15 seconds per request (reduced from 60s)

      this.pendingRequests.set(id, { resolve, timeout });

      try {
        this.process!.stdin!.write(JSON.stringify(request) + '\n');
        this.lastSynthesisTime = Date.now();
      } catch (e: any) {
        clearTimeout(timeout);
        this.pendingRequests.delete(id);
        resolve({ id, error: `Failed to send request: ${e.message}` });
      }
    });

    // Track pending request by text+voice for deduplication
    this.pendingByTextVoice.set(dedupeKey, promise);
    promise.finally(() => this.pendingByTextVoice.delete(dedupeKey));
    return promise;
  }

  /**
   * Start the keepalive timer to prevent JIT cache eviction
   */
  private startKeepalive(): void {
    if (this.keepaliveInterval) {
      clearInterval(this.keepaliveInterval);
    }

    this.keepaliveInterval = setInterval(() => {
      this.sendKeepalive();
    }, KokoroServer.KEEPALIVE_INTERVAL_MS);
  }

  /**
   * Send a keepalive synthesis to keep the model warm.
   * Uses a cached audio path - only generates once, then reuses.
   */
  private async sendKeepalive(): Promise<void> {
    // Skip if we've had recent synthesis activity
    const timeSinceLastSynthesis = Date.now() - this.lastSynthesisTime;
    if (timeSinceLastSynthesis < KokoroServer.KEEPALIVE_IDLE_THRESHOLD_MS) {
      return;
    }

    if (!this.isReady || !this.process) {
      return;
    }

    try {
      // Use a stable cached path for keepalive audio
      if (!KokoroServer.keepaliveAudioPath) {
        KokoroServer.keepaliveAudioPath = path.join(os.tmpdir(), 'kokoro_keepalive.wav');
      }

      const id = randomUUID();
      const request: KokoroRequest = {
        id,
        text: 'Hi',
        output_path: KokoroServer.keepaliveAudioPath,
        speed: 1.5,
      };

      // Send without waiting for response (fire and forget)
      this.process.stdin!.write(JSON.stringify(request) + '\n');
      this.lastSynthesisTime = Date.now();

      // No cleanup needed - we reuse the same file each time
    } catch {
      // Ignore keepalive errors - server may be busy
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

    // Stop keepalive timer
    if (this.keepaliveInterval) {
      clearInterval(this.keepaliveInterval);
      this.keepaliveInterval = null;
    }

    if (this.rl) {
      this.rl.close();
      this.rl = null;
    }

    if (this.process) {
      const pid = this.process.pid;
      try {
        this.process.kill();
      } catch {
        // Ignore
      }
      this.process = null;
      if (pid) {
        try {
          const pidFile = getKokoroPidFile();
          const existing = fs.existsSync(pidFile) ? fs.readFileSync(pidFile, 'utf8').trim() : '';
          if (existing === String(pid)) {
            fs.unlinkSync(pidFile);
          }
        } catch {
          // Ignore pid file cleanup errors
        }
      }
    }
  }

  get ready(): boolean {
    return this.isReady;
  }

  private registerCleanupHandlers(): void {
    if (this.cleanupHandlersRegistered) {
      return;
    }
    this.cleanupHandlersRegistered = true;

    const handleExit = () => {
      this.cleanup();
    };

    process.once('exit', handleExit);
    process.once('SIGTERM', handleExit);
    process.once('SIGINT', handleExit);
  }
}

// Singleton instance - use global to survive hot-reloads in dev mode
declare global {
  // eslint-disable-next-line no-var
  var __kokoroServer: KokoroServer | undefined;
  // eslint-disable-next-line no-var
  var __kokoroServerStartupErrorLogged: boolean | undefined;
  // eslint-disable-next-line no-var
  var __kokoroServerPid: number | undefined;
}

function getKokoroServer(): KokoroServer {
  if (!global.__kokoroServer) {
    global.__kokoroServer = new KokoroServer();
  }
  return global.__kokoroServer;
}

// Track if we've already logged the server startup error to avoid spam
function isKokoroServerStartupErrorLogged(): boolean {
  return global.__kokoroServerStartupErrorLogged === true;
}

function setKokoroServerStartupErrorLogged(): void {
  global.__kokoroServerStartupErrorLogged = true;
}

// Use persistent server for TTS
const USE_PERSISTENT_TTS_SERVER = true;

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

function shouldSkipBackgroundKokoroWarmup(): boolean {
  const explicitWarmup = parseOptionalBoolean(process.env.AGLIT_KOKORO_BACKGROUND_WARMUP);
  if (explicitWarmup !== null) {
    return !explicitWarmup;
  }
  return isManagedLinuxPackagedRuntime();
}

function shouldAllowKokoroBootstrap(): boolean {
  const explicitBootstrap = parseOptionalBoolean(process.env.AGLIT_KOKORO_BOOTSTRAP_VENV);
  if (explicitBootstrap !== null) {
    return explicitBootstrap;
  }
  return !isManagedLinuxPackagedRuntime();
}

// Kokoro voices: https://huggingface.co/hexgrad/Kokoro-82M
export const AVAILABLE_VOICES: Record<string, string> = {
  // American English
  'en-US-female': 'af_nicole',
  'en-US-male': 'am_adam',
  // British English
  'en-GB-female': 'bf_emma',
  'en-GB-male': 'bm_george',
  // Default
  default: 'am_adam:0.5+af_nicole:0.5',
};

const DEFAULT_SPEED = 1.5;

// ============================================================================
// Kokoro Language Codes (espeak-ng compatible)
// IMPORTANT: These are the ONLY valid language codes for Kokoro TTS.
// Using incorrect codes (e.g., 'zh' instead of 'cmn') will cause TTS to fail.
// ============================================================================

/**
 * Valid espeak-ng language codes that Kokoro accepts.
 * These are the phonemizer language identifiers, NOT ISO language codes.
 */
export type KokoroLangCode =
  | 'en-us' // American English
  | 'en-gb' // British English
  | 'cmn' // Mandarin Chinese (NOT 'zh' or 'zh-cn')
  | 'yue' // Cantonese
  | 'ja' // Japanese
  | 'ko' // Korean
  | 'hi' // Hindi
  | 'es' // Spanish
  | 'fr-fr' // French
  | 'de' // German
  | 'it' // Italian
  | 'pt-br' // Portuguese (Brazil)
  | 'ru' // Russian
  | 'pl' // Polish
  | 'nl'; // Dutch

/** User-facing language code (ISO-like) */
export type UserLangCode =
  | 'en'
  | 'en-us'
  | 'en-gb'
  | 'zh'
  | 'yue'
  | 'ja'
  | 'ko'
  | 'hi'
  | 'es'
  | 'fr'
  | 'de'
  | 'it'
  | 'pt'
  | 'ru'
  | 'pl'
  | 'nl';

interface LanguageVoiceConfig {
  voice: string;
  lang: KokoroLangCode;
}

// Language-specific voice mappings
// Maps user-facing language codes to Kokoro-compatible lang codes and default voices
// These default voices are only used when agent config doesn't specify a voice
const LANGUAGE_VOICES: Record<UserLangCode, LanguageVoiceConfig> = {
  // English variants - default to 50/50 adam/nicole blend to match root-agent config
  en: { voice: 'am_adam:0.5+af_nicole:0.5', lang: 'en-us' },
  'en-us': { voice: 'am_adam:0.5+af_nicole:0.5', lang: 'en-us' },
  'en-gb': { voice: 'bf_emma', lang: 'en-gb' },
  // Asian languages
  zh: { voice: 'zf_xiaoni', lang: 'cmn' }, // zh → cmn for Kokoro
  ja: { voice: 'jf_alpha', lang: 'ja' },
  ko: { voice: 'hf_alpha', lang: 'ko' },
  hi: { voice: 'hf_alpha', lang: 'hi' },
  yue: { voice: 'zf_xiaoni', lang: 'yue' }, // Cantonese
  // European languages
  es: { voice: 'ef_dora', lang: 'es' },
  fr: { voice: 'ff_siwis', lang: 'fr-fr' },
  de: { voice: 'af_nicole', lang: 'de' },
  it: { voice: 'if_sara', lang: 'it' },
  pt: { voice: 'pf_dora', lang: 'pt-br' },
  ru: { voice: 'af_nicole', lang: 'ru' },
  pl: { voice: 'af_nicole', lang: 'pl' },
  nl: { voice: 'af_nicole', lang: 'nl' },
};

// Reverse mapping: voice prefix -> native language code for phonemization
// This ensures voices are used with their native phonemizer
const VOICE_TO_LANG: Record<string, KokoroLangCode> = {
  // American English voices
  af_nicole: 'en-us',
  af_sky: 'en-us',
  af_bella: 'en-us',
  af_sarah: 'en-us',
  am_adam: 'en-us',
  am_michael: 'en-us',
  // British English voices
  bf_emma: 'en-gb',
  bf_isabella: 'en-gb',
  bm_george: 'en-gb',
  bm_lewis: 'en-gb',
  // Chinese voices
  zf_xiaoni: 'cmn',
  zf_xiaobei: 'cmn',
  zf_xiaoxiao: 'cmn',
  zm_yunxi: 'cmn',
  zm_yunyang: 'cmn',
  // Japanese voices
  jf_alpha: 'ja',
  jf_gongitsune: 'ja',
  jf_nezumi: 'ja',
  jf_tebukuro: 'ja',
  jm_kumo: 'ja',
  // Korean voices
  hf_alpha: 'ko',
  hf_beta: 'ko',
  hm_omega: 'ko',
  // Spanish voices
  ef_dora: 'es',
  em_alex: 'es',
  // French voices
  ff_siwis: 'fr-fr',
  // Italian voices
  if_sara: 'it',
  im_nicola: 'it',
  // Portuguese voices
  pf_dora: 'pt-br',
  pm_alex: 'pt-br',
};

export const SUPPORTED_LANGUAGES = Object.keys(LANGUAGE_VOICES);

/**
 * Detect language from text using script-based heuristics.
 * Fast (<1ms) and accurate for non-Latin scripts.
 */
export function detectLanguage(text: string): string {
  // Japanese: has hiragana or katakana (unique to Japanese)
  if (/[\u3040-\u309F\u30A0-\u30FF]/.test(text)) return 'ja';
  // Korean: has hangul
  if (/[\uAC00-\uD7AF]/.test(text)) return 'ko';
  // Chinese: has CJK ideographs but no Japanese kana
  if (/[\u4E00-\u9FFF]/.test(text)) return 'zh';
  // Cyrillic (Russian, etc.)
  if (/[\u0400-\u04FF]/.test(text)) return 'ru';
  // Arabic
  if (/[\u0600-\u06FF]/.test(text)) return 'ar';
  // Hebrew
  if (/[\u0590-\u05FF]/.test(text)) return 'he';
  // Thai
  if (/[\u0E00-\u0E7F]/.test(text)) return 'th';

  // Default to English for Latin script
  return 'en';
}

/**
 * Get the primary voice from a blended voice spec.
 * "af_nicole:0.8+am_adam:0.2" → "af_nicole"
 */
export function getPrimaryVoice(voice: string): string {
  if (voice.includes('+')) {
    return voice.split('+')[0].split(':')[0].trim();
  }
  return voice.split(':')[0].trim();
}

/**
 * Get the native language for a voice.
 * Kokoro voices are language-specific and must be used with matching phonemization.
 */
export function getLanguageForVoice(voice: string): KokoroLangCode | null {
  const primaryVoice = getPrimaryVoice(voice);
  return VOICE_TO_LANG[primaryVoice] || null;
}

export function getVoiceForLanguage(langCode: string): { voice: string; lang: KokoroLangCode } {
  const normalized = langCode.toLowerCase().split('-')[0] as UserLangCode; // 'en-US' -> 'en'
  const config = LANGUAGE_VOICES[normalized];
  if (config) {
    return config;
  }
  // Fall back to English for unknown languages
  return LANGUAGE_VOICES['en'];
}

/**
 * Parse a voice spec into its component voices and weights.
 * "am_adam:0.5+af_nicole:0.5" → [{voice: "am_adam", weight: 0.5}, {voice: "af_nicole", weight: 0.5}]
 * "af_nicole" → [{voice: "af_nicole", weight: 1.0}]
 */
function parseVoiceSpec(voiceSpec: string): Array<{ voice: string; weight: number }> {
  if (!voiceSpec.includes('+')) {
    // Single voice - may or may not have weight
    const parts = voiceSpec.split(':');
    const voice = parts[0].trim();
    const weight = parts[1] ? parseFloat(parts[1]) : 1.0;
    return [{ voice, weight: isNaN(weight) ? 1.0 : weight }];
  }

  // Multiple voices blended
  return voiceSpec.split('+').map(part => {
    const [voice, weightStr] = part.split(':');
    const weight = weightStr ? parseFloat(weightStr) : 1.0;
    return { voice: voice.trim(), weight: isNaN(weight) ? 1.0 : weight };
  });
}

/**
 * Create a blended voice that combines user's voice character with native pronunciation.
 * The user's voice components are halved (50% of original) and the language voice is added at 50%.
 *
 * Example: "am_adam:0.5+af_nicole:0.5" for Japanese →
 *          "am_adam:0.25+af_nicole:0.25+jf_alpha:0.5"
 */
export function createBlendedVoice(userVoice: string, targetLang: string): string {
  const langConfig = getVoiceForLanguage(targetLang);
  const nativeVoice = getPrimaryVoice(langConfig.voice);

  // Parse the user's voice spec
  const userComponents = parseVoiceSpec(userVoice);

  // Check if any user voice component matches the native voice - if so, no blending needed
  const hasNativeVoice = userComponents.some(c => c.voice === nativeVoice);
  if (hasNativeVoice) {
    return userVoice;
  }

  // Halve all user voice weights (they get 50% total, language voice gets 50%)
  const halvedComponents = userComponents.map(c => ({
    voice: c.voice,
    weight: c.weight * 0.5,
  }));

  // Add the native language voice at 50%
  halvedComponents.push({ voice: nativeVoice, weight: 0.5 });

  // Build the blended voice string
  return halvedComponents.map(c => `${c.voice}:${c.weight}`).join('+');
}

// Map phonemizer codes to language families
const LANG_FAMILY: Record<string, string> = {
  en: 'en',
  cmn: 'zh', // Mandarin Chinese
  zh: 'zh',
  ja: 'ja',
  ko: 'ko',
  es: 'es',
  fr: 'fr',
  de: 'de',
  it: 'it',
  pt: 'pt',
  ru: 'ru',
  pl: 'pl',
  nl: 'nl',
  hi: 'hi',
  yue: 'zh', // Cantonese is also Chinese family
  ar: 'ar',
  he: 'he',
  th: 'th',
};

function getLangFamily(lang: string | null): string {
  if (!lang) return 'en';
  const normalized = lang.toLowerCase().split('-')[0];
  return LANG_FAMILY[normalized] || normalized;
}

/**
 * Resolve voice and language for TTS, with auto-detection and voice blending.
 *
 * When language differs from the user's voice, this function blends the voices
 * (70% user voice + 30% native voice) to preserve voice character while enabling
 * proper pronunciation.
 *
 * @param requestedVoice - Explicitly requested voice (from agent config)
 * @param requestedLang - Requested language code (optional - will auto-detect from text)
 * @param text - Text to speak (used for language auto-detection)
 * @returns Voice and lang pair, plus detection/blending metadata
 */
export function resolveVoiceAndLanguage(
  requestedVoice: string | undefined,
  requestedLang: string | undefined,
  text?: string
): {
  voice: string;
  lang: KokoroLangCode;
  detectedLang?: string;
  blended?: boolean;
  warning?: string;
} {
  // 1. Auto-detect language from text if not explicitly provided
  const detectedLang = text ? detectLanguage(text) : 'en';
  const language = requestedLang || detectedLang;
  const langConfig = getVoiceForLanguage(language);

  // 2. If no explicit voice (undefined, null, or empty string), use the language's default voice
  const normalizedVoice = requestedVoice?.trim();
  if (!normalizedVoice) {
    console.log(`🔊 [KokoroBridge:DEBUG] No voice provided, using default: ${langConfig.voice}`);
    return {
      voice: langConfig.voice,
      lang: langConfig.lang,
      detectedLang: requestedLang ? undefined : detectedLang,
    };
  }
  console.log(`🔊 [KokoroBridge:DEBUG] Voice provided: "${normalizedVoice}"`);

  // 3. Check if the requested voice is compatible with the target language
  const voiceNativeLang = getLanguageForVoice(normalizedVoice);

  if (!voiceNativeLang) {
    // Unknown voice, assume it's compatible (let Kokoro handle errors)
    console.warn(
      `[KokoroBridge] Unknown voice: ${normalizedVoice}, using with lang=${langConfig.lang}`
    );
    return {
      voice: normalizedVoice,
      lang: langConfig.lang,
      detectedLang: requestedLang ? undefined : detectedLang,
    };
  }

  // 4. Check if voice's language family matches target language family
  const voiceFamily = getLangFamily(voiceNativeLang);
  const targetFamily = getLangFamily(language);

  if (voiceFamily === targetFamily) {
    // Voice is compatible, use it with its native language
    return {
      voice: normalizedVoice,
      lang: voiceNativeLang,
      detectedLang: requestedLang ? undefined : detectedLang,
    };
  }

  // 5. Language mismatch - create blended voice!
  const blendedVoice = createBlendedVoice(normalizedVoice, language);
  console.log(
    `[KokoroBridge] Blending voices for ${language}: ${blendedVoice} (${voiceFamily} → ${targetFamily})`
  );

  return {
    voice: blendedVoice,
    lang: langConfig.lang,
    detectedLang: requestedLang ? undefined : detectedLang,
    blended: true,
  };
}

/**
 * Preprocess text to sound more natural when spoken
 */
function preprocessText(text: string): string {
  let processed = text;

  // Remove namespaced markers: ${action:typing}, ${emotion:happy}, ${knowledge:weather}, etc.
  // Pattern: ${namespace:value} or ${namespace:value:option} or ${namespace:value || 'fallback'}
  processed = processed.replace(
    /\$\{(\w+):(\w+)(?::([^}|]+))?(?:\s*\|\|\s*['"][^"']+['"])?\}/g,
    ''
  );

  // Remove markdown formatting that doesn't translate to speech
  processed = processed.replace(/\*\*([^*]+)\*\*/g, '$1'); // **bold**
  processed = processed.replace(/\*([^*]+)\*/g, '$1'); // *italic*
  processed = processed.replace(/_([^_]+)_/g, '$1'); // _italic_
  processed = processed.replace(/`([^`]+)`/g, '$1'); // `code`
  processed = processed.replace(/```[\s\S]*?```/g, ''); // code blocks
  processed = processed.replace(/^\s*[-*]\s+/gm, ''); // bullet points
  processed = processed.replace(/^\s*\d+\.\s+/gm, ''); // numbered lists
  processed = processed.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1'); // [links](url)

  // Expand abbreviations for natural speech
  const abbreviations: Record<string, string> = {
    'e.g.': 'for example',
    'i.e.': 'that is',
    'etc.': 'et cetera',
    'vs.': 'versus',
    'Dr.': 'Doctor',
    'Mr.': 'Mister',
    'Mrs.': 'Misses',
    'Ms.': 'Mizz',
    'Jr.': 'Junior',
    'Sr.': 'Senior',
    OK: 'okay',
    ok: 'okay',
    btw: 'by the way',
    BTW: 'by the way',
    fyi: 'for your information',
    FYI: 'for your information',
    asap: 'as soon as possible',
    ASAP: 'as soon as possible',
  };

  for (const [abbr, expansion] of Object.entries(abbreviations)) {
    processed = processed.replace(new RegExp(`\\b${abbr.replace('.', '\\.')}\\b`, 'g'), expansion);
  }

  // Make robotic phrases sound more conversational
  const conversationalReplacements: Record<string, string> = {
    'I will': "I'll",
    'I am': "I'm",
    'I have': "I've",
    'I would': "I'd",
    'It is': "It's",
    'It will': "It'll",
    'That is': "That's",
    'There is': "There's",
    'We will': "We'll",
    'We are': "We're",
    'We have': "We've",
    'You will': "You'll",
    'You are': "You're",
    'You have': "You've",
    cannot: "can't",
    'do not': "don't",
    'does not': "doesn't",
    'did not': "didn't",
    'will not': "won't",
    'would not': "wouldn't",
    'should not': "shouldn't",
    'could not': "couldn't",
    'is not': "isn't",
    'are not': "aren't",
    'was not': "wasn't",
    'were not': "weren't",
    'have not': "haven't",
    'has not': "hasn't",
    'had not': "hadn't",
  };

  for (const [formal, casual] of Object.entries(conversationalReplacements)) {
    // Case-insensitive replacement while preserving surrounding context
    processed = processed.replace(new RegExp(`\\b${formal}\\b`, 'gi'), casual);
  }

  // Make technical strings easier to understand (foo.bar -> "foo dot bar", etc.)
  processed = expandTechnicalSeparatorsForSpeech(processed);

  // Handle numbers with commas (e.g., 1,000 -> one thousand)
  processed = processed.replace(/(\d),(\d)/g, '$1$2');

  // Add natural pauses - convert multiple periods to single with pause
  processed = processed.replace(/\.{2,}/g, '...');

  // Clean up excessive whitespace
  processed = processed.replace(/\s+/g, ' ').trim();

  return processed;
}

let setupPromise: Promise<void> | null = null;
let pythonEnsurePromise: Promise<boolean> | null = null;
let backgroundWarmupScheduled = false;
let environmentVerified = false; // Cache: environment already verified as ready
const INSTALL_LOCK_MAX_WAIT_MS = 2 * 60 * 1000;
let mlxUnavailableLogged = false;
// Kokoro ONNX (Python) is a fallback for non-mac platforms.
// On macOS we always prefer the bundled Swift/MLX helper; allowing ONNX fallback
// masks MLX packaging/runtime failures and leads to confusing "venv missing" errors.
// ONNX fallback is useful on non-Apple Silicon machines. On Apple Silicon macOS,
// we prefer to rely on the Swift/MLX pipeline (and keep the Python/ONNX path out).
const ALLOW_KOKORO_ONNX = !(process.platform === 'darwin' && process.arch === 'arm64');

interface PythonCommand {
  executable: string;
  prefixArgs: string[];
}

function resolvePythonInstallerPath(): string | null {
  return PathManager.getRuntimeScriptPath('install-python.js');
}

async function ensurePythonAvailable(): Promise<boolean> {
  if (pythonEnsurePromise) {
    return pythonEnsurePromise;
  }

  pythonEnsurePromise = (async () => {
    try {
      const installerPath = resolvePythonInstallerPath();
      if (!installerPath) {
        console.warn(
          '⚠️ [KokoroBridge] Python installer script not found; continuing without auto-install.'
        );
        return false;
      }

      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const installerModule = require(installerPath) as {
        ensurePython?: (options?: Record<string, unknown>) => Promise<boolean>;
      };
      if (typeof installerModule.ensurePython !== 'function') {
        console.warn('⚠️ [KokoroBridge] Python installer module missing ensurePython export.');
        return false;
      }

      const success = await installerModule.ensurePython({ logPrefix: '[PythonInstaller:Kokoro]' });
      if (!success) {
        console.warn(
          '⚠️ [KokoroBridge] Python installer reported failure; Python may still be unavailable.'
        );
      }
      return success;
    } catch (error) {
      console.warn(
        '⚠️ [KokoroBridge] Failed to ensure Python dependency:',
        error instanceof Error ? error.message : error
      );
      return false;
    }
  })();

  try {
    return await pythonEnsurePromise;
  } finally {
    pythonEnsurePromise = null;
  }
}

async function findPythonCommand(): Promise<PythonCommand | null> {
  const candidates: PythonCommand[] = [];

  if (process.env.PYTHON3) {
    candidates.push({ executable: process.env.PYTHON3, prefixArgs: [] });
  }

  // Prefer Python 3.11/3.12 for kokoro-onnx compatibility (3.13+ has issues with espeakng-loader)
  if (process.platform === 'darwin') {
    // Python.org installer paths (installed by scripts/install-python.js)
    candidates.push({
      executable: '/Library/Frameworks/Python.framework/Versions/3.11/bin/python3.11',
      prefixArgs: [],
    });
    candidates.push({
      executable: '/Library/Frameworks/Python.framework/Versions/3.12/bin/python3.12',
      prefixArgs: [],
    });
    // macOS homebrew paths - arm64 first, then intel
    candidates.push({ executable: '/opt/homebrew/bin/python3.11', prefixArgs: [] });
    candidates.push({ executable: '/opt/homebrew/bin/python3.12', prefixArgs: [] });
    candidates.push({ executable: '/usr/local/bin/python3.11', prefixArgs: [] });
    candidates.push({ executable: '/usr/local/bin/python3.12', prefixArgs: [] });
  }
  candidates.push({ executable: 'python3.11', prefixArgs: [] });
  candidates.push({ executable: 'python3.12', prefixArgs: [] });
  // NOTE: We intentionally do NOT fall back to python3/python because it could be 3.13+
  // which breaks espeakng-loader. If 3.11/3.12 isn't found, ensurePythonAvailable() will install it.

  if (process.platform === 'win32') {
    candidates.push({ executable: 'py', prefixArgs: ['-3.11'] });
    candidates.push({ executable: 'py', prefixArgs: ['-3.12'] });
  }

  const seen = new Set<string>();

  for (const candidate of candidates) {
    if (seen.has(`${candidate.executable} ${candidate.prefixArgs.join(' ')}`)) {
      continue;
    }
    seen.add(`${candidate.executable} ${candidate.prefixArgs.join(' ')}`);

    const result = await runCommand(
      candidate.executable,
      [...candidate.prefixArgs, '--version'],
      15000
    );
    if (result.success) {
      return candidate;
    }
  }

  return null;
}

function getKokoroInstallLockPath(): string {
  return path.join(getVenvDir(), '.install-lock');
}

function acquireKokoroInstallLock(maxWaitMs: number = INSTALL_LOCK_MAX_WAIT_MS): () => void {
  const lockPath = getKokoroInstallLockPath();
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
        throw new Error('Timed out waiting for Kokoro install lock.');
      }

      // Small sleep before retrying.
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500);
    }
  }
}

async function checkKokoroEnvironment(): Promise<{ ready: boolean; needsReinstall: boolean }> {
  // Kokoro ONNX model/voices are large; a partial download can still be "big enough"
  // to pass tiny thresholds but will fail to load (e.g., protobuf parse errors).
  const MIN_MODEL_BYTES = 300_000_000;
  const MIN_VOICES_BYTES = 20_000_000;

  const isFileTooSmall = (filePath: string, minBytes: number): boolean => {
    try {
      if (!fs.existsSync(filePath)) {
        return true;
      }
      return fs.statSync(filePath).size < minBytes;
    } catch {
      return true;
    }
  };
  const isVoicesBinaryValid = (filePath: string): boolean => {
    try {
      if (!fs.existsSync(filePath)) {
        return false;
      }
      const fd = fs.openSync(filePath, 'r');
      try {
        const header = Buffer.alloc(6);
        const bytesRead = fs.readSync(fd, header, 0, header.length, 0);
        if (bytesRead < header.length) {
          return false;
        }
        // Accept numpy (.npy) or zip-based (.npz/.bin) headers.
        const npyHeader = Buffer.from([0x93, 0x4e, 0x55, 0x4d, 0x50, 0x59]);
        if (header.equals(npyHeader)) {
          return true;
        }
        // ZIP header: "PK\x03\x04"
        if (header[0] === 0x50 && header[1] === 0x4b) {
          return true;
        }
        return false;
      } finally {
        fs.closeSync(fd);
      }
    } catch {
      return false;
    }
  };
  // macOS uses the bundled Swift kokoro-tts-helper, skip Python check
  if (process.platform === 'darwin') {
    return { ready: true, needsReinstall: false };
  }

  if (!fs.existsSync(getVenvPython())) {
    return { ready: false, needsReinstall: false };
  }

  const checkResult = await runCommand(getVenvPython(), ['-c', 'import kokoro_onnx']);
  if (!checkResult.success) {
    const stderr = checkResult.stderr || '';
    const needsReinstall =
      stderr.includes('numpy._core._multiarray_umath') ||
      stderr.includes('Importing the numpy C-extensions failed') ||
      stderr.includes('ModuleNotFoundError: No module named');
    return { ready: false, needsReinstall };
  }

  // Verify model files exist - they may have been deleted or partially downloaded
  const modelPath = path.join(getModelDir(), 'kokoro-v1.0.onnx');
  const voicesPath = path.join(getModelDir(), 'voices-v1.0.bin');
  const modelInvalid = isFileTooSmall(modelPath, MIN_MODEL_BYTES);
  const voicesInvalid =
    isFileTooSmall(voicesPath, MIN_VOICES_BYTES) || !isVoicesBinaryValid(voicesPath);
  if (modelInvalid || voicesInvalid) {
    console.log('?? Kokoro model files missing or invalid, downloading...');
    await downloadKokoroModels();
  }

  // Also verify espeak works (Python 3.13+ breaks espeakng-loader)
  const espeakCheck = await runCommand(
    getVenvPython(),
    [
      '-c',
      `
import os
try:
    import espeakng_loader
    os.environ['PHONEMIZER_ESPEAK_LIBRARY'] = espeakng_loader.get_library_path()
    os.environ['PHONEMIZER_ESPEAK_DATA_PATH'] = espeakng_loader.get_data_path()
except ImportError:
    pass
from phonemizer import phonemize
result = phonemize('hello', language='en-us', backend='espeak')
print('OK' if result else 'FAIL')
`,
    ],
    30000
  );
  if (espeakCheck.success && espeakCheck.stdout.includes('OK')) {
    return { ready: true, needsReinstall: false };
  }
  return { ready: false, needsReinstall: true };
}

function createKokoroSetupPromise(): Promise<void> {
  return (async () => {
    const releaseLock = acquireKokoroInstallLock();
    try {
      const recheck = await checkKokoroEnvironment();
      if (recheck.ready) {
        environmentVerified = true;
        return;
      }

      if (recheck.needsReinstall) {
        // Espeak broken - delete venv and reinstall
        console.warn('⚠️ Kokoro espeak check failed, reinstalling environment...');
        try {
          fs.rmSync(getVenvDir(), { recursive: true, force: true });
        } catch (error) {
          console.error('Failed to remove broken venv:', error);
        }
      }

      console.log('🔧 Setting up Kokoro TTS environment...');

      let pythonCommand = await findPythonCommand();
      if (!pythonCommand) {
        await ensurePythonAvailable();
        pythonCommand = await findPythonCommand();
      }

      if (!pythonCommand) {
        throw new Error(
          'Python not found. Please install Python 3.8+ or enable automatic installation.'
        );
      }

      // Create venv directory
      fs.mkdirSync(getVenvDir(), { recursive: true });

      // Create virtual environment
      console.log('📦 Creating virtual environment...');
      const venvResult = await runCommand(
        pythonCommand.executable,
        [...pythonCommand.prefixArgs, '-m', 'venv', getVenvDir()],
        120000
      );
      if (!venvResult.success) {
        throw new Error(`Failed to create virtual environment: ${venvResult.stderr}`);
      }

      // Install kokoro-onnx, soundfile, espeakng-loader, and Misaki G2P (for pronunciation control)
      console.log('📥 Installing kokoro-onnx and dependencies (this may take a minute)...');
      const numpyInstallResult = await runCommand(
        getVenvPython(),
        [
          '-m',
          'pip',
          'install',
          '--quiet',
          '--no-cache-dir',
          '--upgrade',
          '--force-reinstall',
          'numpy==1.26.4',
        ],
        240000
      );
      if (!numpyInstallResult.success) {
        throw new Error(`Failed to install NumPy: ${numpyInstallResult.stderr}`);
      }

      const kokoroInstallResult = await runCommand(
        getVenvPython(),
        [
          '-m',
          'pip',
          'install',
          '--quiet',
          '--no-cache-dir',
          '--upgrade',
          '--no-deps',
          'kokoro-onnx',
        ],
        240000
      );
      if (!kokoroInstallResult.success) {
        throw new Error(`Failed to install kokoro-onnx: ${kokoroInstallResult.stderr}`);
      }

      const depsInstallResult = await runCommand(
        getVenvPython(),
        [
          '-m',
          'pip',
          'install',
          '--quiet',
          '--no-cache-dir',
          '--upgrade',
          'soundfile',
          'espeakng-loader',
          'misaki[en]', // Misaki G2P with English support
          'num2words', // Required by Misaki
          'onnxruntime',
        ],
        240000
      );
      if (!depsInstallResult.success) {
        throw new Error(`Failed to install Kokoro dependencies: ${depsInstallResult.stderr}`);
      }

      const numpyVersionResult = await runCommand(
        getVenvPython(),
        ['-c', 'import numpy as np; print(np.__version__)'],
        30000
      );
      if (!numpyVersionResult.success) {
        throw new Error(`Failed to verify NumPy version: ${numpyVersionResult.stderr}`);
      }
      if (!numpyVersionResult.stdout.includes('1.26.4')) {
        console.warn(
          `⚠️ Kokoro NumPy version mismatch (${numpyVersionResult.stdout.trim()}); forcing reinstall...`
        );
        const numpyReinstallResult = await runCommand(
          getVenvPython(),
          [
            '-m',
            'pip',
            'install',
            '--quiet',
            '--no-cache-dir',
            '--upgrade',
            '--force-reinstall',
            'numpy==1.26.4',
          ],
          240000
        );
        if (!numpyReinstallResult.success) {
          throw new Error(`Failed to reinstall NumPy: ${numpyReinstallResult.stderr}`);
        }
      }

      // Install spacy English model for Misaki G2P
      console.log('📥 Installing spacy English model...');
      const spacyResult = await runCommand(
        getVenvPython(),
        ['-m', 'spacy', 'download', 'en_core_web_sm'],
        180000
      );
      if (!spacyResult.success) {
        console.warn('⚠️ Failed to install spacy model, pronunciation control may not work');
      }

      // Verify installation
      const verifyResult = await runCommand(getVenvPython(), ['-c', 'import kokoro_onnx']);
      if (!verifyResult.success) {
        throw new Error(`Failed to verify kokoro installation: ${verifyResult.stderr}`);
      }

      // Download Kokoro model files
      await downloadKokoroModels();

      // Install espeak-ng for multilingual support
      await ensureEspeakNg();

      environmentVerified = true;
      console.log('✅ Kokoro TTS environment ready');
    } finally {
      releaseLock();
    }
  })();
}

async function ensureKokoroEnvironment(): Promise<void> {
  // macOS uses the bundled Swift kokoro-tts-helper, skip Python setup
  if (process.platform === 'darwin') {
    environmentVerified = true;
    return;
  }
  const packagedRuntime = !PathManager.isDevMode();

  // Fix pyvenv.cfg if it was created on a different platform (e.g., synced from macOS to Windows)
  fixVenvConfig('kokoro-tts');

  // Return immediately if already verified
  if (environmentVerified) {
    return;
  }

  // Return existing setup promise if already in progress
  if (setupPromise) {
    return setupPromise;
  }

  // Check if environment already exists and is ready (only once)
  const initialCheck = await checkKokoroEnvironment();
  if (initialCheck.ready) {
    environmentVerified = true; // Cache success to avoid repeat checks
    return;
  }

  if (packagedRuntime) {
    setupPromise = (async () => {
      const startWait = Date.now();
      while (Date.now() - startWait < 120000) {
        const check = await checkKokoroEnvironment();
        if (check.ready) {
          environmentVerified = true;
          return true;
        }
        await delay(2000);
      }
      return false;
    })().then(readyAfterWait => {
      if (!readyAfterWait) {
        throw new Error(
          `Kokoro Python environment at ${getVenvDir()} is not ready. ` +
            'This packaged build requires bundled runtime assets (tts.tar.gz) extracted at startup.'
        );
      }
    });

    try {
      await setupPromise;
      return;
    } catch (waitError) {
      const allowBootstrap = shouldAllowKokoroBootstrap();
      if (!allowBootstrap) {
        throw waitError;
      }

      console.warn(
        '⚠️ [KokoroBridge] Runtime extraction did not make Kokoro ready; attempting bootstrap install...'
      );
      try {
        fs.rmSync(getVenvDir(), { recursive: true, force: true });
      } catch {
        // Ignore cleanup errors before bootstrap install attempt.
      }
    } finally {
      setupPromise = null;
    }
  }

  setupPromise = createKokoroSetupPromise();
  try {
    await setupPromise;
  } finally {
    setupPromise = null;
  }
}
async function downloadKokoroModels(): Promise<void> {
  // Keep in sync with checkKokoroEnvironment(). These sizes are intentionally high to
  // force a re-download if a previous download was interrupted.
  const MIN_MODEL_BYTES = 300_000_000;
  const MIN_VOICES_BYTES = 20_000_000;

  const isFileTooSmall = (filePath: string, minBytes: number): boolean => {
    try {
      if (!fs.existsSync(filePath)) {
        return true;
      }
      return fs.statSync(filePath).size < minBytes;
    } catch {
      return true;
    }
  };
  const isVoicesBinaryValid = (filePath: string): boolean => {
    try {
      if (!fs.existsSync(filePath)) {
        return false;
      }
      const fd = fs.openSync(filePath, 'r');
      try {
        const header = Buffer.alloc(6);
        const bytesRead = fs.readSync(fd, header, 0, header.length, 0);
        if (bytesRead < header.length) {
          return false;
        }
        const npyHeader = Buffer.from([0x93, 0x4e, 0x55, 0x4d, 0x50, 0x59]);
        if (header.equals(npyHeader)) {
          return true;
        }
        if (header[0] === 0x50 && header[1] === 0x4b) {
          return true;
        }
        return false;
      } finally {
        fs.closeSync(fd);
      }
    } catch {
      return false;
    }
  };

  fs.mkdirSync(getModelDir(), { recursive: true });

  const modelPath = path.join(getModelDir(), 'kokoro-v1.0.onnx');
  const voicesPath = path.join(getModelDir(), 'voices-v1.0.bin');
  const legacyVoicesJson = path.join(getModelDir(), 'voices.json');
  const legacyVoicesNpy = path.join(getModelDir(), 'voices.npy');
  const bundledVoicesCandidates: string[] = [
    path.resolve(__dirname, '../../../../../../assets/kokoro/voices-v1.0.bin'),
  ];
  // Packaged builds: prefer extraResources (process.resourcesPath/assets/...)
  try {
    bundledVoicesCandidates.push(
      PathManager.getDesktopResourcesPath('assets', 'kokoro', 'voices-v1.0.bin')
    );
  } catch {
    // Ignore: desktop resources may not be available in some dev/test contexts.
  }
  const bundledVoicesPath =
    bundledVoicesCandidates.find(p => fs.existsSync(p) && isVoicesBinaryValid(p)) || null;

  // Download model if missing or incomplete
  if (isFileTooSmall(modelPath, MIN_MODEL_BYTES)) {
    console.log('📥 Downloading Kokoro model (kokoro-v1.0.onnx)...');
    const modelUrl =
      process.env.AGLIT_KOKORO_ONNX_MODEL_URL || resolveKokoroOnnxAssetUrl('kokoro-v1.0.onnx');
    if (!modelUrl) {
      throw new Error(
        'No Kokoro ONNX model URL configured. Set AGLIT_KOKORO_ONNX_MODEL_URL or runtime asset base env.'
      );
    }
    const tempModelPath = `${modelPath}.download`;
    try {
      if (fs.existsSync(tempModelPath)) {
        fs.unlinkSync(tempModelPath);
      }
    } catch {
      // Ignore cleanup errors; we'll overwrite via curl.
    }

    const downloadResult = await runCommand('curl', ['-L', '-o', tempModelPath, modelUrl], 300000);
    if (!downloadResult.success || isFileTooSmall(tempModelPath, MIN_MODEL_BYTES)) {
      try {
        if (fs.existsSync(tempModelPath)) {
          fs.unlinkSync(tempModelPath);
        }
      } catch {
        // Ignore unlink errors
      }
      throw new Error(
        `Failed to download Kokoro model (too small or download failed): ${downloadResult.stderr}`
      );
    }

    try {
      fs.renameSync(tempModelPath, modelPath);
    } catch (error) {
      try {
        fs.copyFileSync(tempModelPath, modelPath);
        fs.unlinkSync(tempModelPath);
      } catch {
        // ignore
      }
      throw new Error(
        `Failed to finalize Kokoro model download: ${
          error instanceof Error ? error.message : String(error)
        }`
      );
    }
  }

  // Download voices if missing or incomplete
  if (isFileTooSmall(voicesPath, MIN_VOICES_BYTES) || !isVoicesBinaryValid(voicesPath)) {
    if (fs.existsSync(legacyVoicesJson)) {
      try {
        fs.unlinkSync(legacyVoicesJson);
      } catch {
        // Ignore unlink errors; we'll attempt overwrite via download.
      }
    }
    if (fs.existsSync(legacyVoicesNpy)) {
      try {
        fs.unlinkSync(legacyVoicesNpy);
      } catch {
        // Ignore unlink errors; we'll attempt overwrite via download.
      }
    }
    if (fs.existsSync(voicesPath)) {
      try {
        fs.unlinkSync(voicesPath);
      } catch {
        // Ignore unlink errors; we'll attempt overwrite via download.
      }
    }
    if (bundledVoicesPath) {
      console.log('📦 Using bundled Kokoro voices (voices-v1.0.bin)...');
      await fs.promises.mkdir(path.dirname(voicesPath), { recursive: true });
      await fs.promises.copyFile(bundledVoicesPath, voicesPath);
      return;
    }
    console.log('📥 Downloading Kokoro voices (voices-v1.0.bin)...');
    const configuredVoicesUrl =
      process.env.AGLIT_KOKORO_ONNX_VOICES_URL || resolveKokoroOnnxAssetUrl('voices-v1.0.bin');
    const voicesUrls = configuredVoicesUrl ? [configuredVoicesUrl] : [];
    if (voicesUrls.length === 0) {
      throw new Error(
        'No Kokoro ONNX voices URL configured. Set AGLIT_KOKORO_ONNX_VOICES_URL or runtime asset base env.'
      );
    }
    let downloaded = false;
    let lastError = '';
    for (const voicesUrl of voicesUrls) {
      const tempVoicesPath = `${voicesPath}.download`;
      try {
        if (fs.existsSync(tempVoicesPath)) {
          fs.unlinkSync(tempVoicesPath);
        }
      } catch {
        // Ignore cleanup errors; we'll overwrite via curl.
      }

      const downloadResult = await runCommand(
        'curl',
        ['-L', '-o', tempVoicesPath, voicesUrl],
        300000
      );
      if (
        downloadResult.success &&
        !isFileTooSmall(tempVoicesPath, MIN_VOICES_BYTES) &&
        isVoicesBinaryValid(tempVoicesPath)
      ) {
        try {
          fs.renameSync(tempVoicesPath, voicesPath);
        } catch {
          try {
            fs.copyFileSync(tempVoicesPath, voicesPath);
            fs.unlinkSync(tempVoicesPath);
          } catch {
            // ignore
          }
        }
        downloaded = true;
        break;
      }
      try {
        if (fs.existsSync(tempVoicesPath)) {
          fs.unlinkSync(tempVoicesPath);
        }
      } catch {
        // ignore
      }
      lastError = downloadResult.stderr || downloadResult.stdout || 'Unknown error';
    }
    if (!downloaded) {
      throw new Error(`Failed to download Kokoro voices: ${lastError}`);
    }
  }
}

let espeakNgAvailable: boolean | null = null;

async function ensureEspeakNg(): Promise<void> {
  // Check if espeakng-loader is available in the venv (bundled espeak-ng)
  const loaderCheck = await runCommand(
    getVenvPython(),
    ['-c', 'import espeakng_loader; print(espeakng_loader.get_library_path())'],
    10000
  );
  espeakNgAvailable = loaderCheck.success;

  if (espeakNgAvailable) {
    console.log('✅ espeakng-loader available for multilingual TTS');
  } else {
    console.warn(
      '⚠️ espeakng-loader not available. Multilingual TTS (Chinese/Japanese/Korean) may not work.'
    );
    console.warn('   English and European languages will still work.');
  }
}

export function isLanguageSupported(langCode: string): boolean {
  const normalized = langCode.toLowerCase().split('-')[0];

  // All languages are supported when espeakng-loader is available (bundled espeak-ng)
  // Languages that require espeak-ng for phonemization
  const requiresEspeakNg = ['zh', 'ja', 'ko'];

  if (requiresEspeakNg.includes(normalized)) {
    // On macOS arm64 we use the MLX helper path, which does not depend on the
    // Python espeakng-loader runtime check used by ONNX fallback.
    if (process.platform === 'darwin' && process.arch === 'arm64' && isMLXAvailable()) {
      return true;
    }
    return espeakNgAvailable === true;
  }

  // English and European languages work with default espeak
  return true;
}

interface RunCommandResult {
  success: boolean;
  stdout: string;
  stderr: string;
}

function runCommand(command: string, args: string[], timeoutMs = 30000): Promise<RunCommandResult> {
  return new Promise(resolve => {
    const proc = spawn(
      command,
      args,
      withWindowsHideSpawn({
        stdio: ['ignore', 'pipe', 'pipe'],
        env: getPythonEnv(),
      })
    );

    let stdout = '';
    let stderr = '';

    const stdoutStream = proc.stdout;
    const stderrStream = proc.stderr;
    if (!stdoutStream || !stderrStream) {
      resolve({ success: false, stdout, stderr: 'Process streams unavailable' });
      return;
    }

    stdoutStream.on('data', chunk => {
      stdout += chunk.toString();
    });

    stderrStream.on('data', chunk => {
      stderr += chunk.toString();
    });

    const timeout = setTimeout(() => {
      proc.kill();
      resolve({ success: false, stdout, stderr: 'Command timed out' });
    }, timeoutMs);

    proc.on('close', code => {
      clearTimeout(timeout);
      resolve({
        success: code === 0,
        stdout,
        stderr,
      });
    });

    proc.on('error', error => {
      clearTimeout(timeout);
      resolve({
        success: false,
        stdout,
        stderr: error.message,
      });
    });
  });
}

export interface SpeakOptions {
  text: string;
  outputPath?: string;
  voice?: string;
  speed?: number;
  lang?: string;
}

type WavInfo = {
  dataOffset: number;
  dataSize: number;
  sampleRate: number;
  numChannels: number;
  bitsPerSample: number;
};

function parseWavInfo(buffer: Buffer): WavInfo | null {
  if (buffer.length < 44) {
    return null;
  }
  if (buffer.toString('ascii', 0, 4) !== 'RIFF') {
    return null;
  }
  if (buffer.toString('ascii', 8, 12) !== 'WAVE') {
    return null;
  }

  let offset = 12;
  let sampleRate = 0;
  let numChannels = 0;
  let bitsPerSample = 0;
  let dataOffset = 0;
  let dataSize = 0;

  while (offset + 8 <= buffer.length) {
    const chunkId = buffer.toString('ascii', offset, offset + 4);
    const chunkSize = buffer.readUInt32LE(offset + 4);
    const chunkDataOffset = offset + 8;

    if (chunkId === 'fmt ') {
      const audioFormat = buffer.readUInt16LE(chunkDataOffset);
      if (audioFormat !== 1) {
        return null;
      }
      numChannels = buffer.readUInt16LE(chunkDataOffset + 2);
      sampleRate = buffer.readUInt32LE(chunkDataOffset + 4);
      bitsPerSample = buffer.readUInt16LE(chunkDataOffset + 14);
    } else if (chunkId === 'data') {
      dataOffset = chunkDataOffset;
      dataSize = chunkSize;
      break;
    }

    offset = chunkDataOffset + chunkSize + (chunkSize % 2);
  }

  if (!dataOffset || !dataSize || !sampleRate || !numChannels || !bitsPerSample) {
    return null;
  }

  return { dataOffset, dataSize, sampleRate, numChannels, bitsPerSample };
}

function buildWavHeader(
  dataSize: number,
  sampleRate: number,
  numChannels: number,
  bitsPerSample: number
): Buffer {
  const byteRate = (sampleRate * numChannels * bitsPerSample) / 8;
  const blockAlign = (numChannels * bitsPerSample) / 8;
  const header = Buffer.alloc(44);

  header.write('RIFF', 0);
  header.writeUInt32LE(36 + dataSize, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(numChannels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write('data', 36);
  header.writeUInt32LE(dataSize, 40);

  return header;
}

export function getVoiceKey(language?: string, gender?: string, accent?: string): string {
  // Default values
  const lang = language || 'en';
  const genderVal = gender || 'female';
  const accentVal = accent || (lang === 'en' ? 'US' : 'GB');

  // Build voice key: lang-accent-gender
  const key = `${lang}-${accentVal}-${genderVal}`;

  // Return the voice name if key exists, otherwise use simple English female voice
  return AVAILABLE_VOICES[key] || 'am_adam:0.5+af_nicole:0.5';
}

export interface SpeakResult {
  outputPath: string;
  error?: string;
  /** Animation markers from ${action:name} */
  animations?: TTSAnimation[];
  /** Knowledge markers from ${knowledge:topic} */
  knowledge?: TTSKnowledge[];
  /** Emotion markers from ${emotion:name} */
  emotions?: TTSEmotion[];
  /** Other namespaced markers */
  markers?: Record<string, TTSMarker[]>;
  /** Phoneme timing for lip sync */
  phonemes?: TTSPhoneme[];
}

export async function speak(options: SpeakOptions): Promise<SpeakResult> {
  try {
    const { text: rawText, speed = DEFAULT_SPEED, lang = 'en-us' } = options;
    const text = preprocessText(rawText);
    const voice = options.voice || 'am_adam:0.5+af_nicole:0.5';

    // Generate output path
    const outputPath = options.outputPath || path.join(os.tmpdir(), `kokoro-${Date.now()}.wav`);

    // Try Swift MLX first (5x faster than ONNX on Apple Silicon)
    if (process.platform === 'darwin' && process.arch === 'arm64') {
      // Self-heal upgrade scenarios where userData contains stale Git LFS pointer files.
      await ensureKokoroMLXModels();
    }
    if (isMLXAvailable()) {
      console.log(
        `🔊 [KokoroBridge] Attempting MLX TTS with voice=${voice}, speed=${speed}, lang=${lang}`
      );
      let mlxResult = await synthesizeMLX(text, outputPath, { voice, speed, lang });
      // On fresh installs, MLX can occasionally fail the first synthesis while background warmup
      // (model download, Metal compilation, voice cache) is still settling. A single warmup+retry
      // makes first-run voice chat much more reliable without enabling the ONNX stack on arm64.
      if (!mlxResult && process.platform === 'darwin' && process.arch === 'arm64') {
        console.warn('⚠️ [KokoroBridge] MLX synthesis failed; attempting warmup+retry once...');
        try {
          await warmupMLX(voice);
        } catch (err) {
          console.warn('⚠️ [KokoroBridge] MLX warmup retry failed:', err);
        }
        mlxResult = await synthesizeMLX(text, outputPath, { voice, speed, lang });
      }
      if (mlxResult) {
        console.log(
          `🔊 [KokoroBridge] MLX TTS: ${mlxResult.duration?.toFixed(2)}s audio in ${mlxResult.elapsed?.toFixed(2)}s`
        );
        return { outputPath: mlxResult.outputPath };
      }
      // MLX failed, fall through to Python/ONNX (if allowed).
    } else if (!mlxUnavailableLogged) {
      const availability = getMLXAvailabilityDetails();
      mlxUnavailableLogged = true;
      console.log(
        `🔊 [KokoroBridge] Swift MLX unavailable (${availability.reason ?? 'unknown'})` +
          (availability.details ? ` ${JSON.stringify(availability.details)}` : '')
      );
    }

    if (!ALLOW_KOKORO_ONNX) {
      return { outputPath, error: 'Swift MLX TTS unavailable; Kokoro ONNX is disabled.' };
    }

    console.log(`🔊 [KokoroBridge] MLX failed, falling back to Python/ONNX`);

    // Fall back to Python/ONNX persistent server
    if (USE_PERSISTENT_TTS_SERVER) {
      try {
        const server = getKokoroServer();
        const response = await server.synthesize(text, outputPath, voice, speed, lang);

        if (response.error) {
          console.warn(`⚠️ [KokoroBridge] Server error: ${response.error}`);
          // Fall through to legacy method
        } else {
          console.log(`🔊 [KokoroBridge] TTS completed in ${response.elapsed?.toFixed(2)}s`);
          return {
            outputPath: response.output_path || outputPath,
            animations: response.animations,
            knowledge: response.knowledge,
            emotions: response.emotions,
            markers: response.markers,
            phonemes: response.phonemes,
          };
        }
      } catch (error: any) {
        // Only log the error once to avoid spam
        if (!isKokoroServerStartupErrorLogged()) {
          setKokoroServerStartupErrorLogged();
          console.error(`❌ [KokoroBridge] Persistent server error: ${error.message}`);
        }
        // Fall through to legacy method
      }
    }

    // Legacy method: spawn a new Python process
    await ensureKokoroEnvironment();

    const modelPath = path.join(getModelDir(), 'kokoro-v1.0.onnx');
    const voicesPath = path.join(getModelDir(), 'voices-v1.0.bin');

    if (!fs.existsSync(modelPath) || !fs.existsSync(voicesPath)) {
      return { outputPath: '', error: 'Kokoro model files not found' };
    }

    // Create Python script to generate speech
    const venvDir = getVenvDir().replace(/\\/g, '/');
    const pythonScript = `
import sys
import os
# Cross-platform site-packages resolution
_venv = '${venvDir}'
if sys.platform == 'win32':
    sys.path.insert(0, os.path.join(_venv, 'Lib', 'site-packages'))
else:
    sys.path.insert(0, _venv + '/lib/python3.11/site-packages')
    sys.path.insert(0, _venv + '/lib/python3.12/site-packages')
    sys.path.insert(0, _venv + '/lib/python3.13/site-packages')

# Set up espeakng-loader environment BEFORE importing kokoro (for multilingual support)
# ESPEAK_DATA_PATH overrides the hardcoded path in the dylib at runtime
try:
    import espeakng_loader
    os.environ['PHONEMIZER_ESPEAK_LIBRARY'] = espeakng_loader.get_library_path()
    os.environ['PHONEMIZER_ESPEAK_DATA_PATH'] = espeakng_loader.get_data_path()
    os.environ['ESPEAK_DATA_PATH'] = espeakng_loader.get_data_path()  # Runtime override for hardcoded paths
except ImportError:
    pass  # espeakng-loader not available, will use system espeak-ng if present

from kokoro_onnx import Kokoro
import soundfile as sf

  kokoro = Kokoro('${modelPath}', '${voicesPath}')

# Handle blended voices (format: "voice1:weight1+voice2:weight2")
voice_spec = '${voice}'
if '+' in voice_spec:
    # Parse blended voice
    parts = voice_spec.split('+')
    blended = None
    for part in parts:
        name, weight = part.split(':')
        emb = kokoro.get_voice_style(name.strip())
        if blended is None:
            blended = emb * float(weight)
        else:
            blended = blended + emb * float(weight)
    voice = blended
else:
    voice = voice_spec

samples, sr = kokoro.create('''${text.replace(/'/g, "\\'")}''', voice=voice, speed=${speed}, lang='${lang}')
sf.write('${outputPath}', samples, sr)
print('OK')
`;

    const proc = spawn(
      getVenvPython(),
      ['-c', pythonScript],
      withWindowsHideSpawn({
        stdio: ['ignore', 'pipe', 'pipe'],
        env: getPythonEnv(),
      })
    );

    let stdout = '';
    let stderr = '';
    const stdoutStream = proc.stdout;
    const stderrStream = proc.stderr;
    if (!stdoutStream || !stderrStream) {
      return { outputPath: '', error: 'Process streams unavailable' };
    }

    stdoutStream.on('data', chunk => {
      stdout += chunk.toString();
    });
    stderrStream.on('data', chunk => {
      stderr += chunk.toString();
    });

    return new Promise(resolve => {
      const timeout = setTimeout(() => {
        proc.kill();
        resolve({ outputPath: '', error: 'Kokoro TTS timed out' });
      }, 60000);

      proc.on('close', code => {
        clearTimeout(timeout);
        if (code !== 0) {
          resolve({
            outputPath: '',
            error: `Kokoro failed: ${stderr || `exit code ${code}`}`,
          });
          return;
        }

        if (!fs.existsSync(outputPath)) {
          resolve({
            outputPath: '',
            error: 'Output file was not created',
          });
          return;
        }

        resolve({ outputPath });
      });

      proc.on('error', error => {
        clearTimeout(timeout);
        resolve({
          outputPath: '',
          error: `Failed to run Kokoro: ${error.message}`,
        });
      });
    });
  } catch (error: any) {
    return {
      outputPath: '',
      error: `Setup failed: ${error.message}`,
    };
  }
}

export async function speakStreaming(
  options: SpeakOptions,
  handlers: {
    onChunk: (chunk: Buffer) => void;
    onDone?: () => void;
    onError?: (message: string) => void;
    chunkMs?: number;
  }
): Promise<{ error?: string }> {
  try {
    const { text: rawText, speed = DEFAULT_SPEED, lang = 'en-us' } = options;
    const text = preprocessText(rawText);
    const voice = options.voice || 'am_adam:0.5+af_nicole:0.5';
    const desiredChunkMs = handlers.chunkMs ?? 160;

    // Try MLX first (5x faster on Apple Silicon)
    if (process.platform === 'darwin' && process.arch === 'arm64') {
      await ensureKokoroMLXModels();
    }
    if (isMLXAvailable()) {
      const tempPath = path.join(
        os.tmpdir(),
        `kokoro-mlx-stream-${Date.now()}-${randomUUID()}.wav`
      );
      let mlxResult = await synthesizeMLX(text, tempPath, { voice, speed, lang });
      if (!mlxResult && process.platform === 'darwin' && process.arch === 'arm64') {
        console.warn('⚠️ [speakStreaming] MLX synthesis failed; attempting warmup+retry once...');
        try {
          await warmupMLX(voice);
        } catch (err) {
          console.warn('⚠️ [speakStreaming] MLX warmup retry failed:', err);
        }
        mlxResult = await synthesizeMLX(text, tempPath, { voice, speed, lang });
      }

      if (mlxResult) {
        // Read the WAV file and stream in chunks
        const wavData = fs.readFileSync(tempPath);
        const wavInfo = parseWavInfo(wavData);

        if (wavInfo) {
          const bytesPerMs =
            (wavInfo.sampleRate * wavInfo.numChannels * (wavInfo.bitsPerSample / 8)) / 1000;
          const chunkSize = Math.max(1, Math.floor(bytesPerMs * desiredChunkMs));
          let audioBuffer = wavData.subarray(wavInfo.dataOffset);

          // Stream chunks
          while (audioBuffer.length >= chunkSize) {
            const slice = audioBuffer.subarray(0, chunkSize);
            audioBuffer = audioBuffer.subarray(chunkSize);
            const header = buildWavHeader(
              slice.length,
              wavInfo.sampleRate,
              wavInfo.numChannels,
              wavInfo.bitsPerSample
            );
            handlers.onChunk(Buffer.concat([header, slice]));
          }

          // Send remaining audio
          if (audioBuffer.length > 0) {
            const header = buildWavHeader(
              audioBuffer.length,
              wavInfo.sampleRate,
              wavInfo.numChannels,
              wavInfo.bitsPerSample
            );
            handlers.onChunk(Buffer.concat([header, audioBuffer]));
          }
        }

        // Cleanup temp file
        fs.unlink(tempPath, () => {});
        handlers.onDone?.();
        return {};
      }
      // MLX failed, fall through to Python/ONNX
    }

    if (!ALLOW_KOKORO_ONNX) {
      const message =
        'Swift/MLX Kokoro TTS failed to start; Python/ONNX fallback is disabled on Apple Silicon macOS.';
      handlers.onError?.(message);
      return { error: message };
    }

    // Fall back to Python/ONNX persistent server
    if (USE_PERSISTENT_TTS_SERVER) {
      try {
        const server = getKokoroServer();
        const tempPath = path.join(os.tmpdir(), `kokoro-stream-${Date.now()}-${randomUUID()}.wav`);
        const startTime = Date.now();

        const response = await server.synthesize(text, tempPath, voice, speed, lang);

        if (response.error) {
          console.warn(`⚠️ [speakStreaming] Server error: ${response.error}`);
          // Fall through to legacy method
        } else {
          const elapsed = Date.now() - startTime;
          console.log(`🔊 [speakStreaming] TTS synthesis: ${elapsed}ms`);

          // Read the WAV file and stream in chunks
          const wavData = fs.readFileSync(tempPath);
          const wavInfo = parseWavInfo(wavData);

          if (wavInfo) {
            const bytesPerMs =
              (wavInfo.sampleRate * wavInfo.numChannels * (wavInfo.bitsPerSample / 8)) / 1000;
            const chunkSize = Math.max(1, Math.floor(bytesPerMs * desiredChunkMs));
            let audioBuffer = wavData.subarray(wavInfo.dataOffset);

            // Stream chunks
            while (audioBuffer.length >= chunkSize) {
              const slice = audioBuffer.subarray(0, chunkSize);
              audioBuffer = audioBuffer.subarray(chunkSize);
              const header = buildWavHeader(
                slice.length,
                wavInfo.sampleRate,
                wavInfo.numChannels,
                wavInfo.bitsPerSample
              );
              handlers.onChunk(Buffer.concat([header, slice]));
            }

            // Send remaining audio
            if (audioBuffer.length > 0) {
              const header = buildWavHeader(
                audioBuffer.length,
                wavInfo.sampleRate,
                wavInfo.numChannels,
                wavInfo.bitsPerSample
              );
              handlers.onChunk(Buffer.concat([header, audioBuffer]));
            }
          }

          // Cleanup temp file
          fs.unlink(tempPath, () => {});

          handlers.onDone?.();
          return {};
        }
      } catch (error: any) {
        console.warn(`⚠️ [speakStreaming] Server error, falling back: ${error.message}`);
        // Fall through to legacy method
      }
    }

    // Legacy method: spawn a new Python process (slow cold start)
    await ensureKokoroEnvironment();

    const modelPath = path.join(getModelDir(), 'kokoro-v1.0.onnx');
    const voicesPath = path.join(getModelDir(), 'voices-v1.0.bin');

    if (!fs.existsSync(modelPath) || !fs.existsSync(voicesPath)) {
      return { error: 'Kokoro model files not found' };
    }

    const venvDirForScript = getVenvDir().replace(/\\/g, '/');
    const pythonScript = `
import sys
import os
import io
# Cross-platform site-packages resolution
_venv = '${venvDirForScript}'
if sys.platform == 'win32':
    sys.path.insert(0, os.path.join(_venv, 'Lib', 'site-packages'))
else:
    sys.path.insert(0, _venv + '/lib/python3.11/site-packages')
    sys.path.insert(0, _venv + '/lib/python3.12/site-packages')
    sys.path.insert(0, _venv + '/lib/python3.13/site-packages')

try:
    import espeakng_loader
    os.environ['PHONEMIZER_ESPEAK_LIBRARY'] = espeakng_loader.get_library_path()
    os.environ['PHONEMIZER_ESPEAK_DATA_PATH'] = espeakng_loader.get_data_path()
    os.environ['ESPEAK_DATA_PATH'] = espeakng_loader.get_data_path()  # Runtime override
except ImportError:
    pass

from kokoro_onnx import Kokoro
import soundfile as sf

  kokoro = Kokoro('${modelPath}', '${voicesPath}')

voice_spec = '${voice}'
if '+' in voice_spec:
    parts = voice_spec.split('+')
    blended = None
    for part in parts:
        name, weight = part.split(':')
        emb = kokoro.get_voice_style(name.strip())
        if blended is None:
            blended = emb * float(weight)
        else:
            blended = blended + emb * float(weight)
    voice = blended
else:
    voice = voice_spec

samples, sr = kokoro.create('''${text.replace(/'/g, "\\'")}''', voice=voice, speed=${speed}, lang='${lang}')
buf = io.BytesIO()
sf.write(buf, samples, sr, format='WAV')
data = buf.getvalue()
chunk_size = 65536
out = sys.stdout.buffer
for i in range(0, len(data), chunk_size):
    out.write(data[i:i+chunk_size])
    out.flush()
`;

    const proc = spawn(
      getVenvPython(),
      ['-c', pythonScript],
      withWindowsHideSpawn({
        stdio: ['ignore', 'pipe', 'pipe'],
        env: getPythonEnv(),
      })
    );

    const stdoutStream = proc.stdout;
    const stderrStream = proc.stderr;
    if (!stdoutStream || !stderrStream) {
      throw new Error('Process streams unavailable');
    }

    let stderr = '';
    let headerBuffer = Buffer.alloc(0);
    let audioBuffer = Buffer.alloc(0);
    let wavInfo: WavInfo | null = null;
    let chunkSize = 0;

    const flushChunks = () => {
      if (!wavInfo || chunkSize === 0) {
        return;
      }
      while (audioBuffer.length >= chunkSize) {
        const slice = audioBuffer.subarray(0, chunkSize);
        audioBuffer = audioBuffer.subarray(chunkSize);
        const header = buildWavHeader(
          slice.length,
          wavInfo.sampleRate,
          wavInfo.numChannels,
          wavInfo.bitsPerSample
        );
        handlers.onChunk(Buffer.concat([header, slice]));
      }
    };

    stdoutStream.on('data', chunk => {
      if (!wavInfo) {
        headerBuffer = Buffer.concat([headerBuffer, chunk]);
        const parsed = parseWavInfo(headerBuffer);
        if (parsed) {
          wavInfo = parsed;
          const bytesPerMs =
            (parsed.sampleRate * parsed.numChannels * (parsed.bitsPerSample / 8)) / 1000;
          chunkSize = Math.max(1, Math.floor(bytesPerMs * desiredChunkMs));
          const dataStart = parsed.dataOffset;
          if (headerBuffer.length > dataStart) {
            audioBuffer = Buffer.concat([audioBuffer, headerBuffer.subarray(dataStart)]);
          }
          headerBuffer = Buffer.alloc(0);
          flushChunks();
        }
        return;
      }

      audioBuffer = Buffer.concat([audioBuffer, chunk]);
      flushChunks();
    });

    stderrStream.on('data', chunk => {
      stderr += chunk.toString();
    });

    return await new Promise(resolve => {
      const timeout = setTimeout(() => {
        proc.kill();
        const message = stderr || 'Kokoro TTS timed out';
        handlers.onError?.(message);
        resolve({ error: message });
      }, 60000);

      proc.on('close', code => {
        clearTimeout(timeout);
        if (code !== 0) {
          const message = stderr || `exit code ${code}`;
          handlers.onError?.(message);
          resolve({ error: `Kokoro failed: ${message}` });
          return;
        }
        if (wavInfo && audioBuffer.length > 0) {
          const header = buildWavHeader(
            audioBuffer.length,
            wavInfo.sampleRate,
            wavInfo.numChannels,
            wavInfo.bitsPerSample
          );
          handlers.onChunk(Buffer.concat([header, audioBuffer]));
        }
        handlers.onDone?.();
        resolve({});
      });

      proc.on('error', error => {
        clearTimeout(timeout);
        const message = error.message;
        handlers.onError?.(message);
        resolve({ error: `Failed to run kokoro: ${message}` });
      });
    });
  } catch (error: any) {
    const message = error.message || 'Streaming setup failed';
    handlers.onError?.(message);
    return { error: `Setup failed: ${message}` };
  }
}

export async function speakAndPlay(options: SpeakOptions): Promise<{ error?: string }> {
  const result = await speak(options);

  if (result.error) {
    return { error: result.error };
  }

  // Play using afplay (macOS) or other system player
  const playResult = await runCommand('afplay', [result.outputPath], 60000);

  // Clean up temp file
  try {
    fs.unlinkSync(result.outputPath);
  } catch (err) {
    console.warn('Failed to clean up temp audio file:', err);
  }

  if (!playResult.success) {
    return { error: `Failed to play audio: ${playResult.stderr}` };
  }

  return {};
}

export async function playAudioFile(filePath: string): Promise<{ error?: string }> {
  const playResult = await runCommand('afplay', [filePath], 60000);
  if (!playResult.success) {
    return { error: `Failed to play audio: ${playResult.stderr}` };
  }
  return {};
}

/**
 * Synthesize text to a WAV file at the specified path.
 * Use this for pre-caching audio or generating files for later playback.
 */
export async function synthesizeToFile(
  text: string,
  outputPath: string,
  options?: {
    voice?: string;
    speed?: number;
    lang?: KokoroLangCode;
    preprocessText?: boolean;
  }
): Promise<{ success: boolean; error?: string }> {
  const processedText =
    options?.preprocessText === false ? String(text ?? '') : preprocessText(text);
  const voice = options?.voice ?? 'am_adam:0.5+af_nicole:0.5';
  const speed = options?.speed ?? 1.2;
  const lang = options?.lang ?? 'en-us';

  try {
    // Ensure parent directory exists before writing
    const outputDir = path.dirname(outputPath);
    if (!fs.existsSync(outputDir)) {
      fs.mkdirSync(outputDir, { recursive: true });
    }
    // Try MLX first (5x faster on Apple Silicon)
    if (process.platform === 'darwin' && process.arch === 'arm64') {
      await ensureKokoroMLXModels();
    }
    if (isMLXAvailable()) {
      const mlxStart = Date.now();
      let mlxResult = await synthesizeMLX(processedText, outputPath, { voice, speed, lang });
      if (!mlxResult && process.platform === 'darwin' && process.arch === 'arm64') {
        console.warn('⚠️ [KokoroBridge] MLX synthesis failed; attempting warmup+retry once...');
        try {
          await warmupMLX(voice);
        } catch (err) {
          console.warn('⚠️ [KokoroBridge] MLX warmup retry failed:', err);
        }
        mlxResult = await synthesizeMLX(processedText, outputPath, { voice, speed, lang });
      }
      if (mlxResult) {
        const producedPath = mlxResult.outputPath || outputPath;
        if (producedPath !== outputPath && fs.existsSync(producedPath)) {
          fs.copyFileSync(producedPath, outputPath);
        }
        if (!fs.existsSync(outputPath)) {
          return {
            success: false,
            error: `MLX synthesis completed but output file was not created at ${outputPath}`,
          };
        }
        console.log(
          `🔊 [KokoroBridge] MLX TTS: ${mlxResult.duration?.toFixed(2)}s audio in ${Date.now() - mlxStart}ms`
        );
        return { success: true };
      }
      // MLX failed, fall through to Python/ONNX
      if (ALLOW_KOKORO_ONNX) {
        console.log(
          `⚠️ [KokoroBridge] MLX TTS failed after ${Date.now() - mlxStart}ms, falling back to ONNX`
        );
      }
    } else if (!mlxUnavailableLogged) {
      const availability = getMLXAvailabilityDetails();
      mlxUnavailableLogged = true;
      console.log(
        `🔊 [KokoroBridge] Swift MLX unavailable (${availability.reason ?? 'unknown'})` +
          (availability.details ? ` ${JSON.stringify(availability.details)}` : '')
      );
    }

    if (!ALLOW_KOKORO_ONNX) {
      return {
        success: false,
        error:
          'Swift/MLX Kokoro TTS failed to start; Python/ONNX fallback is disabled on Apple Silicon macOS.',
      };
    }

    // Fall back to Python/ONNX
    if (USE_PERSISTENT_TTS_SERVER) {
      const server = getKokoroServer();
      await server.start();
      const result = await server.synthesize(processedText, outputPath, voice, speed, lang);
      if (result.error) {
        return { success: false, error: result.error };
      }
      return { success: true };
    } else {
      // Legacy path - use speak() and copy the file
      const result = await speak({ text: processedText, voice, speed, lang });
      if (result.error || !result.outputPath) {
        return { success: false, error: result.error ?? 'No audio generated' };
      }
      fs.copyFileSync(result.outputPath, outputPath);
      return { success: true };
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { success: false, error: message };
  }
}

export function warmupKokoroEnvironment(): void {
  if (shouldSkipBackgroundKokoroWarmup()) {
    console.log('🔊 [KokoroBridge] Skipping background warmup for managed Linux runtime.');
    return;
  }

  if (backgroundWarmupScheduled) {
    return;
  }

  backgroundWarmupScheduled = true;

  const kickOff = async () => {
    try {
      // Get root agent's voice for warmup to prime the correct voice embedding cache
      let rootAgentVoice: string | undefined;
      try {
        const { container } = await import('tsyringe');
        const agentManagementService = container.resolve('AgentManagementService') as {
          getAgent: (id: string) => Promise<{ providerSettings?: { ttsVoice?: string } } | null>;
        };
        const rootAgent = await agentManagementService.getAgent('root-agent');
        rootAgentVoice = rootAgent?.providerSettings?.ttsVoice;
        if (rootAgentVoice) {
          console.log(`🔊 [KokoroBridge] Using root agent voice for warmup: ${rootAgentVoice}`);
        }
      } catch (err) {
        console.warn('⚠️ [KokoroBridge] Could not get root agent voice, using default:', err);
      }

      // Try Swift MLX first (5x faster on Apple Silicon)
      // isMLXAvailable() returns false on non-macOS, so this only runs on macOS
      if (process.platform === 'darwin' && process.arch === 'arm64') {
        await ensureKokoroMLXModels();
      }
      if (isMLXAvailable()) {
        console.log('🔊 [KokoroBridge] Starting Swift MLX TTS server (GPU-accelerated)...');
        const mlxReady = await warmupMLX(rootAgentVoice);
        if (mlxReady) {
          console.log('✅ [KokoroBridge] Swift MLX TTS server ready');
          return; // MLX is ready, no need for Python/ONNX
        }
        console.log('⚠️ [KokoroBridge] Swift MLX warmup failed, falling back to Python/ONNX...');
      } else {
        const availability = getMLXAvailabilityDetails();
        console.log(
          `🔊 [KokoroBridge] Swift MLX not available (${availability.reason ?? 'unknown'})` +
            (availability.details ? ` ${JSON.stringify(availability.details)}` : '') +
            '; using Python/ONNX'
        );
      }

      if (!ALLOW_KOKORO_ONNX) {
        console.warn('⚠️ [KokoroBridge] Swift MLX unavailable; Kokoro ONNX disabled.');
        return;
      }

      // Fall back to Python/ONNX
      if (USE_PERSISTENT_TTS_SERVER) {
        // Start the persistent server (which preloads the model)
        console.log('🔊 [KokoroBridge] Starting Python/ONNX TTS server...');
        const server = getKokoroServer();
        await server.start();
        console.log('✅ [KokoroBridge] Python/ONNX TTS server ready');
      } else {
        // Legacy: just ensure environment is set up
        await ensureKokoroEnvironment();

        // Preload the model by running a quick synthesis
        console.log('🔊 [KokoroBridge] Preloading model...');
        const startTime = Date.now();
        const preloadResult = await speak({ text: 'Ready', speed: 1.5 });
        const elapsed = Date.now() - startTime;

        if (preloadResult.error) {
          console.warn(`⚠️ [KokoroBridge] Preload failed: ${preloadResult.error}`);
        } else {
          console.log(`✅ [KokoroBridge] Model preloaded in ${elapsed}ms`);
          if (preloadResult.outputPath && fs.existsSync(preloadResult.outputPath)) {
            fs.unlinkSync(preloadResult.outputPath);
          }
        }
      }
    } catch (error) {
      backgroundWarmupScheduled = false;
      const message =
        error instanceof Error
          ? error.message
          : typeof error === 'string'
            ? error
            : 'Unknown error';
      console.warn(`⚠️ [KokoroBridge] Background warmup failed: ${message}`);
    }
  };

  setTimeout(() => {
    void kickOff();
  }, 0);
}

/**
 * Prime the TTS engine with a specific voice configuration.
 * This synthesizes a short phrase to warm up the voice-specific JIT cache.
 * Call this when voice mode starts to reduce first-utterance latency.
 */
export async function primeAgentVoice(options: {
  voice?: string;
  speed?: number;
  lang?: KokoroLangCode;
}): Promise<void> {
  const { voice = 'am_adam:0.5+af_nicole:0.5', speed = DEFAULT_SPEED, lang = 'en-us' } = options;

  try {
    const startTime = Date.now();

    // Synthesize a short phrase to warm up the voice-specific pipeline
    const tempPath = path.join(os.tmpdir(), `kokoro-prime-${Date.now()}.wav`);
    const result = await synthesizeToFile('Ready', tempPath, { voice, speed, lang });

    const elapsed = Date.now() - startTime;

    if (result.success) {
      // Only log if priming was slow (> 1 second) to reduce log noise
      if (elapsed > 1000) {
        console.log(`✅ [KokoroBridge] Voice primed in ${elapsed}ms`);
      }
      // Clean up temp file
      try {
        fs.unlinkSync(tempPath);
      } catch {
        // Ignore cleanup errors
      }
    } else {
      console.warn(`⚠️ [KokoroBridge] Voice priming failed: ${result.error}`);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.warn(`⚠️ [KokoroBridge] Voice priming error: ${message}`);
  }
}
