import { spawn, type ChildProcessWithoutNullStreams } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as readline from 'readline';

import { PathManager } from '../../../utils/path-manager';

type MacWebRtcInputCommand = {
  type:
    | 'move'
    | 'mouseDown'
    | 'mouseDrag'
    | 'mouseUp'
    | 'click'
    | 'drag'
    | 'scroll'
    | 'gesture'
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
  gestureType?: 'touchpad_expand' | 'show_desktop';
  clickType?: 'left' | 'right' | 'double';
  forceHid?: boolean;
  pid?: number;
  text?: string;
  key?: string;
  keyEvent?: 'press' | 'down' | 'up';
  holdMs?: number;
  modifiers?: {
    shift?: boolean;
    control?: boolean;
    option?: boolean;
    command?: boolean;
  };
};

type HelperResponse =
  | { type: 'ready' }
  | { type: 'ack'; requestId: string }
  | { type: 'error'; requestId: string; error?: { message?: string } };

type PendingRequest = {
  resolve: () => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
};

const MAC_INPUT_WORKER_START_TIMEOUT_MS = 30_000;
const MAC_INPUT_WORKER_REQUEST_TIMEOUT_MS = 5_000;
const MAC_INPUT_WORKER_TYPE_TIMEOUT_MS = 30_000;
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

  const candidates = PathManager.getMacosInputHelperCandidates();
  const resolved = candidates.find(candidate => fs.existsSync(candidate));
  if (!resolved) {
    throw new Error(
      [
        'macOS WebRTC input helper not found.',
        ...candidates.map(candidate => `- ${candidate}`),
        'Build the helper via `pnpm --filter @aglit-ai/desktop-app run build:macos-input-helper`.',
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
    console.warn('[macos-webrtc-input-worker] Ignoring non-JSON helper output', { line });
    return;
  }

  if (response.type === 'ready') {
    const ready = pendingRequests.get(READY_ID);
    if (!ready) {
      return;
    }
    pendingRequests.delete(READY_ID);
    clearTimeout(ready.timer);
    ready.resolve();
    return;
  }

  const pending = pendingRequests.get(response.requestId);
  if (!pending) {
    return;
  }
  pendingRequests.delete(response.requestId);
  clearTimeout(pending.timer);

  if (response.type === 'ack') {
    pending.resolve();
    return;
  }

  pending.reject(new Error(response.error?.message || 'macOS input helper command failed'));
};

const startWorker = (): Promise<void> => {
  if (process.platform !== 'darwin') {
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

  console.log('[macos-webrtc-input-worker] starting packaged helper', {
    pid: process.pid,
    helperPath,
  });
  worker = spawn(helperPath, [], {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: {
      ...process.env,
      AGLIT_SUPPRESS_STDIO_LOGS: '1',
      AGLIT_MAC_INPUT_HELPER_LOG_PATH: path.join(logDir, 'macos-input-helper.log'),
      AGLIT_MAC_INPUT_HELPER_VERBOSE: process.env.AGLIT_MAC_INPUT_HELPER_VERBOSE ?? '',
    },
  });
  if (worker.stdin?.setDefaultEncoding) {
    worker.stdin.setDefaultEncoding('utf8');
  }

  workerStartPromise = new Promise<void>((resolve, reject) => {
    const startupTimer = setTimeout(() => {
      const error = new Error(
        `macOS input helper did not start within ${MAC_INPUT_WORKER_START_TIMEOUT_MS}ms`
      );
      reject(error);
      try {
        worker?.kill('SIGKILL');
      } catch {
        // Ignore cleanup races.
      }
      resetWorker(error);
    }, MAC_INPUT_WORKER_START_TIMEOUT_MS);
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

  const stdout = readline.createInterface({ input: worker.stdout });
  stdout.on('line', handleWorkerLine);

  const stderr = readline.createInterface({ input: worker.stderr });
  stderr.on('line', line => {
    const text = line.trim();
    if (text) {
      console.warn('[macos-webrtc-input-worker] helper stderr', text.slice(0, 1000));
    }
  });

  worker.on('error', error => {
    resetWorker(error);
  });
  worker.on('exit', (code, signal) => {
    resetWorker(new Error(`macOS input helper exited (code=${code}, signal=${signal})`));
  });

  return workerStartPromise;
};

export const prewarmMacWebRtcInputWorker = (): void => {
  if (process.platform !== 'darwin') {
    return;
  }
  void startWorker().catch(error => {
    console.warn('[macos-webrtc-input-worker] Failed to prewarm helper', error);
  });
};

export const dispatchMacWebRtcInput = async (
  command: MacWebRtcInputCommand,
  timeoutMs: number = command.type === 'type'
    ? MAC_INPUT_WORKER_TYPE_TIMEOUT_MS
    : MAC_INPUT_WORKER_REQUEST_TIMEOUT_MS,
  options: { waitForResponse?: boolean } = {}
): Promise<void> => {
  if (process.env.AGLIT_MAC_INPUT_DEBUG === '1') {
    console.log('[macos-webrtc-input-worker] dispatch', {
      pid: process.pid,
      command,
      waitForResponse: options.waitForResponse !== false,
    });
  }
  await startWorker();
  if (!worker || worker.killed || !worker.stdin.writable) {
    throw new Error('macOS input helper is not writable');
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

  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      pendingRequests.delete(requestId);
      reject(new Error(`macOS input helper command timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    timer.unref?.();
    pendingRequests.set(requestId, { resolve, reject, timer });
    worker!.stdin.write(`${payload}\n`, error => {
      if (!error) {
        return;
      }
      pendingRequests.delete(requestId);
      clearTimeout(timer);
      reject(error);
    });
  });
};
