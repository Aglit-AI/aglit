/**
 * Streaming STT Bridge
 *
 * Manages a persistent Moonshine worker process for real-time
 * speech-to-text with partial transcriptions.
 */

import { spawn, ChildProcess } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { EventEmitter } from 'events';
import { PathManager } from '../utils/path-manager';

// Types
export interface STTStreamEvent {
  type:
    | 'partial'
    | 'final'
    | 'error'
    | 'session_started'
    | 'ready'
    | 'loading'
    | 'pong'
    | 'shutdown_ack';
  id?: string;
  text?: string;
  confidence?: number;
  chunks?: number;
  duration_ms?: number;
  error?: string;
  model?: string;
  timestamp?: number;
}

export interface StreamingSession extends EventEmitter {
  send(audioChunk: Buffer): void;
  end(): void;
  destroy(): void;
}

type WorkerState = 'starting' | 'ready' | 'error' | 'stopped';

// Worker management
let worker: ChildProcess | null = null;
let workerState: WorkerState = 'stopped';
let workerReadyPromise: Promise<void> | null = null;
const sessionCallbacks = new Map<string, (event: STTStreamEvent) => void>();
let pendingLines = '';

function getVenvDir(): string {
  return path.join(PathManager.getAppInstallationPath(), 'python-venvs', 'moonshine');
}

function getVenvPython(): string {
  return path.join(getVenvDir(), 'bin', 'python3');
}

function resolveWorkerScript(): string {
  const dir = __dirname;
  const cwd = process.cwd();
  const candidates: string[] = [];

  // Try PathManager.getAppInstallationPath() first (works for packaged app)
  try {
    const appPath = PathManager.getAppInstallationPath();
    candidates.push(path.join(appPath, 'api/scripts/moonshine_streaming_worker.py'));
    candidates.push(path.join(appPath, 'scripts/moonshine_streaming_worker.py'));
  } catch {
    // PathManager may not be available yet
  }

  // Development paths - check if cwd is workspace root or package root
  if (cwd.endsWith('packages/desktop-app')) {
    // Running from packages/desktop-app (electron dev mode)
    candidates.push(path.resolve(cwd, 'api/scripts/moonshine_streaming_worker.py'));
  } else {
    // Running from workspace root
    candidates.push(
      path.resolve(cwd, 'packages/desktop-app/api/scripts/moonshine_streaming_worker.py')
    );
  }

  // Relative paths from __dirname
  candidates.push(
    path.resolve(dir, '../../scripts/moonshine_streaming_worker.py'),
    path.resolve(dir, '../../../scripts/moonshine_streaming_worker.py'),
    path.resolve(dir, '../../../../scripts/moonshine_streaming_worker.py'),
    path.resolve(dir, '../scripts/moonshine_streaming_worker.py'),
    path.resolve(cwd, 'scripts/moonshine_streaming_worker.py')
  );

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      console.log(`[StreamingSTT] Resolved worker script: ${candidate}`);
      return candidate;
    }
  }

  console.warn(`[StreamingSTT] No worker script found, tried: ${candidates[0]}`);
  return candidates[0];
}

function sendToWorker(cmd: Record<string, unknown>): void {
  if (worker && worker.stdin && !worker.stdin.destroyed) {
    worker.stdin.write(JSON.stringify(cmd) + '\n');
  }
}

function handleWorkerOutput(line: string): void {
  if (!line.trim()) return;

  try {
    const event = JSON.parse(line) as STTStreamEvent;

    // Handle worker-level events
    if (event.type === 'ready') {
      console.log(`✅ [StreamingSTT] Worker ready with model: ${event.model}`);
      workerState = 'ready';
      return;
    }

    if (event.type === 'loading') {
      console.log(`🔄 [StreamingSTT] Loading model: ${event.model}`);
      return;
    }

    if (event.type === 'pong') {
      return;
    }

    if (event.type === 'error' && !event.id) {
      console.error(`❌ [StreamingSTT] Worker error: ${event.error}`);
      return;
    }

    // Route session events to callbacks
    if (event.id) {
      const callback = sessionCallbacks.get(event.id);
      if (callback) {
        callback(event);
      }
    }
  } catch (e) {
    console.warn('⚠️ [StreamingSTT] Failed to parse worker output:', line);
  }
}

/**
 * Ensure the streaming worker is running
 */
export async function ensureWorkerRunning(): Promise<void> {
  if (workerState === 'ready' && worker && !worker.killed) {
    return;
  }

  if (workerReadyPromise) {
    return workerReadyPromise;
  }

  workerReadyPromise = new Promise((resolve, reject) => {
    const scriptPath = resolveWorkerScript();
    const pythonPath = getVenvPython();

    if (!fs.existsSync(pythonPath)) {
      reject(new Error('Moonshine Python environment not set up. Run prewarmWhisper() first.'));
      workerReadyPromise = null;
      return;
    }

    if (!fs.existsSync(scriptPath)) {
      reject(new Error(`Streaming worker script not found: ${scriptPath}`));
      workerReadyPromise = null;
      return;
    }

    console.log('🚀 [StreamingSTT] Starting persistent worker...');
    workerState = 'starting';

    const model = process.env.AGLIT_VOICE_WHISPER_MODEL || 'base';
    console.log(`🚀 [StreamingSTT] Spawning worker: ${pythonPath} ${scriptPath} --model ${model}`);
    worker = spawn(pythonPath, [scriptPath, '--model', model], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, PYTHONUNBUFFERED: '1' },
    });

    let resolved = false;
    const timeout = setTimeout(() => {
      if (!resolved) {
        resolved = true;
        workerState = 'error';
        workerReadyPromise = null;
        reject(new Error('Worker startup timeout'));
        worker?.kill();
      }
    }, 30000);

    worker.stdout?.setEncoding('utf8');
    worker.stdout?.on('data', (chunk: string) => {
      console.log(`[StreamingSTT:stdout] ${chunk.slice(0, 200)}`);
      pendingLines += chunk;

      // Prevent unbounded memory growth (max 1MB)
      const MAX_PENDING_LINES_SIZE = 1024 * 1024;
      if (pendingLines.length > MAX_PENDING_LINES_SIZE) {
        console.warn('[StreamingSTT] pendingLines exceeded limit, truncating');
        pendingLines = pendingLines.slice(-MAX_PENDING_LINES_SIZE / 2);
      }

      const lines = pendingLines.split('\n');
      pendingLines = lines.pop() ?? '';

      for (const line of lines) {
        if (line.includes('"type":"ready"') && !resolved) {
          console.log('[StreamingSTT] Got ready signal!');
          resolved = true;
          clearTimeout(timeout);
          workerState = 'ready';
          resolve();
        }
        handleWorkerOutput(line);
      }
    });

    worker.stderr?.setEncoding('utf8');
    worker.stderr?.on('data', (chunk: string) => {
      // Log but don't treat as fatal (Python writes to stderr for warnings)
      console.log(`[StreamingSTT:stderr] ${chunk.trim()}`);
    });

    worker.on('error', err => {
      console.error('❌ [StreamingSTT] Worker process error:', err);
      workerState = 'error';
      if (!resolved) {
        resolved = true;
        clearTimeout(timeout);
        workerReadyPromise = null;
        reject(err);
      }
    });

    worker.on('exit', (code, signal) => {
      console.log(`🛑 [StreamingSTT] Worker exited (code=${code}, signal=${signal})`);
      workerState = 'stopped';
      worker = null;
      workerReadyPromise = null;

      // Notify all active sessions
      for (const [id, callback] of sessionCallbacks) {
        callback({ type: 'error', id, error: 'Worker process exited' });
      }
      sessionCallbacks.clear();
    });
  });

  return workerReadyPromise;
}

/**
 * Create a streaming STT session
 */
export function createStreamingSession(
  sessionId: string,
  options: { language?: string } = {}
): StreamingSession {
  const emitter = new EventEmitter() as StreamingSession;

  // Register callback for this session
  sessionCallbacks.set(sessionId, event => {
    emitter.emit(event.type, event);
  });

  // Start session in worker
  ensureWorkerRunning()
    .then(() => {
      sendToWorker({
        cmd: 'start',
        id: sessionId,
        language: options.language, // Allow auto-detection if not specified
      });
    })
    .catch(err => {
      emitter.emit('error', { type: 'error', id: sessionId, error: err.message });
    });

  // Methods
  emitter.send = (audioChunk: Buffer) => {
    if (workerState !== 'ready') {
      console.warn('⚠️ [StreamingSTT] Worker not ready, dropping audio chunk');
      return;
    }
    sendToWorker({
      cmd: 'audio',
      id: sessionId,
      data: audioChunk.toString('base64'),
    });
  };

  emitter.end = () => {
    if (workerState === 'ready') {
      sendToWorker({ cmd: 'end', id: sessionId });
    }
  };

  emitter.destroy = () => {
    sessionCallbacks.delete(sessionId);
    if (workerState === 'ready') {
      sendToWorker({ cmd: 'end', id: sessionId });
    }
  };

  return emitter;
}

/**
 * Shutdown the streaming worker
 */
export function shutdownWorker(): void {
  if (worker && !worker.killed) {
    console.log('🛑 [StreamingSTT] Shutting down worker...');
    sendToWorker({ cmd: 'shutdown' });
    setTimeout(() => {
      if (worker && !worker.killed) {
        worker.kill('SIGTERM');
      }
    }, 1000);
  }
  workerState = 'stopped';
  workerReadyPromise = null;
  sessionCallbacks.clear();
}

/**
 * Check if streaming STT is available
 */
export function isStreamingAvailable(): boolean {
  return workerState === 'ready';
}

/**
 * Prewarm the streaming worker (call at app startup)
 */
export async function prewarmStreamingSTT(): Promise<void> {
  console.log('🎤 [StreamingSTT] Prewarming streaming worker...');
  try {
    await ensureWorkerRunning();
    console.log('✅ [StreamingSTT] Streaming worker ready');
  } catch (err: any) {
    console.warn('⚠️ [StreamingSTT] Failed to prewarm:', err.message);
  }
}
