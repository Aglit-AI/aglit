import { spawn, spawnSync, ChildProcess } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { PathManager } from '../utils/path-manager';
import { randomUUID } from 'crypto';
import * as readline from 'readline';
import FormData from 'form-data';

// ============================================================================
// Groq Whisper API (Free, Fast Cloud STT)
// ============================================================================

const GROQ_API_URL = 'https://api.groq.com/openai/v1/audio/transcriptions';

/**
 * Transcribe audio using Groq's free Whisper API
 * Requires GROQ_API_KEY environment variable
 */
async function transcribeWithGroq(
  audioPath: string,
  options: { language?: string } = {}
): Promise<{ text: string; language?: string; error?: string }> {
  const apiKey = process.env.GROQ_API_KEY;
  if (!apiKey) {
    return { text: '', error: 'GROQ_API_KEY not set. Get a free key at https://console.groq.com' };
  }

  try {
    // Read the audio file
    const audioBuffer = fs.readFileSync(audioPath);
    const fileName = path.basename(audioPath);

    // Create form data
    const form = new FormData();
    form.append('file', audioBuffer, {
      filename: fileName,
      contentType: 'audio/wav',
    });
    form.append('model', 'whisper-large-v3');
    form.append('response_format', 'verbose_json');
    if (options.language) {
      form.append('language', options.language);
    }

    // Make the API request using node-fetch compatible approach
    const formBuffer = form.getBuffer();
    const formHeaders = form.getHeaders();

    const response = await fetch(GROQ_API_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        ...formHeaders,
      },
      body: formBuffer as unknown as BodyInit,
    });

    if (!response.ok) {
      const errorText = await response.text();
      console.error(`❌ [Groq] API error: ${response.status} ${errorText}`);
      return { text: '', error: `Groq API error: ${response.status}` };
    }

    const result = (await response.json()) as { text: string; language?: string };
    console.log(`✅ [Groq] Transcription: "${result.text}" (lang: ${result.language || 'auto'})`);
    return { text: result.text, language: result.language };
  } catch (error: any) {
    console.error(`❌ [Groq] Error: ${error.message}`);
    return { text: '', error: error.message };
  }
}

/**
 * STT Backend Selection
 * - 'qwen': NVIDIA Canary-Qwen-2.5B, #1 on Open ASR Leaderboard (5.63% WER)
 * - 'groq': Free cloud Whisper API via Groq (fast, reliable)
 * - 'moonshine': 5-15x faster local, lower memory, good for real-time
 * - 'whisper': Local Whisper, better accuracy, speaker diarization
 */
const STT_BACKEND = (process.env.AGLIT_STT_BACKEND || 'qwen') as
  | 'qwen'
  | 'groq'
  | 'moonshine'
  | 'whisper';

function getScriptPath(): string {
  if (STT_BACKEND === 'qwen') {
    return process.env.QWEN_SCRIPT || resolveQwenScriptPath();
  }
  if (STT_BACKEND === 'moonshine') {
    return process.env.MOONSHINE_SCRIPT || resolveMoonshineScriptPath();
  }
  return process.env.WHISPER_SCRIPT || resolveWhisperScriptPath();
}

function getVenvDir(): string {
  const venvNames: Record<string, string> = {
    qwen: 'qwen-stt',
    moonshine: 'moonshine',
    whisper: 'whisper',
    groq: 'whisper', // Groq uses cloud, no local venv needed
  };
  return path.join(
    PathManager.getUserDataPath(),
    'python-venvs',
    venvNames[STT_BACKEND] || 'whisper'
  );
}
function getVenvPython(): string {
  return path.join(getVenvDir(), 'bin', 'python3');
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

function resolveQwenScriptPath(): string {
  const dir = __dirname;
  const candidates: string[] = [];

  // Development paths - check if cwd is workspace root or package root
  const cwd = process.cwd();
  if (cwd.endsWith('packages/desktop-app')) {
    candidates.push(path.resolve(cwd, 'api/scripts/qwen_transcribe.py'));
  } else {
    candidates.push(path.resolve(cwd, 'packages/desktop-app/api/scripts/qwen_transcribe.py'));
  }

  // Try PathManager.getAppInstallationPath() for packaged app
  try {
    const appPath = PathManager.getAppInstallationPath();
    candidates.push(path.join(appPath, 'api/scripts/qwen_transcribe.py'));
    candidates.push(path.join(appPath, 'scripts/qwen_transcribe.py'));
  } catch {
    // PathManager may not be available yet
  }

  // Runtime/dist paths (for built/packaged application)
  candidates.push(
    path.resolve(dir, '../../scripts/qwen_transcribe.py'),
    path.resolve(dir, '../../../scripts/qwen_transcribe.py'),
    path.resolve(dir, '../../../../scripts/qwen_transcribe.py'),
    path.resolve(dir, '../scripts/qwen_transcribe.py')
  );

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }

  return candidates[0];
}

function resolveQwenServerPath(): string {
  const dir = __dirname;
  const candidates: string[] = [];

  // Development paths - check if cwd is workspace root or package root
  const cwd = process.cwd();
  if (cwd.endsWith('packages/desktop-app')) {
    candidates.push(path.resolve(cwd, 'api/scripts/qwen_server.py'));
  } else {
    candidates.push(path.resolve(cwd, 'packages/desktop-app/api/scripts/qwen_server.py'));
  }

  // Try PathManager.getAppInstallationPath() for packaged app
  try {
    const appPath = PathManager.getAppInstallationPath();
    candidates.push(path.join(appPath, 'api/scripts/qwen_server.py'));
    candidates.push(path.join(appPath, 'scripts/qwen_server.py'));
  } catch {
    // PathManager may not be available yet
  }

  // Runtime/dist paths (for built/packaged application)
  candidates.push(
    path.resolve(dir, '../../scripts/qwen_server.py'),
    path.resolve(dir, '../../../scripts/qwen_server.py'),
    path.resolve(dir, '../../../../scripts/qwen_server.py'),
    path.resolve(dir, '../scripts/qwen_server.py')
  );

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }

  return candidates[0];
}

// ============================================================================
// Persistent Moonshine Server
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
    // Ensure Python environment is ready
    await ensurePythonEnvironment();

    const serverPath = resolveMoonshineServerPath();
    if (!fs.existsSync(serverPath)) {
      throw new Error(`Moonshine server script not found at ${serverPath}`);
    }

    console.log('🎤 [MoonshineServer] Starting persistent server...');

    return new Promise((resolve, reject) => {
      this.process = spawn(getVenvPython(), [serverPath], {
        stdio: ['pipe', 'pipe', 'pipe'],
        env: { ...process.env },
      });

      this.rl = readline.createInterface({
        input: this.process.stdout!,
        crlfDelay: Infinity,
      });

      this.rl.on('line', line => {
        try {
          const response: MoonshineResponse = JSON.parse(line);

          if (response.ready) {
            console.log(
              `✅ [MoonshineServer] Ready (preload: ${response.pong ? 'cached' : `${(response as any).preload_time?.toFixed(1)}s`})`
            );
            this.isReady = true;
            this.restartCount = 0;
            resolve();
            return;
          }

          if (response.fatal) {
            console.error(`❌ [MoonshineServer] Fatal error: ${response.error}`);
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
          console.warn(`⚠️ [MoonshineServer] Invalid response: ${line}`);
        }
      });

      this.process.stderr?.on('data', data => {
        const msg = data.toString().trim();
        if (msg) {
          console.log(`🎤 [MoonshineServer] ${msg}`);
        }
      });

      this.process.on('error', err => {
        console.error(`❌ [MoonshineServer] Process error: ${err.message}`);
        this.cleanup();
        reject(err);
      });

      this.process.on('exit', (code, signal) => {
        console.log(`🎤 [MoonshineServer] Process exited (code=${code}, signal=${signal})`);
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
          console.log(
            `🎤 [MoonshineServer] Attempting restart ${this.restartCount}/${this.maxRestarts}...`
          );
          this.startPromise = null;
          this.start().catch(console.error);
        }
      });

      // Timeout for initial startup
      setTimeout(() => {
        if (!this.isReady) {
          console.error('❌ [MoonshineServer] Startup timeout');
          this.cleanup();
          reject(new Error('Server startup timeout'));
        }
      }, 120000); // 2 minutes for initial model load
    });
  }

  async transcribe(
    audioPath: string,
    model: string = 'base', // Use base for better accuracy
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
        reject(new Error('Transcription request timeout'));
      }, 60000); // 1 minute per request

      this.pendingRequests.set(id, { resolve, reject, timeout });

      try {
        this.process!.stdin!.write(JSON.stringify(request) + '\n');
      } catch (e: any) {
        clearTimeout(timeout);
        this.pendingRequests.delete(id);
        reject(new Error(`Failed to send request: ${e.message}`));
      }
    });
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
}

// Singleton instance - use global to survive hot-reloads in dev mode
// Without this, each hot-reload resets the module and loses the server reference
declare global {
  // eslint-disable-next-line no-var
  var __moonshineServer: MoonshineServer | undefined;
  // eslint-disable-next-line no-var
  var __moonshineServerStartupErrorLogged: boolean | undefined;
  // eslint-disable-next-line no-var
  var __qwenServer: QwenServer | undefined;
  // eslint-disable-next-line no-var
  var __qwenServerStartupErrorLogged: boolean | undefined;
}

function getMoonshineServer(): MoonshineServer {
  if (!global.__moonshineServer) {
    global.__moonshineServer = new MoonshineServer();
  }
  return global.__moonshineServer;
}

// Track if we've already logged the server startup error to avoid spam
function isServerStartupErrorLogged(): boolean {
  if (STT_BACKEND === 'qwen') {
    return global.__qwenServerStartupErrorLogged === true;
  }
  return global.__moonshineServerStartupErrorLogged === true;
}

function setServerStartupErrorLogged(): void {
  if (STT_BACKEND === 'qwen') {
    global.__qwenServerStartupErrorLogged = true;
  } else {
    global.__moonshineServerStartupErrorLogged = true;
  }
}

// ============================================================================
// Persistent Qwen Server (NVIDIA Canary-Qwen-2.5B)
// ============================================================================

interface QwenRequest {
  id: string;
  audio_path?: string;
  cmd?: 'ping' | 'shutdown';
}

interface QwenResponse {
  id: string;
  text?: string;
  language?: string;
  duration?: number;
  elapsed?: number;
  segments?: Array<{ start: number; end: number; text: string }>;
  error?: string;
  ready?: boolean;
  pong?: boolean;
  shutdown?: boolean;
  fatal?: boolean;
}

class QwenServer {
  private process: ChildProcess | null = null;
  private rl: readline.Interface | null = null;
  private pendingRequests: Map<
    string,
    {
      resolve: (response: QwenResponse) => void;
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
    // Ensure Python environment is ready
    await ensurePythonEnvironment();

    const serverPath = resolveQwenServerPath();
    if (!fs.existsSync(serverPath)) {
      throw new Error(`Qwen server script not found at ${serverPath}`);
    }

    console.log('🎤 [QwenServer] Starting persistent NVIDIA Canary-Qwen-2.5B server...');

    return new Promise((resolve, reject) => {
      this.process = spawn(getVenvPython(), [serverPath], {
        stdio: ['pipe', 'pipe', 'pipe'],
        env: { ...process.env },
      });

      this.rl = readline.createInterface({
        input: this.process.stdout!,
        crlfDelay: Infinity,
      });

      this.rl.on('line', line => {
        try {
          const response: QwenResponse = JSON.parse(line);

          if (response.ready) {
            console.log(
              `✅ [QwenServer] Ready (preload: ${(response as any).preload_time?.toFixed(1)}s)`
            );
            this.isReady = true;
            this.restartCount = 0;
            resolve();
            return;
          }

          if (response.fatal) {
            console.error(`❌ [QwenServer] Fatal error: ${response.error}`);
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
          console.warn(`⚠️ [QwenServer] Invalid response: ${line}`);
        }
      });

      this.process.stderr?.on('data', data => {
        const msg = data.toString().trim();
        if (msg) {
          console.log(`🎤 [QwenServer] ${msg}`);
        }
      });

      this.process.on('error', err => {
        console.error(`❌ [QwenServer] Process error: ${err.message}`);
        this.cleanup();
        reject(err);
      });

      this.process.on('exit', (code, signal) => {
        console.log(`🎤 [QwenServer] Process exited (code=${code}, signal=${signal})`);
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
          console.log(
            `🎤 [QwenServer] Attempting restart ${this.restartCount}/${this.maxRestarts}...`
          );
          this.startPromise = null;
          this.start().catch(console.error);
        }
      });

      // Timeout for initial startup (longer for Qwen due to model size)
      setTimeout(() => {
        if (!this.isReady) {
          console.error('❌ [QwenServer] Startup timeout');
          this.cleanup();
          reject(new Error('Server startup timeout'));
        }
      }, 300000); // 5 minutes for initial model load (Qwen is larger)
    });
  }

  async transcribe(audioPath: string): Promise<QwenResponse> {
    if (!this.isReady || !this.process) {
      await this.start();
    }

    const id = randomUUID();
    const request: QwenRequest = {
      id,
      audio_path: audioPath,
    };

    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pendingRequests.delete(id);
        reject(new Error('Transcription request timeout'));
      }, 120000); // 2 minutes per request (Qwen may be slower)

      this.pendingRequests.set(id, { resolve, reject, timeout });

      try {
        this.process!.stdin!.write(JSON.stringify(request) + '\n');
      } catch (e: any) {
        clearTimeout(timeout);
        this.pendingRequests.delete(id);
        reject(new Error(`Failed to send request: ${e.message}`));
      }
    });
  }

  async ping(): Promise<boolean> {
    if (!this.isReady || !this.process) {
      return false;
    }

    try {
      const id = randomUUID();
      const request: QwenRequest = { id, cmd: 'ping' };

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
}

function getQwenServer(): QwenServer {
  if (!global.__qwenServer) {
    global.__qwenServer = new QwenServer();
  }
  return global.__qwenServer;
}

// Use persistent server for Moonshine or Qwen transcription
const USE_PERSISTENT_SERVER = STT_BACKEND === 'moonshine' || STT_BACKEND === 'qwen';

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
    qwen: 'install-qwen-stt.js',
    moonshine: 'install-moonshine.js',
    whisper: 'install-whisper.js',
    groq: 'install-whisper.js', // Groq uses cloud, no local install needed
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
async function isPythonEnvReady(): Promise<boolean> {
  if (!fs.existsSync(getVenvPython())) {
    return false;
  }

  // Check for the appropriate backend module
  const checkCommands: Record<string, string> = {
    qwen: 'from nemo.collections.speechlm2.models import SALM; print("ok")',
    moonshine: 'from transformers import MoonshineForConditionalGeneration; print("ok")',
    whisper: 'from faster_whisper import WhisperModel; print("ok")',
    groq: 'print("ok")', // Groq uses cloud API, no local dependencies
  };
  const checkCommand = checkCommands[STT_BACKEND] || checkCommands.whisper;

  return new Promise(resolve => {
    const proc = spawn(getVenvPython(), ['-c', checkCommand], {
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

    // Fallback timeout
    setTimeout(() => cleanup(false), 6000);
  });
}

async function ensurePythonEnvironment(): Promise<void> {
  // Return existing setup promise if already in progress
  if (setupPromise) {
    return setupPromise;
  }

  // Check if environment already exists and is ready (async, non-blocking)
  if (await isPythonEnvReady()) {
    return; // Environment is ready
  }

  const backendNames: Record<string, string> = {
    qwen: 'Canary-Qwen-2.5B',
    moonshine: 'Moonshine',
    whisper: 'Whisper',
    groq: 'Groq',
  };
  const backendName = backendNames[STT_BACKEND] || 'Whisper';

  // Create the setup promise
  setupPromise = (async () => {
    try {
      console.log(`🔧 Setting up ${backendName} environment...`);

      // Try to use the installer script if available
      const installerPath = resolveInstaller();
      if (installerPath) {
        console.log(`📦 Using ${backendName} installer script...`);
        // Qwen needs longer timeout due to larger model and NeMo installation
        const timeoutMs = STT_BACKEND === 'qwen' ? 1800000 : 600000; // 30 min for Qwen, 10 min for others
        const installResult = spawnSync('node', [installerPath], {
          encoding: 'utf8',
          timeout: timeoutMs,
          stdio: 'inherit', // Show output in real-time
        });

        if (installResult.status === 0) {
          console.log(`✅ ${backendName} installed successfully via installer script`);
          return;
        } else {
          console.warn('⚠️ Installer script failed, falling back to manual installation');
        }
      } else {
        console.log('⚠️ Installer script not found, using manual installation');
      }

      // Fallback to manual installation
      await manualInstallation();
    } catch (error) {
      setupPromise = null; // Reset so it can be retried
      throw error;
    }
  })();

  return setupPromise;
}

async function manualInstallation(): Promise<void> {
  const backendNames: Record<string, string> = {
    qwen: 'Canary-Qwen-2.5B',
    moonshine: 'Moonshine',
    whisper: 'Whisper',
    groq: 'Groq',
  };
  const backendName = backendNames[STT_BACKEND] || 'Whisper';
  console.log(`🔧 Manual ${backendName} installation...`);

  // Find system Python
  const systemPython = process.env.PYTHON3 || 'python3';

  // Verify Python is available
  const pythonCheck = spawnSync(systemPython, ['--version'], { encoding: 'utf8' });
  if (pythonCheck.status !== 0) {
    throw new Error(`Python not found. Please install Python 3.10+ (tried: ${systemPython})`);
  }

  // Create venv directory
  fs.mkdirSync(getVenvDir(), { recursive: true });

  // Create virtual environment
  console.log('📦 Creating virtual environment...');
  const venvResult = spawnSync(systemPython, ['-m', 'venv', getVenvDir()], {
    encoding: 'utf8',
    timeout: 30000,
  });

  if (venvResult.status !== 0) {
    throw new Error(`Failed to create virtual environment: ${venvResult.stderr}`);
  }

  if (STT_BACKEND === 'qwen') {
    // Install NeMo toolkit for Canary-Qwen-2.5B
    console.log('📥 Installing NeMo toolkit (this may take several minutes)...');

    // Install PyTorch first
    console.log('📥 Installing PyTorch...');
    spawnSync(getVenvPython(), ['-m', 'pip', 'install', '--upgrade', 'torch', 'torchaudio'], {
      encoding: 'utf8',
      timeout: 600000,
    });

    // Install librosa for audio loading
    spawnSync(getVenvPython(), ['-m', 'pip', 'install', 'librosa'], {
      encoding: 'utf8',
      timeout: 120000,
    });

    // Install NeMo toolkit from GitHub
    console.log('📥 Installing NeMo toolkit from GitHub...');
    const installResult = spawnSync(
      getVenvPython(),
      [
        '-m',
        'pip',
        'install',
        '--upgrade',
        'nemo_toolkit[asr] @ git+https://github.com/NVIDIA/NeMo.git',
      ],
      {
        encoding: 'utf8',
        timeout: 900000, // 15 minutes for NeMo installation
      }
    );

    if (installResult.status !== 0) {
      throw new Error(`Failed to install NeMo toolkit: ${installResult.stderr}`);
    }

    // Verify installation
    const verifyResult = spawnSync(
      getVenvPython(),
      ['-c', 'from nemo.collections.speechlm2.models import SALM; print("ok")'],
      { encoding: 'utf8', timeout: 30000 }
    );

    if (verifyResult.status !== 0) {
      throw new Error(`Failed to verify NeMo installation: ${verifyResult.stderr}`);
    }

    console.log('✅ Canary-Qwen-2.5B Python environment ready');
  } else if (STT_BACKEND === 'moonshine') {
    // Install moonshine-onnx (5-15x faster than Whisper, lower memory)
    console.log('📥 Installing Moonshine ONNX (this may take a minute)...');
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
      throw new Error(`Failed to install moonshine-onnx: ${installResult.stderr}`);
    }

    // Verify installation
    const verifyResult = spawnSync(getVenvPython(), ['-c', 'import moonshine_onnx; print("ok")'], {
      encoding: 'utf8',
      timeout: 5000,
    });

    if (verifyResult.status !== 0) {
      throw new Error(`Failed to verify moonshine-onnx installation: ${verifyResult.stderr}`);
    }

    console.log('✅ Moonshine ONNX Python environment ready');
  } else {
    // Install faster-whisper (4-8x faster than openai-whisper)
    console.log('📥 Installing faster-whisper (this may take a few minutes)...');
    const installResult = spawnSync(
      getVenvPython(),
      ['-m', 'pip', 'install', '--quiet', 'faster-whisper'],
      {
        encoding: 'utf8',
        timeout: 300000, // 5 minutes for installation
      }
    );

    if (installResult.status !== 0) {
      throw new Error(`Failed to install faster-whisper: ${installResult.stderr}`);
    }

    // Verify installation
    const verifyResult = spawnSync(
      getVenvPython(),
      ['-c', 'from faster_whisper import WhisperModel; print("ok")'],
      {
        encoding: 'utf8',
        timeout: 5000,
      }
    );

    if (verifyResult.status !== 0) {
      throw new Error(`Failed to verify faster-whisper installation: ${verifyResult.stderr}`);
    }

    console.log('✅ Faster-Whisper Python environment ready');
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
    const timeoutMs = Number(process.env.AGLIT_WHISPER_TIMEOUT_MS) || 120000; // 2 minutes for first load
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
        console.log(`[STT:stderr] ${chunk.trim()}`);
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
    const pythonPath = getVenvPython();

    console.log(`🐍 [STTBridge] Running: ${pythonPath} ${scriptPath} ${options.args.join(' ')}`);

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

    const timeoutMs = Number(process.env.AGLIT_WHISPER_TIMEOUT_MS) || 120000; // 2 minutes for first load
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
      // Log Moonshine debug output in real-time
      if (chunk.includes('[Moonshine]')) {
        console.log(`[STT] ${chunk.trim()}`);
      }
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
        const message = stderr.trim() || `Python exited with code ${code}`;
        resolve({ error: message });
        return;
      }

      // Success case - log stderr for debugging (filter out progress bars)
      if (stderr.trim().length > 0) {
        const stderrLines = stderr
          .trim()
          .split('\n')
          .filter(
            line =>
              !line.includes('%|') && // Filter progress bars
              line.trim().length > 0
          );
        if (stderrLines.length > 0) {
          console.log('ℹ️ [STT] Python output:', stderrLines.join('\n'));
        }
      }

      const trimmed = stdout.trim();
      console.log(
        `🐍 [STTBridge] Raw stdout (${trimmed.length} chars): ${trimmed.substring(0, 500)}`
      );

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
  segments: WhisperTranscriptionSegment[];
}

export interface TranscribeOptions {
  /**
   * Model size to use for transcription.
   * - Qwen: N/A (uses nvidia/canary-qwen-2.5b, English only)
   * - Moonshine: 'tiny' (27M params) or 'base' (62M params)
   * - Whisper: 'tiny', 'base', 'small', 'medium', 'large', 'turbo'
   *
   * Note: Model parameter is ignored for Qwen backend.
   * If using Moonshine backend with a Whisper-only model (small/medium/large/turbo),
   * it will fall back to 'base'.
   */
  model?: 'tiny' | 'base' | 'small' | 'medium' | 'large' | 'turbo';
  language?: string;
  /** Enable speaker diarization (identifies different speakers) - Whisper only */
  diarize?: boolean;
  /** Number of speakers (if known) - helps clustering accuracy - Whisper only */
  numSpeakers?: number;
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
  diarization_backend?: string;
}

/**
 * Transcribe audio file to text using STT (Groq, Moonshine, or Whisper)
 *
 * @param audioPath - Path to audio file (supports mp3, wav, webm, flac, etc.)
 * @param options - Transcription options
 * @returns Transcription result with text, language, and segments
 */
export async function transcribeAudio(
  audioPath: string,
  options: TranscribeOptions = {}
): Promise<WhisperInvocationResult<WhisperTranscriptionResult>> {
  console.log(`🎤 [STTBridge] transcribeAudio (${STT_BACKEND}) path: ${audioPath}`);

  // Use Groq cloud API (free, fast, reliable)
  if (STT_BACKEND === 'groq') {
    const groqResult = await transcribeWithGroq(audioPath, { language: options.language });
    if (groqResult.error) {
      console.warn(`⚠️ [STTBridge] Groq error: ${groqResult.error}`);
      return { error: groqResult.error };
    }
    return {
      data: {
        text: groqResult.text,
        language: groqResult.language,
        segments: [],
      },
    };
  }

  // Use persistent server for faster transcription (Qwen or Moonshine)
  if (USE_PERSISTENT_SERVER) {
    try {
      if (STT_BACKEND === 'qwen') {
        // Use Qwen (NVIDIA Canary-Qwen-2.5B) persistent server
        const server = getQwenServer();
        const response = await server.transcribe(audioPath);

        if (response.error) {
          console.warn(`⚠️ [STTBridge] Qwen error: ${response.error}`);
          return { error: response.error };
        }

        const result: WhisperTranscriptionResult = {
          text: response.text || '',
          language: response.language || 'en', // Qwen is English-only
          segments: response.segments || [],
        };

        console.log(
          `🎤 [STTBridge] transcribeAudio result: "${result.text}" (${response.elapsed?.toFixed(2)}s)`
        );
        return { data: result };
      } else {
        // Use Moonshine persistent server
        const server = getMoonshineServer();
        const response = await server.transcribe(
          audioPath,
          options.model || 'base',
          options.language
        );

        if (response.error) {
          console.warn(`⚠️ [STTBridge] Moonshine error: ${response.error}`);
          return { error: response.error };
        }

        const result: WhisperTranscriptionResult = {
          text: response.text || '',
          language: response.language,
          segments: response.segments || [],
        };

        console.log(
          `🎤 [STTBridge] transcribeAudio result: "${result.text}" (${response.elapsed?.toFixed(2)}s)`
        );
        return { data: result };
      }
    } catch (error: any) {
      // Only log the error once to avoid spam
      if (!isServerStartupErrorLogged()) {
        setServerStartupErrorLogged();
        console.error(`❌ [STTBridge] Persistent server error: ${error.message}`);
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

  const result = await runPythonScript<WhisperTranscriptionResult>({ args });
  console.log(`🎤 [STTBridge] transcribeAudio result:`, JSON.stringify(result));
  return result;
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
  console.log(
    `🎤 [WhisperBridge] transcribeAudioStreaming called with path: ${audioPath}, options:`,
    options
  );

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
        console.error(`❌ [WhisperBridge] Error:`, payload.message);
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
 * - For Groq: just validates API key is set.
 * - For Qwen: starts the persistent Canary-Qwen-2.5B server (which preloads the model).
 * - For Moonshine: starts the persistent Moonshine server (which preloads the model).
 * - For Whisper: sets up the Python venv and installs the backend.
 *
 * Call this early in app startup (after the server is running) to avoid
 * blocking delays when the user first uses voice chat.
 */
export async function prewarmWhisper(): Promise<void> {
  if (STT_BACKEND === 'groq') {
    const hasKey = !!process.env.GROQ_API_KEY;
    console.log(
      `🎤 [STTBridge] Using Groq API (key ${hasKey ? 'set' : 'MISSING - get one at https://console.groq.com'})`
    );
    return;
  }

  const backendNames: Record<string, string> = {
    qwen: 'Canary-Qwen-2.5B',
    moonshine: 'Moonshine',
    whisper: 'Whisper',
  };
  const backendName = backendNames[STT_BACKEND] || 'Whisper';
  console.log(
    `🎤 [STTBridge] Prewarming ${backendName} environment (selected backend: ${STT_BACKEND})...`
  );

  try {
    if (USE_PERSISTENT_SERVER) {
      // Start the appropriate persistent server based on backend
      if (STT_BACKEND === 'qwen') {
        const server = getQwenServer();
        await server.start();
        console.log(`✅ [STTBridge] ${backendName} persistent server ready`);
      } else {
        // Moonshine persistent server
        const server = getMoonshineServer();
        await server.start();
        console.log(`✅ [STTBridge] ${backendName} persistent server ready`);
      }
    } else {
      // For Whisper, just ensure the environment is set up
      await ensurePythonEnvironment();
      console.log(`✅ [STTBridge] ${backendName} environment ready`);
    }
  } catch (error: any) {
    console.warn(`⚠️ [STTBridge] Failed to prewarm ${backendName}:`, error.message);
    // Don't throw - prewarming is best-effort
  }
}

/**
 * Get the current STT backend being used.
 */
export function getSTTBackend(): 'qwen' | 'groq' | 'moonshine' | 'whisper' {
  return STT_BACKEND;
}
