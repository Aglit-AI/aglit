import { spawn, type ChildProcessWithoutNullStreams } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as readline from 'readline';
import { AsyncLocalStorage } from 'node:async_hooks';

import { PathManager } from '../../../utils/path-manager';
import { verifyScreenControlExecutable } from '../screen-control-native';
import { validateProtectedPromptTarget, validateProtectedPromptResponse, type ProtectedPromptTarget } from './macos-protected-prompt-protocol';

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
    | 'focusWindow'
    | 'type'
    | 'systemPromptPassword'
    | 'replaceText'
    | 'replaceBrowserAddress'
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
  credentialInput?: boolean;
  clickAuthorized?: boolean;
  globalSeatAuthorized?: boolean;
  pressEnter?: boolean;
  pid?: number;
  appId?: string;
  windowNumber?: number;
  text?: string;
  key?: string;
  keyCode?: number;
  keyEvent?: 'press' | 'down' | 'up';
  keyHoldId?: string;
  keyHoldRenew?: true;
  keyHoldDeadlineEpochMs?: number;
  heldAppKeyOwner?: string;
  holdMs?: number;
  modifiers?: {
    shift?: boolean;
    control?: boolean;
    option?: boolean;
    command?: boolean;
  };
};

type HelperResponse =
  | { type: 'ready'; heldAppKeysVersion?: number; credentialInputVersion?: number; protectedPromptObservationVersion?: number }
  | { type: 'system_prompt'; requestId: string; [key: string]: unknown }
  | { type: 'ack'; requestId: string }
  | {
      type: 'cursor';
      requestId: string;
      x: number;
      y: number;
      cursorShape: MacWebRtcCursorShape;
    }
  | { type: 'error'; requestId: string; error?: { message?: string } };

export type MacWebRtcCursorShape =
  | 'default'
  | 'pointer'
  | 'text'
  | 'crosshair'
  | 'grab'
  | 'grabbing'
  | 'not-allowed'
  | 'ew-resize'
  | 'ns-resize'
  | 'nesw-resize'
  | 'nwse-resize';

export type MacWebRtcCursorSnapshot = {
  x: number;
  y: number;
  cursorShape: MacWebRtcCursorShape;
};

type PendingRequest = {
  resolve: (response: HelperResponse) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
};

const MAC_INPUT_WORKER_START_TIMEOUT_MS = 30_000;
const MAC_INPUT_WORKER_REQUEST_TIMEOUT_MS = 5_000;
const MAC_INPUT_WORKER_TYPE_TIMEOUT_MS = 30_000;
const READY_ID = '__ready__';
const CURSOR_SNAPSHOT_CACHE_TTL_MS = 250;

let worker: ChildProcessWithoutNullStreams | null = null;
let workerPath: string | null = null;
let workerStartPromise: Promise<void> | null = null;
let heldAppKeysVersion = 0;
let credentialInputVersion = 0;
let protectedPromptObservationVersion = 0;
const appInputOwner = new AsyncLocalStorage<{ owner: string; windowNumber: number }>();
export const withMacWebRtcAppInputOwner = <T>(owner: string, windowNumber: number, operation: () => Promise<T>): Promise<T> =>
  appInputOwner.run({ owner, windowNumber }, operation);

export const getMacWebRtcAppInputCapabilities = async () => {
  if (process.platform !== 'darwin') return undefined;
  await startWorker();
  return heldAppKeysVersion === 1 ? {
    heldKeys: { version: 1 as const, leaseTimeoutMs: 2000 as const, renewIntervalMs: 250 as const, exclusiveViewer: true as const },
  } : undefined;
};
let nextRequestId = 0;
const pendingRequests = new Map<string, PendingRequest>();
let cursorSnapshotCache: { capturedAt: number; snapshot: MacWebRtcCursorSnapshot } | null = null;
let cursorSnapshotPromise: Promise<MacWebRtcCursorSnapshot> | null = null;

const resolveWorkerPath = (): string => {
  if (workerPath && fs.existsSync(workerPath)) {
    return workerPath;
  }

  const candidates = PathManager.getScreenCaptureHelperCandidates();
  const resolved = candidates.find(candidate => fs.existsSync(candidate));
  if (!resolved) {
    throw new Error(
      [
        'macOS WebRTC input helper not found.',
        ...candidates.map(candidate => `- ${candidate}`),
        'Build the helper via `pnpm --filter @aglit-ai/desktop-app run build:screen-capture-helper`.',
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
  heldAppKeysVersion = 0;
  credentialInputVersion = 0;
  protectedPromptObservationVersion = 0;
  cursorSnapshotCache = null;
  cursorSnapshotPromise = null;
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
    heldAppKeysVersion = response.heldAppKeysVersion === 1 ? 1 : 0;
    credentialInputVersion = response.credentialInputVersion === 1 ? 1 : 0;
    protectedPromptObservationVersion = response.protectedPromptObservationVersion === 1 ? 1 : 0;
    const ready = pendingRequests.get(READY_ID);
    if (!ready) {
      return;
    }
    pendingRequests.delete(READY_ID);
    clearTimeout(ready.timer);
    ready.resolve(response);
    return;
  }

  const pending = pendingRequests.get(response.requestId);
  if (!pending) {
    return;
  }
  pendingRequests.delete(response.requestId);
  clearTimeout(pending.timer);

  if (response.type === 'ack') {
    pending.resolve(response);
    return;
  }

  if (response.type === 'cursor' || response.type === 'system_prompt') {
    pending.resolve(response);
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

  const start: Promise<void> = verifyScreenControlExecutable(resolveWorkerPath())
    .then(helperPath => {
      if (workerStartPromise !== start) throw new Error('Input helper start cancelled');
      return spawnInputWorker(helperPath);
    })
    .catch(error => {
      if (workerStartPromise === start) workerStartPromise = null;
      throw error;
    });
  workerStartPromise = start;
  return start;
};

const spawnInputWorker = (helperPath: string): Promise<void> => {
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
  const helperArgs = ['--capture-connect', 'input'];
  worker = spawn(helperPath, helperArgs, {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: {
      ...process.env,
      AGLIT_SUPPRESS_STDIO_LOGS: '1',
      AGLIT_SCK_LOG_PATH: path.join(logDir, 'screen-capture-helper.log'),
      AGLIT_SCK_HELPER_VERBOSE: process.env.AGLIT_SCK_HELPER_VERBOSE ?? '',
    },
  });
  const startedWorker = worker;
  if (worker.stdin?.setDefaultEncoding) {
    worker.stdin.setDefaultEncoding('utf8');
  }

  const ready = new Promise<void>((resolve, reject) => {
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
  stdout.on('line', line => {
    if (worker === startedWorker) handleWorkerLine(line);
  });

  const stderr = readline.createInterface({ input: worker.stderr });
  stderr.on('line', line => {
    const text = line.trim();
    if (text) {
      console.warn('[macos-webrtc-input-worker] helper stderr', text.slice(0, 1000));
    }
  });

  startedWorker.on('error', error => {
    if (worker === startedWorker) {
      resetWorker(error);
    }
  });
  startedWorker.on('exit', (code, signal) => {
    if (worker === startedWorker) {
      resetWorker(new Error(`macOS input helper exited (code=${code}, signal=${signal})`));
    }
  });

  return ready;
};

export const prewarmMacWebRtcInputWorker = (): void => {
  if (process.platform !== 'darwin') {
    return;
  }
  void startWorker().catch(error => {
    console.warn('[macos-webrtc-input-worker] Failed to prewarm helper', error);
  });
};

export const shutdownMacWebRtcInputWorker = async (): Promise<void> => {
  if (process.platform !== 'darwin') {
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
          activeWorker.kill('SIGKILL');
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
        activeWorker.kill('SIGTERM');
      } catch {
        clearTimeout(forceTimer);
        finish();
      }
    });
  }

  if (worker === activeWorker) {
    resetWorker(new Error('macOS input helper stopped'));
  }
};

export const restartMacWebRtcInputWorker = async (): Promise<void> => {
  if (process.platform !== 'darwin') {
    return;
  }

  await shutdownMacWebRtcInputWorker();
  await startWorker();
};

export const getMacWebRtcCursorSnapshot = async (): Promise<MacWebRtcCursorSnapshot> => {
  if (process.platform !== 'darwin') {
    return { x: 0, y: 0, cursorShape: 'default' };
  }
  const now = Date.now();
  if (cursorSnapshotCache && now - cursorSnapshotCache.capturedAt < CURSOR_SNAPSHOT_CACHE_TTL_MS) {
    return cursorSnapshotCache.snapshot;
  }
  if (cursorSnapshotPromise) {
    return cursorSnapshotPromise;
  }

  cursorSnapshotPromise = (async () => {
    await startWorker();
    if (!worker || worker.killed || !worker.stdin.writable) {
      throw new Error('macOS input helper is not writable');
    }
    const requestId = `cursor-${Date.now()}-${++nextRequestId}`;
    const response = await new Promise<HelperResponse>((resolve, reject) => {
      const timer = setTimeout(() => {
        pendingRequests.delete(requestId);
        reject(new Error('macOS cursor snapshot timed out'));
      }, MAC_INPUT_WORKER_REQUEST_TIMEOUT_MS);
      timer.unref?.();
      pendingRequests.set(requestId, {
        resolve: response => resolve(response),
        reject,
        timer,
      });
      worker!.stdin.write(`${JSON.stringify({ type: 'cursor', requestId })}\n`, error => {
        if (!error) return;
        clearTimeout(timer);
        pendingRequests.delete(requestId);
        reject(error);
      });
    });
    if (response.type !== 'cursor') {
      throw new Error(`Unexpected macOS cursor helper response: ${response.type}`);
    }
    const snapshot: MacWebRtcCursorSnapshot = {
      x: response.x,
      y: response.y,
      cursorShape: response.cursorShape,
    };
    cursorSnapshotCache = { capturedAt: Date.now(), snapshot };
    return snapshot;
  })().finally(() => {
    cursorSnapshotPromise = null;
  });
  return cursorSnapshotPromise;
};

/** Fixed native protocol; no scripts, credentials or model-supplied operations cross this boundary. */
export const inspectMacProtectedSystemPrompt = async (target: ProtectedPromptTarget, action: 'observe'|'focus' = 'observe') => {
  validateProtectedPromptTarget(target);
  if (!['observe','focus'].includes(action)) throw Error('Invalid protected prompt action');
  await startWorker();
  if (protectedPromptObservationVersion !== 1 || !worker || worker.killed || !worker.stdin.writable)
    throw Error('Same-owner protected prompt observation is unavailable; update Screen Control');
  const active = worker;
  const requestId = `system-prompt-${Date.now()}-${++nextRequestId}`;
  const response = await new Promise<HelperResponse>((resolve,reject) => {
    const timer = setTimeout(() => {
      pendingRequests.delete(requestId);
      reject(Error('Protected prompt observation timed out'));
    }, MAC_INPUT_WORKER_REQUEST_TIMEOUT_MS);
    timer.unref?.();
    pendingRequests.set(requestId,{resolve,reject,timer});
    active.stdin.write(JSON.stringify({type:'system_prompt',requestId,action,...target})+'\n', error => {
      if (!error) return;
      clearTimeout(timer); pendingRequests.delete(requestId); reject(error);
    });
  });
  return validateProtectedPromptResponse(response,target,requestId);
};

export const ensureMacGuardedSystemPromptInput = async (): Promise<void> => {
  await startWorker();
  if (credentialInputVersion !== 1) throw new Error('Guarded native credential input is unavailable');
};

export const dispatchMacWebRtcInput = async (
  command: MacWebRtcInputCommand,
  timeoutMs: number = command.type === 'type' ||
  command.type === 'systemPromptPassword' ||
  command.type === 'replaceText' ||
  command.type === 'replaceBrowserAddress'
    ? MAC_INPUT_WORKER_TYPE_TIMEOUT_MS
    : MAC_INPUT_WORKER_REQUEST_TIMEOUT_MS,
  options: { waitForResponse?: boolean; beforeOwnedKeyDown?: () => void; sensitive?: boolean } = {}
): Promise<void> => {
  const sensitive = options.sensitive === true || command.credentialInput === true;
  if (process.env.AGLIT_MAC_INPUT_DEBUG === '1') {
    console.log('[macos-webrtc-input-worker] dispatch', {
      pid: process.pid,
      command: command.text === undefined ? command : { ...command, text: '[redacted]' },
      waitForResponse: options.waitForResponse !== false,
    });
  }
  await startWorker();
  if (sensitive && credentialInputVersion !== 1) throw new Error('Guarded native credential input is unavailable');
  if (sensitive) command = { ...command, credentialInput: true };
  if (command.keyEvent === 'down' || command.keyEvent === 'up') {
    if (heldAppKeysVersion !== 1 || !command.keyHoldId) throw new Error('Native app held-key support is unavailable');
  }
  if (command.keyEvent === 'down') {
    options.beforeOwnedKeyDown?.();
    if (!Number.isFinite(command.keyHoldDeadlineEpochMs) || Date.now() >= command.keyHoldDeadlineEpochMs!) {
      throw new Error('App held-key input expired before native admission');
    }
  }
  const scopedOwner = appInputOwner.getStore();
  if (scopedOwner && command.pid) {
    if (command.type === 'focusWindow' && command.windowNumber !== scopedOwner.windowNumber)
      throw new Error('The focus target differs from the owned window');
    command = { ...command, heldAppKeyOwner: scopedOwner.owner, windowNumber: scopedOwner.windowNumber };
  }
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
    pendingRequests.set(requestId, {
      resolve: () => resolve(),
      reject,
      timer,
    });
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
