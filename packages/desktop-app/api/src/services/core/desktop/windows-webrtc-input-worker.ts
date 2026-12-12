import { spawn, type ChildProcessWithoutNullStreams } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as readline from 'readline';

import { PathManager } from '../../../utils/path-manager';
import { withWindowsHideSpawn } from '../../../utils/subprocess';

export type WinWebRtcInputCommand = {
  type:
    | 'move'
    | 'mouseDown'
    | 'mouseDrag'
    | 'mouseUp'
    | 'click'
    | 'drag'
    | 'scroll'
    | 'type'
    | 'key';
  x?: number;
  y?: number;
  fromX?: number;
  fromY?: number;
  toX?: number;
  toY?: number;
  deltaX?: number;
  deltaY?: number;
  clickType?: 'left' | 'right' | 'double';
  holdMs?: number;
  text?: string;
  key?: string;
  keyEvent?: 'press' | 'down' | 'up';
  modifiers?: {
    shift?: boolean;
    control?: boolean;
    option?: boolean;
    command?: boolean;
  };
};

const cursorShapes = [
  'default', 'pointer', 'text', 'crosshair', 'grab', 'grabbing', 'move', 'not-allowed',
  'ew-resize', 'ns-resize', 'nesw-resize', 'nwse-resize',
] as const;
export type WindowsCursorShape = (typeof cursorShapes)[number];

type HelperResponse =
  | { type: 'ready' }
  | { type: 'ack'; requestId: string }
  | {
      type: 'cursor';
      requestId: string;
      x: number;
      y: number;
      cursorShape?: string;
    }
  | { type: 'error'; requestId?: string; error?: { message?: string } };

type PendingRequest = {
  resolve: (response: HelperResponse) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
};

const WIN_INPUT_WORKER_START_TIMEOUT_MS = 30_000;
const WIN_INPUT_WORKER_REQUEST_TIMEOUT_MS = 5_000;
const WIN_INPUT_WORKER_TYPE_TIMEOUT_MS = 30_000;
const READY_ID = '__ready__';

let worker: ChildProcessWithoutNullStreams | null = null;
let workerPath: string | null = null;
let workerStartPromise: Promise<void> | null = null;
let nextRequestId = 0;
const pendingRequests = new Map<string, PendingRequest>();

const resolveWorkerPath = (): string => {
  if (workerPath && fs.existsSync(workerPath)) {
    return workerPath;
  }

  const candidates = PathManager.getWindowsInputHelperCandidates();
  const resolved = candidates.find(candidate => fs.existsSync(candidate));
  if (!resolved) {
    throw new Error(
      [
        'Windows WebRTC input helper not found.',
        ...candidates.map(candidate => `- ${candidate}`),
        'Build the helper via `pnpm --filter @aglit-ai/desktop-app run build:windows-input-helper`.',
      ].join('\n')
    );
  }

  workerPath = resolved;
  return resolved;
};

const resetWorker = (error?: Error): void => {
  for (const pending of pendingRequests.values()) {
    clearTimeout(pending.timer);
    if (error) {
      pending.reject(error);
    }
  }
  pendingRequests.clear();
  worker = null;
  workerPath = null;
  workerStartPromise = null;
};

const handleWorkerLine = (line: string): void => {
  if (!line.trim()) {
    return;
  }

  let response: HelperResponse;
  try {
    response = JSON.parse(line) as HelperResponse;
  } catch {
    console.warn('[windows-webrtc-input-worker] Ignoring non-JSON helper output', { line });
    return;
  }

  if (response.type === 'ready') {
    const ready = pendingRequests.get(READY_ID);
    if (!ready) {
      return;
    }
    pendingRequests.delete(READY_ID);
    clearTimeout(ready.timer);
    ready.resolve(response);
    return;
  }

  const pending = pendingRequests.get(response.requestId ?? '');
  if (!pending) {
    return;
  }
  pendingRequests.delete(response.requestId ?? '');
  clearTimeout(pending.timer);

  if (response.type === 'ack' || response.type === 'cursor') {
    pending.resolve(response);
    return;
  }

  pending.reject(new Error(response.error?.message || 'Windows input helper command failed'));
};

const startWorker = (): Promise<void> => {
  if (process.platform !== 'win32') {
    return Promise.resolve();
  }
  if (worker && !worker.killed) {
    return workerStartPromise ?? Promise.resolve();
  }
  if (workerStartPromise) {
    return workerStartPromise;
  }

  const helperPath = resolveWorkerPath();
  const logDir = PathManager.getHelperLogDirectory();
  try {
    fs.mkdirSync(logDir, { recursive: true });
  } catch {
    // Stderr still flows to node if the helper log directory is unavailable.
  }

  console.log('[windows-webrtc-input-worker] starting packaged helper', {
    pid: process.pid,
    helperPath,
  });
  const startedWorker = spawn(helperPath, [], {
    ...withWindowsHideSpawn(),
    stdio: ['pipe', 'pipe', 'pipe'],
    env: {
      ...process.env,
      AGLIT_SUPPRESS_STDIO_LOGS: '1',
      AGLIT_WINDOWS_INPUT_LOG_PATH: path.join(logDir, 'windows-input-helper.log'),
    },
  });
  worker = startedWorker;
  if (startedWorker.stdin.setDefaultEncoding) {
    startedWorker.stdin.setDefaultEncoding('utf8');
  }

  workerStartPromise = new Promise<void>((resolve, reject) => {
    const startupTimer = setTimeout(() => {
      const error = new Error(
        `Windows input helper did not start within ${WIN_INPUT_WORKER_START_TIMEOUT_MS}ms`
      );
      reject(error);
      try {
        worker?.kill();
      } catch {
        // Ignore cleanup races.
      }
      resetWorker(error);
    }, WIN_INPUT_WORKER_START_TIMEOUT_MS);
    startupTimer.unref?.();

    pendingRequests.set(READY_ID, {
      resolve: () => {
        clearTimeout(startupTimer);
        resolve();
      },
      reject: error => {
        clearTimeout(startupTimer);
        reject(error);
      },
      timer: startupTimer,
    });
  });

  const stdout = readline.createInterface({ input: startedWorker.stdout });
  stdout.on('line', handleWorkerLine);

  const stderr = readline.createInterface({ input: startedWorker.stderr });
  stderr.on('line', line => {
    const text = line.trim();
    if (text) {
      console.warn('[windows-webrtc-input-worker] helper stderr', text.slice(0, 1000));
    }
  });

  startedWorker.on('error', error => {
    if (worker === startedWorker) {
      resetWorker(error);
    }
  });
  startedWorker.on('exit', (code, signal) => {
    if (worker === startedWorker) {
      resetWorker(new Error(`Windows input helper exited (code=${code}, signal=${signal})`));
    }
  });

  return workerStartPromise;
};

export const prewarmWinWebRtcInputWorker = (): void => {
  if (process.platform !== 'win32') {
    return;
  }
  void startWorker().catch(error => {
    console.warn('[windows-webrtc-input-worker] Failed to prewarm helper', error);
  });
};

export const shutdownWinWebRtcInputWorker = async (): Promise<void> => {
  if (process.platform !== 'win32') {
    return;
  }

  const activeWorker = worker;
  if (activeWorker && !activeWorker.killed) {
    await new Promise<void>(resolve => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        resolve();
      };
      const forceTimer = setTimeout(() => {
        try {
          activeWorker.kill();
        } catch {
          // The helper may already have exited.
        }
        finish();
      }, 1_000);
      forceTimer.unref?.();
      activeWorker.once('exit', () => {
        clearTimeout(forceTimer);
        finish();
      });
      try {
        activeWorker.kill();
      } catch {
        clearTimeout(forceTimer);
        finish();
      }
    });
  }

  if (worker === activeWorker) {
    resetWorker(new Error('Windows input helper stopped'));
  }
};

export const resetWinWebRtcInputWorkerForTests = (): void => {
  resetWorker();
};

export const dispatchWinWebRtcInput = async (
  command: WinWebRtcInputCommand,
  timeoutMs: number = command.type === 'type'
    ? WIN_INPUT_WORKER_TYPE_TIMEOUT_MS
    : WIN_INPUT_WORKER_REQUEST_TIMEOUT_MS,
  options: { waitForResponse?: boolean } = {}
): Promise<void> => {
  if (process.env.AGLIT_WINDOWS_INPUT_DEBUG === '1') {
    console.log('[windows-webrtc-input-worker] dispatch', {
      pid: process.pid,
      command,
      waitForResponse: options.waitForResponse !== false,
    });
  }
  await startWorker();
  if (!worker || worker.killed || !worker.stdin.writable) {
    throw new Error('Windows input helper is not writable');
  }

  const requestId = `input-${Date.now()}-${++nextRequestId}`;
  const payload = JSON.stringify({
    ...command,
    type: 'input',
    action: command.type,
    requestId,
  });

  if (options.waitForResponse === false) {
    await new Promise<void>((resolve, reject) => {
      worker!.stdin.write(`${payload}\n`, error => {
        if (error) {
          reject(error);
          return;
        }
        resolve();
      });
    });
    return;
  }

  await requestHelperResponse(worker, requestId, payload, timeoutMs);
};

function requestHelperResponse(
  child: ChildProcessWithoutNullStreams, requestId: string, payload: string, timeoutMs: number
): Promise<HelperResponse> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pendingRequests.delete(requestId);
      reject(new Error(`Windows input helper command timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    timer.unref?.();
    pendingRequests.set(requestId, { resolve, reject, timer });
    child.stdin.write(`${payload}\n`, error => {
      if (!error) return;
      pendingRequests.delete(requestId);
      clearTimeout(timer);
      reject(error);
    });
  });
}

// The helper's read-only cursor request is separate from its input actions.
// A late reply is discarded without interrupting any in-flight user input.
export async function readWinWebRtcCursorShape(): Promise<WindowsCursorShape> {
  await startWorker();
  if (!worker || worker.killed || !worker.stdin.writable) throw new Error('Windows cursor helper unavailable');
  const requestId = `cursor-${++nextRequestId}`;
  const response = await requestHelperResponse(worker, requestId, JSON.stringify({ type: 'cursor', requestId }), 1000);
  if (response.type !== 'cursor') throw new Error('Expected Windows cursor snapshot');
  return cursorShapes.find(shape => shape === response.cursorShape) ?? 'default';
}
