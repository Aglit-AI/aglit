import { AsyncLocalStorage } from 'node:async_hooks';
import { WEBRTC_NORMALIZED_WINDOW_UNITS } from '@aglit-ai/types/device-control';
import * as fs from 'fs';
import { dispatchRegisteredDeviceInput } from '../../devices/registered-device-input';
import * as os from 'os';
import * as path from 'path';
import { spawn } from 'child_process';
import { container } from 'tsyringe';

import { BrowserControlService } from '../browser/browser-control-service';
import { createHash, randomUUID } from 'crypto';
import { DesktopService } from '../desktop-automation-service';
import { measureRemoteInputDelayMs } from '../../../../../shared/remote-media/remoteInputClock';
import { PathManager } from '../../../utils/path-manager';
import { dispatchMacWebRtcInput, withMacWebRtcAppInputOwner } from './macos-webrtc-input-worker';
import { RemoteDesktopWebRtcService } from './remote-desktop-webrtc-service';
import { dispatchWinWebRtcInput } from './windows-webrtc-input-worker';
import { normalizeWindowsWebRtcModifiers } from './remote-desktop-webrtc-modifiers';
import {
  withGlobalPointerLease,
  releaseGlobalPointerLease,
  type GlobalPointerAction,
} from './remote-desktop-global-pointer-arbiter';

const userActionWriteQueues = new Map<string, Promise<void>>();
const pendingUserActionBatches = new Map<
  string,
  {
    sessionId: string;
    employeeId: string;
    entries: PersistedWebRtcUserAction[];
    timer: NodeJS.Timeout | null;
  }
>();
const USER_ACTION_FLUSH_DEBOUNCE_MS = 1500;
const USER_ACTION_MAX_BUFFERED_ENTRIES = 12;
const USER_ACTION_MAX_PERSISTED_ENTRIES = 500;
const INPUT_DEBUG_ID_DEDUP_TTL_MS = 2 * 60_000;
const INPUT_DEBUG_ID_DEDUP_MAX_ENTRIES = 4096;
const shouldLogWebRtcInputDebug = (): boolean => process.env.AGLIT_WEBRTC_INPUT_DEBUG === '1';

// Reliable input is acknowledged only after the native helper has dispatched it.
// The viewer uses that completion signal to decide whether an exact inputDebugId
// must be replayed over HTTP, so acknowledging a stdin write would silently lose
// clicks and keystrokes whenever the helper rejects or stalls the command.
const MAC_KEY_DISPATCH_OPTIONS = { waitForResponse: true } as const;
const MAC_TYPE_DISPATCH_OPTIONS = { waitForResponse: true } as const;
const MAC_POINTER_BUTTON_DISPATCH_OPTIONS = { waitForResponse: true } as const;
const MAC_POINTER_DRAG_DISPATCH_OPTIONS = { waitForResponse: false } as const;

const RELIABLE_WEBRTC_INPUT_MAX_AGE_MS = 3_000;
const recentInputDispatches = new Map<
  string,
  { promise: Promise<void>; completedAt: number | null }
>();
type QueuedDesktopMotion = {
  employeeId: string | null | undefined;
  message: Extract<WebRtcInputMessage, { type: 'move' | 'mouseDrag' }>;
  completion: Promise<void>;
};

const orderedInputDispatchQueues = new Map<string, {
  tail: Promise<void>;
  pendingCount: number;
  queuedMotion: QueuedDesktopMotion | null;
}>();
const ORDERED_INPUT_DISPATCH_MAX_PENDING = 64;
type PointerButtonLatch = {
  x: number;
  y: number;
  clickType: 'left' | 'right';
  coordinateSystem?: WebRtcInputCoordinateSystem;
  webrtcSessionId: string;
};
const pointerButtonLatches = new Map<string, PointerButtonLatch>();
// SIGINT is a single bit: two Control+C deliveries closer than a human double-tap
// collapse into one. Helper `press` is only ~22ms, so a rapid second Ctrl+C was lost.
const INTERRUPT_CHORD_MIN_INTERVAL_MS = 100;
let lastDesktopInterruptChordAt = 0;

const isDesktopInterruptChord = (message: WebRtcInputMessage): boolean => {
  if (message.type !== 'key') {
    return false;
  }
  if (message.modifiers?.control !== true || message.modifiers.command === true) {
    return false;
  }
  const key = message.key.trim().toLowerCase();
  if (key !== 'c') {
    return false;
  }
  const keyEvent = message.keyEvent ?? 'press';
  return keyEvent === 'press' || keyEvent === 'down';
};

const paceDesktopInterruptChord = async (message: WebRtcInputMessage): Promise<void> => {
  if (!isDesktopInterruptChord(message)) {
    return;
  }
  const elapsedMs = Date.now() - lastDesktopInterruptChordAt;
  if (elapsedMs < INTERRUPT_CHORD_MIN_INTERVAL_MS) {
    await new Promise<void>(resolve => {
      setTimeout(resolve, INTERRUPT_CHORD_MIN_INTERVAL_MS - elapsedMs);
    });
  }
  lastDesktopInterruptChordAt = Date.now();
};
const NEVER_DROP_ORDERED_WEBRTC_INPUT_TYPES = new Set<WebRtcInputMessage['type']>([
  'key',
  'type',
  'mouseDown',
  'mouseUp',
]);

type PersistedWebRtcUserAction = {
  timestamp: string;
  timestampMs: number;
  source: 'webrtc';
  type: string;
  transport: 'direct-desktop' | 'standard';
  target: WebRtcInputTarget;
  clientSentAtEpochMs?: number;
  inputDebugId?: string;
  viewerToHostDispatchMs?: number;
  details?: Record<string, unknown>;
};

export type { WebRtcInputTarget, WebRtcInputCoordinateSystem, WebRtcInputMessage } from '@aglit-ai/types/device-control';
import type { WebRtcInputTarget, WebRtcInputMessage, WebRtcInputCoordinateSystem } from '@aglit-ai/types/device-control';
const validateDesktopInputSession = (sessionId: string, target: WebRtcInputTarget): void => {
  const chatSessionId = target.chatSessionId?.trim();
  const streamId = target.streamId?.trim();
  if (!chatSessionId || !streamId) {
    throw new Error('WebRTC input requires explicit chatSessionId and streamId');
  }
  if (chatSessionId !== sessionId.trim()) {
    throw new Error('WebRTC input chatSessionId does not match the dispatch session');
  }
};


const getWebRtcInputAgeMs = (
  message: WebRtcInputMessage,
  timestamp = Date.now()
): number | null => {
  const timedMessage = message as WebRtcInputMessage & {
    clientSentAtEpochMs?: unknown;
    sentAt?: unknown;
  };
  const sentAt =
    typeof timedMessage.clientSentAtEpochMs === 'number' &&
    Number.isFinite(timedMessage.clientSentAtEpochMs)
      ? timedMessage.clientSentAtEpochMs
      : typeof timedMessage.sentAt === 'number' && Number.isFinite(timedMessage.sentAt)
        ? timedMessage.sentAt
        : null;
  return sentAt === null
    ? null
    : measureRemoteInputDelayMs(
        message.target.webrtcSessionId ?? message.target.streamId ?? '',
        sentAt,
        timestamp
      );
};

const getWebRtcInputMaxAgeMs = (message: WebRtcInputMessage): number => {
  // Hover/drag/scroll are the latest pointer state, not history. A 2s wall-clock
  // cap froze the remote cursor whenever generation lag or viewer/host clock skew
  // aged a still-valid latest sample. Keep the newest sample and coalesce instead.
  if (message.type === 'move' || message.type === 'mouseDrag' || message.type === 'scroll') {
    return Number.POSITIVE_INFINITY;
  }
  // Dropping a queued key or mouse button after a Ctrl+C mash / click-hold makes
  // typing appear to stop and leaves the remote pointer stuck. Keep those events.
  if (
    message.type === 'key' ||
    message.type === 'type' ||
    message.type === 'mouseDown' ||
    message.type === 'mouseUp'
  ) {
    return Number.POSITIVE_INFINITY;
  }
  return RELIABLE_WEBRTC_INPUT_MAX_AGE_MS;
};

const getDesktopService = () => container.resolve(DesktopService);
const getNativeBrowserService = () => container.resolve(BrowserControlService);
let lastDesktopWebRtcPermissionRequestAt = 0;

const enqueueUserActionWrite = (filePath: string, writer: () => Promise<void>): Promise<void> => {
  const previous = userActionWriteQueues.get(filePath) ?? Promise.resolve();
  const next = previous
    .catch(() => {
      // Keep queue progressing after prior failures.
    })
    .then(writer);

  userActionWriteQueues.set(filePath, next);
  return next.finally(() => {
    if (userActionWriteQueues.get(filePath) === next) {
      userActionWriteQueues.delete(filePath);
    }
  });
};

const shouldPersistWebRtcUserAction = (message: WebRtcInputMessage): boolean =>
  message.type !== 'move' && message.type !== 'mouseDrag' && message.type !== 'scroll';

const buildPersistedWebRtcUserAction = (
  message: WebRtcInputMessage,
  options: { directDesktop: boolean }
): PersistedWebRtcUserAction => {
  const timestampMs = Date.now();
  const transport: PersistedWebRtcUserAction['transport'] = options.directDesktop
    ? 'direct-desktop'
    : 'standard';
  const timingMessage = message as WebRtcInputMessage & {
    clientSentAtEpochMs?: number;
    sentAt?: number;
    inputDebugId?: string;
  };
  const clientSentAtEpochMs =
    typeof timingMessage.clientSentAtEpochMs === 'number'
      ? timingMessage.clientSentAtEpochMs
      : typeof timingMessage.sentAt === 'number'
        ? timingMessage.sentAt
        : undefined;
  const base: Omit<PersistedWebRtcUserAction, 'details'> = {
    timestamp: new Date(timestampMs).toISOString(),
    timestampMs,
    source: 'webrtc' as const,
    type: message.type,
    transport,
    target: message.target,
    ...(clientSentAtEpochMs !== undefined
      ? {
          clientSentAtEpochMs,
          viewerToHostDispatchMs: Math.max(0, timestampMs - clientSentAtEpochMs),
        }
      : {}),
    ...(typeof timingMessage.inputDebugId === 'string' && timingMessage.inputDebugId.length > 0
      ? { inputDebugId: timingMessage.inputDebugId }
      : {}),
  };

  switch (message.type) {
    case 'focus':
      return base;
    case 'click':
    case 'mouseDown':
    case 'mouseDrag':
    case 'mouseUp':
      return {
        ...base,
        details: {
          x: Math.round(message.x),
          y: Math.round(message.y),
          clickType: message.clickType ?? 'left',
        },
      };
    case 'drag':
      return {
        ...base,
        details: {
          fromX: Math.round(message.fromX),
          fromY: Math.round(message.fromY),
          toX: Math.round(message.toX),
          toY: Math.round(message.toY),
        },
      };
    case 'scroll':
      return {
        ...base,
        details: {
          ...(typeof message.deltaX === 'number' ? { deltaX: message.deltaX } : {}),
          ...(typeof message.deltaY === 'number' ? { deltaY: message.deltaY } : {}),
          ...(typeof message.x === 'number' ? { x: Math.round(message.x) } : {}),
          ...(typeof message.y === 'number' ? { y: Math.round(message.y) } : {}),
        },
      };
    case 'gesture':
      return {
        ...base,
        details: {
          gestureType: message.gestureType,
          ...(typeof message.x === 'number' ? { x: Math.round(message.x) } : {}),
          ...(typeof message.y === 'number' ? { y: Math.round(message.y) } : {}),
        },
      };
    case 'type':
      return {
        ...base,
        details: {
          textLength: message.text.length,
          ...(message.sensitive ? { redacted: true } : { text: message.text }),
        },
      };
    case 'clipboard':
      return {
        ...base,
        details: {
          textLength: message.text.length,
          redacted: true,
        },
      };
    case 'key':
      return {
        ...base,
        details: {
          key: message.key,
          ...(message.modifiers ? { modifiers: message.modifiers } : {}),
        },
      };
    case 'fileDrop':
      return {
        ...base,
        details: {
          name: message.name,
          ...(typeof message.size === 'number' ? { size: message.size } : {}),
        },
      };
    case 'move':
      return {
        ...base,
        details: {
          x: Math.round(message.x),
          y: Math.round(message.y),
        },
      };
  }
};

const flushQueuedWebRtcUserActions = async (userActionsPath: string): Promise<void> => {
  const batch = pendingUserActionBatches.get(userActionsPath);
  if (!batch || batch.entries.length === 0) {
    if (batch && !batch.timer) {
      pendingUserActionBatches.delete(userActionsPath);
    }
    return;
  }

  const sessionPath = path.dirname(userActionsPath);
  const entries = batch.entries.splice(0, batch.entries.length);
  if (batch.timer) {
    clearTimeout(batch.timer);
    batch.timer = null;
  }

  await enqueueUserActionWrite(userActionsPath, async () => {
    await fs.promises.mkdir(sessionPath, { recursive: true });

    let parsed: Record<string, unknown> = {};
    try {
      parsed = JSON.parse(await fs.promises.readFile(userActionsPath, 'utf8'));
    } catch (error) {
      const errorCode =
        error && typeof error === 'object' && 'code' in error
          ? (error as { code?: unknown }).code
          : null;
      if (errorCode !== 'ENOENT') {
        console.warn(
          '[remote-desktop-webrtc-input] Failed to parse existing user-actions.json, resetting file',
          { sessionId: batch.sessionId, employeeId: batch.employeeId, error }
        );
      }
    }

    const existingActions = Array.isArray(parsed.actions) ? parsed.actions : [];
    const actions = [...existingActions, ...entries].slice(-USER_ACTION_MAX_PERSISTED_ENTRIES);
    const payload = {
      sessionId: batch.sessionId,
      employeeId: batch.employeeId,
      timestamp:
        typeof parsed.timestamp === 'string' && parsed.timestamp.trim().length > 0
          ? parsed.timestamp
          : new Date().toISOString(),
      actions,
    };

    const tempPath = `${userActionsPath}.${process.pid}.${Date.now()}.tmp`;
    const serialized = JSON.stringify(payload, null, 2);
    await fs.promises.writeFile(tempPath, serialized, 'utf8');
    try {
      await fs.promises.rename(tempPath, userActionsPath);
    } catch {
      await fs.promises.writeFile(userActionsPath, serialized, 'utf8');
    } finally {
      await fs.promises.rm(tempPath, { force: true }).catch(() => {
        // Ignore cleanup errors.
      });
    }
  });

  const nextBatch = pendingUserActionBatches.get(userActionsPath);
  if (nextBatch && nextBatch.entries.length === 0 && !nextBatch.timer) {
    pendingUserActionBatches.delete(userActionsPath);
  }
};

const queueWebRtcUserAction = (
  employeeId: string | null | undefined,
  sessionId: string,
  message: WebRtcInputMessage,
  options: { directDesktop: boolean }
): void => {
  const normalizedEmployeeId = typeof employeeId === 'string' ? employeeId.trim() : '';
  if (!normalizedEmployeeId || !shouldPersistWebRtcUserAction(message)) {
    return;
  }

  const sessionPath = path.join(PathManager.getUserDataPath(), 'sessions', sessionId);
  const userActionsPath = path.join(sessionPath, 'user-actions.json');
  const entry = buildPersistedWebRtcUserAction(message, options);

  const batch = pendingUserActionBatches.get(userActionsPath) ?? {
    sessionId,
    employeeId: normalizedEmployeeId,
    entries: [],
    timer: null,
  };
  batch.entries.push(entry);
  pendingUserActionBatches.set(userActionsPath, batch);

  if (batch.entries.length >= USER_ACTION_MAX_BUFFERED_ENTRIES) {
    if (batch.timer) {
      clearTimeout(batch.timer);
      batch.timer = null;
    }
    void flushQueuedWebRtcUserActions(userActionsPath).catch(error => {
      console.warn('[remote-desktop-webrtc-input] Failed to flush buffered user actions', {
        sessionId,
        employeeId: normalizedEmployeeId,
        error,
      });
    });
    return;
  }

  if (!batch.timer) {
    batch.timer = setTimeout(() => {
      batch.timer = null;
      void flushQueuedWebRtcUserActions(userActionsPath).catch(error => {
        console.warn('[remote-desktop-webrtc-input] Failed to flush buffered user actions', {
          sessionId,
          employeeId: normalizedEmployeeId,
          error,
        });
      });
    }, USER_ACTION_FLUSH_DEBOUNCE_MS);
  }
};

const persistWebRtcUserActionBestEffort = (
  employeeId: string | null | undefined,
  sessionId: string,
  message: WebRtcInputMessage,
  options: { directDesktop: boolean }
): void => {
  try {
    queueWebRtcUserAction(employeeId, sessionId, message, options);
  } catch (error) {
    console.warn('[remote-desktop-webrtc-input] Failed to persist user action', {
      sessionId,
      employeeId,
      messageType: message.type,
      error,
    });
  }
};

const ensureDesktopWebRtcAutomationReady = async (): Promise<void> => {
  const desktopService = getDesktopService();
  const availability = await desktopService.getAvailabilityStatus();
  if (availability.available) {
    return;
  }
  if (
    process.platform === 'darwin' &&
    (availability.reason === 'permission_denied' || availability.reason === 'permission_unknown')
  ) {
    const now = Date.now();
    if (now - lastDesktopWebRtcPermissionRequestAt >= 10_000) {
      lastDesktopWebRtcPermissionRequestAt = now;
      await desktopService.requestAndWaitForPermissions({
        timeoutMs: 1500,
        pollIntervalMs: 500,
      });
    }
    const refreshedAvailability = await desktopService.getAvailabilityStatus();
    if (refreshedAvailability.available) {
      return;
    }
    throw new Error(
      refreshedAvailability.message || 'Desktop automation requires macOS Accessibility permission.'
    );
  }
  throw new Error(availability.message || 'Desktop automation is not available.');
};

const toNumericWindowId = (value: string | undefined): number | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const normalized = value.trim().replace(/^window:/, '');
  const parsed = Number.parseInt(normalized, 10);
  return Number.isFinite(parsed) ? parsed : null;
};

// Resolving an app window enumerates every running app's windows (and on macOS
// falls through to a native lookup for the pid). Doing that per pointer sample
// made app drags trail the cursor by hundreds of milliseconds. Pointer samples
// reuse one resolution: briefly between gestures, and for the whole gesture
// while a button is held (mouseDown re-resolves, mouseUp releases the pin), so
// a title-bar drag maps against the bounds it started with instead of chasing
// the moving window.
const INPUT_TARGET_CACHE_TTL_MS = 500;
const INPUT_TARGET_PIN_MAX_MS = 30_000;
const inputTargetScope = new AsyncLocalStorage<{employeeId:string;sessionId:string}>();
type ResolvedDesktopInputTarget = Awaited<ReturnType<typeof resolveDesktopInputTargetUncached>>;
const inputTargetCache = new Map<string, {
  resolvedAt:number; pinnedUntil:number; sessionKey:string;
  promise:Promise<ResolvedDesktopInputTarget>;
}>();
const inputTargetCacheKey = (target:WebRtcInputTarget):string =>
  JSON.stringify([inputTargetScope.getStore(), target]);
const inputTargetSessionKey = (employeeId:string, sessionId:string, webrtcSessionId:string) =>
  JSON.stringify([employeeId, sessionId, webrtcSessionId]);
export const clearRemoteDesktopInputTargetCache = (
  employeeId:string, sessionId:string, webrtcSessionId:string
):void => {
  const sessionKey=inputTargetSessionKey(employeeId,sessionId,webrtcSessionId);
  for(const [key,entry] of inputTargetCache) if(entry.sessionKey===sessionKey) inputTargetCache.delete(key);
};
const resolveDesktopInputTarget = (
  target:WebRtcInputTarget, options:{fresh?:boolean}={}
):Promise<ResolvedDesktopInputTarget> => {
  const scope=inputTargetScope.getStore();
  if(!scope) return resolveDesktopInputTargetUncached(target);
  const now=Date.now(), key=inputTargetCacheKey(target), cached=inputTargetCache.get(key);
  if(cached && !options.fresh &&
      (cached.pinnedUntil>now || now-cached.resolvedAt<INPUT_TARGET_CACHE_TTL_MS))
    return cached.promise;
  const entry={resolvedAt:now,pinnedUntil:0,
    sessionKey:inputTargetSessionKey(scope.employeeId,scope.sessionId,target.webrtcSessionId),
    promise:resolveDesktopInputTargetUncached(target)};
  inputTargetCache.set(key,entry);
  entry.promise.catch(()=>{if(inputTargetCache.get(key)===entry)inputTargetCache.delete(key);});
  if(inputTargetCache.size>64){
    const oldest=inputTargetCache.keys().next().value;
    if(oldest!==undefined&&oldest!==key)inputTargetCache.delete(oldest);
  }
  return entry.promise;
};
const withInputTargetGesture = <T>(
  employeeId:string|null|undefined, sessionId:string, message:WebRtcInputMessage,
  dispatch:()=>Promise<T>
):Promise<T> => inputTargetScope.run({employeeId:employeeId??'',sessionId},async()=>{
  const key=inputTargetCacheKey(message.target);
  // Absolute Windows desktop input already has a physical screen point.
  const hasScreenPoint = process.platform === 'win32' && message.target.streamType === 'desktop' &&
    !message.target.registeredDeviceId && 'coordinateSystem' in message && message.coordinateSystem === 'screen';
  if (!hasScreenPoint && (message.type === 'mouseDown' || message.type === 'click' || message.type === 'drag')) {
    await resolveDesktopInputTarget(message.target,{fresh:true}).catch(()=>undefined);
    const entry=inputTargetCache.get(key);
    if(entry&&message.type==='mouseDown')entry.pinnedUntil=Date.now()+INPUT_TARGET_PIN_MAX_MS;
  }
  try{return await dispatch();}
  finally{
    if(message.type==='mouseUp'||message.type==='click'||message.type==='drag'){
      const entry=inputTargetCache.get(key);
      if(entry){entry.pinnedUntil=0;entry.resolvedAt=Date.now()-INPUT_TARGET_CACHE_TTL_MS;}
    }
  }
});

const resolveDesktopInputTargetUncached = async (target: WebRtcInputTarget) => {
  if (target.streamType === 'desktop') {
    const displays = await getDesktopService().getDisplays();
    const requestedDisplayId =
      typeof target.displayId === 'number' && Number.isFinite(target.displayId)
        ? Math.trunc(target.displayId)
        : null;
    const matchedDisplay =
      requestedDisplayId !== null
        ? (displays.find(display => Number.parseInt(display.id, 10) === requestedDisplayId) ?? null)
        : null;
    return {
      appId: 'desktop',
      windowId: null,
      processId: null,
      bounds: null,
      ownerName: 'Desktop',
      displayBounds: matchedDisplay?.bounds ?? null,
    };
  }
  const appId =
    typeof target.appId === 'string' && target.appId.trim().length > 0 ? target.appId.trim() : null;
  const numericWindowId = toNumericWindowId(target.windowId);
  if (!appId || numericWindowId === null) {
    throw new Error('App WebRTC input requires appId and numeric windowId');
  }
  const window = await getDesktopService().getWindowById(numericWindowId, appId);
  if (!window?.bounds) {
    throw new Error(`Window ${numericWindowId} for ${appId} is no longer available`);
  }
  return {
    appId,
    windowId: numericWindowId,
    processId:
      typeof window.ownerProcessId === 'number' && window.ownerProcessId > 0
        ? window.ownerProcessId
        : null,
    bounds: window.bounds,
    ownerName: window.ownerName || appId,
    displayBounds: null,
  };
};

const toScreenPoint = async (
  target: WebRtcInputTarget,
  point: { x: number; y: number },
  coordinateSystem?: WebRtcInputCoordinateSystem
): Promise<{ x: number; y: number }> => {
  if (coordinateSystem === 'windowNormalized') {
    if (target.streamType !== 'app' || !target.registeredDeviceId ||
        ![point.x, point.y].every(value => Number.isFinite(value) && value >= 0 && value <= WEBRTC_NORMALIZED_WINDOW_UNITS)) {
      throw new Error('Invalid registered app pointer coordinates');
    }
    const { bounds } = await resolveDesktopInputTarget(target);
    if (!bounds) throw new Error('Window bounds unavailable for registered app input');
    return {
      x: Math.round(bounds.x) + Math.min(Math.ceil(bounds.width) - 1, Math.floor(bounds.width * point.x / WEBRTC_NORMALIZED_WINDOW_UNITS)),
      y: Math.round(bounds.y) + Math.min(Math.ceil(bounds.height) - 1, Math.floor(bounds.height * point.y / WEBRTC_NORMALIZED_WINDOW_UNITS)),
    };
  }
  if (coordinateSystem === 'screen') {
    return { x: Math.round(point.x), y: Math.round(point.y) };
  }
  if (target.streamType === 'desktop') {
    const resolved = await resolveDesktopInputTarget(target);
    if (resolved.displayBounds) {
      return {
        x: Math.round(resolved.displayBounds.x + point.x),
        y: Math.round(resolved.displayBounds.y + point.y),
      };
    }
    return { x: Math.round(point.x), y: Math.round(point.y) };
  }
  const resolved = await resolveDesktopInputTarget(target);
  if (!resolved.bounds) {
    throw new Error('Window bounds unavailable for WebRTC input');
  }
  return {
    x: Math.round(resolved.bounds.x + point.x),
    y: Math.round(resolved.bounds.y + point.y),
  };
};

const mapBrowserKey = (rawKey: string): string => {
  const normalized = rawKey.trim().toLowerCase();
  const map: Record<string, string> = {
    esc: 'Escape',
    escape: 'Escape',
    enter: 'Enter',
    return: 'Enter',
    tab: 'Tab',
    backspace: 'Backspace',
    delete: 'Delete',
    home: 'Home',
    end: 'End',
    pageup: 'PageUp',
    pagedown: 'PageDown',
    up: 'ArrowUp',
    down: 'ArrowDown',
    left: 'ArrowLeft',
    right: 'ArrowRight',
    arrowup: 'ArrowUp',
    arrowdown: 'ArrowDown',
    arrowleft: 'ArrowLeft',
    arrowright: 'ArrowRight',
    space: ' ',
  };
  if (map[normalized]) {
    return map[normalized];
  }
  return /^f\d{1,2}$/i.test(rawKey) ? rawKey.toUpperCase() : rawKey;
};

const writeDroppedFileToTransferDirectory = async (
  message: Extract<WebRtcInputMessage, { type: 'fileDrop' }>,
  assertCurrent: () => void = () => undefined
): Promise<string> => {
  if (['transferId','chunkIndex','chunkCount'].some(key => key in message))
    throw Error('Partial legacy file drops are not supported');
  assertCurrent();
  const transfersDir = path.join(os.homedir(), 'Desktop', 'Aglit-Transfers');
  await fs.promises.mkdir(transfersDir, { recursive: true });

  const safeName =
    (path.basename(message.name || '') || 'dropped-file').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').slice(0, 200) ||
    'dropped-file';
  const extension = path.extname(safeName);
  const stem = safeName.slice(0, safeName.length - extension.length) || 'dropped-file';
  // Never overwrite an earlier transfer: a second drop of report.pdf becomes report (2).pdf.
  for (let attempt = 1; attempt <= 500; attempt += 1) {
    const candidate = path.join(
      transfersDir,
      attempt === 1 ? safeName : `${stem} (${attempt})${extension}`
    );
    try {
      assertCurrent();
      await fs.promises.writeFile(
        candidate,
        message.dataBase64 ? Buffer.from(message.dataBase64, 'base64') : Buffer.alloc(0),
        { flag: 'wx' }
      );
      return candidate;
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== 'EEXIST') throw error;
    }
  }
  throw new Error(`Could not choose a free name for ${safeName} in ${transfersDir}`);
};

/**
 * Put a file (not its path text) on the remote clipboard, so a paste into
 * Finder/Explorer copies the file, a chat or mail app attaches it, and a
 * terminal receives its path, the way a local drag-and-drop would.
 */
const writeRemoteClipboardFile = async (filePath: string): Promise<boolean> => {
  try {
    if (process.platform === 'darwin') {
      await new Promise<void>((resolve, reject) => {
        const child = spawn(
          'osascript',
          ['-e', 'on run argv', '-e', 'set the clipboard to (POSIX file (item 1 of argv))', '-e', 'end run', filePath],
          { stdio: ['ignore', 'ignore', 'ignore'], timeout: 10_000, killSignal: 'SIGKILL' }
        );
        child.on('error', reject);
        child.on('close', code => (code === 0 ? resolve() : reject(new Error(`osascript exited with ${code}`))));
      });
      return true;
    }
    if (process.platform === 'win32') {
      await new Promise<void>((resolve, reject) => {
        const child = spawn(
          'powershell.exe',
          ['-NoProfile', '-NonInteractive', '-Command', 'Set-Clipboard -LiteralPath $env:AGLIT_DROPPED_FILE'],
          { stdio: ['ignore', 'ignore', 'ignore'], windowsHide: true, timeout: 10_000, killSignal: 'SIGKILL', env: { ...process.env, AGLIT_DROPPED_FILE: filePath } }
        );
        child.on('error', reject);
        child.on('close', code => (code === 0 ? resolve() : reject(new Error(`Set-Clipboard exited with ${code}`))));
      });
      return true;
    }
  } catch (error) {
    console.warn('[remote-desktop-webrtc-input] Could not put the dropped file on the clipboard', error);
  }
  return false;
};

const quoteDroppedPath = (filePath: string): string =>
  /\s/.test(filePath) ? `"${filePath}"` : filePath;

const writeTextToProcessStdin = (command: string, args: string[], text: string): Promise<void> =>
  new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      stdio: ['pipe', 'ignore', 'pipe'],
      windowsHide: true,
    });
    const stderr: Buffer[] = [];
    child.stderr.on('data', chunk => {
      stderr.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
    });
    child.on('error', reject);
    child.on('close', code => {
      if (code === 0) {
        resolve();
        return;
      }
      const message = Buffer.concat(stderr).toString('utf8').trim();
      reject(new Error(`${command} exited with status ${code}${message ? `: ${message}` : ''}`));
    });
    child.stdin.end(text);
  });

const readTextFromProcessStdout = (command: string, args: string[]): Promise<string> =>
  new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    child.stdout.on('data', chunk => {
      stdout.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
    });
    child.stderr.on('data', chunk => {
      stderr.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
    });
    child.on('error', reject);
    child.on('close', code => {
      if (code === 0) {
        resolve(Buffer.concat(stdout).toString('utf8'));
        return;
      }
      const message = Buffer.concat(stderr).toString('utf8').trim();
      reject(new Error(`${command} exited with status ${code}${message ? `: ${message}` : ''}`));
    });
  });

const writeRemoteClipboardText = async (text: string): Promise<void> => {
  if (process.platform === 'darwin') {
    await writeTextToProcessStdin('pbcopy', [], text);
    return;
  }
  if (process.platform === 'win32') {
    await writeTextToProcessStdin('clip.exe', [], text);
    return;
  }

  const linuxCandidates: Array<[string, string[]]> = [
    ['wl-copy', []],
    ['xclip', ['-selection', 'clipboard']],
    ['xsel', ['--clipboard', '--input']],
  ];
  let lastError: unknown = null;
  for (const [command, args] of linuxCandidates) {
    try {
      await writeTextToProcessStdin(command, args, text);
      return;
    } catch (error) {
      lastError = error;
    }
  }
  throw new Error(
    `No supported Linux clipboard writer is available${
      lastError instanceof Error ? `: ${lastError.message}` : ''
    }`
  );
};

export const readRemoteClipboardText = async (): Promise<string> => {
  if (process.platform === 'darwin') {
    return readTextFromProcessStdout('pbpaste', []);
  }
  if (process.platform === 'win32') {
    return readTextFromProcessStdout('powershell.exe', [
      '-NoProfile',
      '-Command',
      'Get-Clipboard -Raw -Format Text',
    ]);
  }

  const linuxCandidates: Array<[string, string[]]> = [
    ['wl-paste', ['--no-newline']],
    ['xclip', ['-selection', 'clipboard', '-out']],
    ['xsel', ['--clipboard', '--output']],
  ];
  let lastError: unknown = null;
  for (const [command, args] of linuxCandidates) {
    try {
      return await readTextFromProcessStdout(command, args);
    } catch (error) {
      lastError = error;
    }
  }
  throw new Error(
    `No supported Linux clipboard reader is available${
      lastError instanceof Error ? `: ${lastError.message}` : ''
    }`
  );
};

const dispatchWebRtcInputOnceUnarbitrated = async (
  employeeId: string | null | undefined,
  sessionId: string,
  message: WebRtcInputMessage
): Promise<void> => {
  const inputAgeMs = getWebRtcInputAgeMs(message);
  if (inputAgeMs !== null && inputAgeMs > getWebRtcInputMaxAgeMs(message)) {
    const correlatedMessage = message as WebRtcInputMessage & {
      inputDebugId?: unknown;
      seq?: unknown;
    };
    console.warn('[remote-desktop-webrtc-input] Dropping stale input before side effects', {
      sessionId,
      type: message.type,
      inputAgeMs,
      maxAgeMs: getWebRtcInputMaxAgeMs(message),
      inputDebugId:
        typeof correlatedMessage.inputDebugId === 'string'
          ? correlatedMessage.inputDebugId
          : undefined,
      seq: typeof correlatedMessage.seq === 'number' ? correlatedMessage.seq : undefined,
    });
    return;
  }
  // Legacy viewers emitted focus packets on pointer hover. Never translate
  // those packets into browser-tab or OS-window activation.
  if (message.type === 'focus') {
    return;
  }

  const pointerButtonKey = getOrderedInputDispatchKey(sessionId, message.target);
  const nativeDesktop = message.target.streamType === 'desktop' && !message.target.registeredDeviceId;
  const existingLatch = pointerButtonLatches.get(pointerButtonKey);
  if (nativeDesktop && (message.type === 'mouseDrag' || message.type === 'mouseUp') &&
      existingLatch?.webrtcSessionId !== message.target.webrtcSessionId) {
    // A release or position without a press from this viewer can reach a
    // different window after a reconnect or an input rejection.
    return;
  }
  let dispatchMessage = message;
  if (message.type === 'mouseDrag' && !existingLatch) {
    // A coalesced mouseDrag can outrun mouseUp. Keep the cursor following as a
    // plain move instead of dropping the sample (which froze the remote pointer).
    dispatchMessage = {
      ...message,
      type: 'move',
    };
  }

  const pointFromMessage = (input: WebRtcInputMessage): PointerButtonLatch | null => {
    if (
      (input.type === 'mouseDown' ||
        input.type === 'mouseDrag' ||
        input.type === 'mouseUp' ||
        input.type === 'move' ||
        input.type === 'click') &&
      typeof input.x === 'number' &&
      typeof input.y === 'number'
    ) {
      return {
        x: input.x,
        y: input.y,
        clickType: 'clickType' in input && input.clickType === 'right' ? 'right' : 'left',
        coordinateSystem: 'coordinateSystem' in input ? input.coordinateSystem : undefined,
        webrtcSessionId: input.target.webrtcSessionId,
      };
    }
    return null;
  };

  try {
    const shouldReleaseAtLatch =
      existingLatch != null &&
      (dispatchMessage.type === 'move' || message.type === 'mouseDown' || message.type === 'click');
    if (shouldReleaseAtLatch && existingLatch) {
      // mouseUp was dropped, but the OS still has the button down. Finish the
      // old drag at its last known point, never at the new click/hover — that
      // would shrink a completed resize into the next click.
      await dispatchWebRtcInputOnceUnarbitratedBody(employeeId, sessionId, {
        type: 'mouseUp',
        target: message.target,
        x: existingLatch.x,
        y: existingLatch.y,
        clickType: existingLatch.clickType,
        coordinateSystem: existingLatch.coordinateSystem,
      });
      pointerButtonLatches.delete(pointerButtonKey);
      releaseGlobalPointerLease(message.target);
    }

    if (message.type === 'mouseDown' || dispatchMessage.type === 'mouseDrag') {
      const nextLatch = pointFromMessage(message);
      if (nextLatch) {
        pointerButtonLatches.set(pointerButtonKey, nextLatch);
      }
    }

    let toDispatch = dispatchMessage;
    if (message.type === 'mouseUp' && existingLatch) {
      // A recovery mouseUp from a later click/hover uses the current cursor.
      // Finish the latched drag where it actually ended.
      toDispatch = {
        type: 'mouseUp',
        target: message.target,
        x: existingLatch.x,
        y: existingLatch.y,
        clickType: existingLatch.clickType,
        coordinateSystem: existingLatch.coordinateSystem,
      };
    }

    await dispatchWebRtcInputOnceUnarbitratedBody(employeeId, sessionId, toDispatch);
  } finally {
    if (message.type === 'mouseUp' || message.type === 'click' || message.type === 'drag') {
      pointerButtonLatches.delete(pointerButtonKey);
    }
  }
};

const dispatchWebRtcInputOnceUnarbitratedBody = async (
  employeeId: string | null | undefined,
  sessionId: string,
  message: WebRtcInputMessage
): Promise<void> => {
  if (await dispatchRegisteredDeviceInput(employeeId, sessionId, message)) {
    persistWebRtcUserActionBestEffort(employeeId, sessionId, message, {
      directDesktop: false,
    });
    return;
  }
  if (message.type === 'key') {
    await paceDesktopInterruptChord(message);
  }
  if (
    await tryDispatchDirectDesktopWebRtcInput(sessionId, message, {
      allowCriticalInput: true,
    })
  ) {
    persistWebRtcUserActionBestEffort(employeeId, sessionId, message, {
      directDesktop: true,
    });
    return;
  }

  if (message.target.streamType === 'browser') {
    if (!employeeId || !Number.isSafeInteger(message.target.tabId) ||
        !message.target.streamId || !sessionId) throw new Error('Browser input requires an authenticated native stream target.');
    if ('coordinateSystem' in message && message.coordinateSystem && message.coordinateSystem !== 'viewport') {
      throw new Error('Native browser input requires viewport coordinates.');
    }
    const point = (x: number, y: number) => {
      if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0 || x > 32768 || y > 32768) throw new Error('Invalid browser input coordinates.');
      return JSON.stringify([Math.round(x), Math.round(y)]);
    };
    const buildOperation = async (tab: string): Promise<string> => {
    let operation: string;
    switch (message.type) {
      case 'click': operation = `await ${tab}.click(${point(message.x,message.y)},{mouseButton:${JSON.stringify(message.clickType === 'right' ? 'right' : 'left')},clickCount:${message.clickType === 'double' ? 2 : 1}});`; break;
      case 'drag': operation = `await ${tab}.drag(${point(message.fromX,message.fromY)},${point(message.toX,message.toY)});`; break;
      case 'type': operation = `await ${tab}.typeText(null,${JSON.stringify(message.text)});`; break;
      case 'clipboard': operation = `await ${tab}.paste(null,${JSON.stringify(message.text)},{format:"text"});`; break;
      case 'key': {
        if (message.keyEvent && message.keyEvent !== 'press') throw new Error('Native browser keys require complete key presses.');
        const keys: Record<string,string> = {Enter:'Return',Escape:'Escape',ArrowUp:'Up',ArrowDown:'Down',ArrowLeft:'Left',ArrowRight:'Right',PageUp:'Prior',PageDown:'Next',' ':'space'};
        const mapped = mapBrowserKey(message.key);
        const chord = [message.modifiers?.command ? 'super' : '',message.modifiers?.control ? 'ctrl' : '',message.modifiers?.option ? 'alt' : '',message.modifiers?.shift ? 'shift' : '',keys[mapped] ?? mapped].filter(Boolean).join('+');
        const repeat = message.repeat ?? 1;
        if (!Number.isSafeInteger(repeat) || repeat < 1 || repeat > 32) throw new Error('Invalid native key repeat.');
        operation = `for(let i=0;i<${repeat};i++) await ${tab}.pressKey(null,${JSON.stringify(chord)});`; break;
      }
      case 'scroll': {
        const dx = message.deltaX ?? 0, dy = message.deltaY ?? 0;
        if (!Number.isFinite(dx) || !Number.isFinite(dy)) throw new Error('Invalid scroll delta.');
        const vertical = Math.abs(dy) >= Math.abs(dx), amount = vertical ? dy : dx;
        if (!amount) return 'const unchanged = true;';
        const direction = vertical ? amount > 0 ? 'down' : 'up' : amount > 0 ? 'right' : 'left';
        operation = `await ${tab}.scroll(${point(message.x ?? 1,message.y ?? 1)},${JSON.stringify(direction)},${Math.min(4,Math.max(0.05,Math.abs(amount)/700))});`; break;
      }
      case 'fileDrop': {
        if (!message.dataBase64) throw new Error('Browser upload requires a received file.');
        const droppedFile = await writeDroppedFileToTransferDirectory(message);
        // Native chooser handles files; never mutate page DOM or fabricate drag events.
        operation = `const chooserPromise = ${tab}.playwright.waitForEvent("filechooser",{timeoutMs:10000});
          chooserPromise.catch(()=>{});
          await ${tab}.click(${point(message.x ?? 1,message.y ?? 1)});
          const chooser = await chooserPromise;
          await chooser.setFiles(${JSON.stringify(droppedFile)});`; break;
      }
      default: throw new Error('Native browser input supports complete gestures; held pointer and hover events are unavailable.');
    }
    return operation;
    };
    await getNativeBrowserService().input(message.target.streamId, message.target.tabId!, buildOperation,
      {id:randomUUID(),employeeId,sessionId});
    persistWebRtcUserActionBestEffort(employeeId, sessionId, message, {directDesktop:false});
    return;
  }

  try {
    await ensureDesktopWebRtcAutomationReady();
  } catch (error) {
    console.warn(
      process.platform === 'darwin'
        ? '[remote-desktop-webrtc-input] proceeding despite desktop automation readiness check failure'
        : '[remote-desktop-webrtc-input] desktop automation readiness check failed',
      error
    );
    if (process.platform !== 'darwin') {
      throw error;
    }
  }
  const desktopService = getDesktopService();

  if (message.type === 'move') {
    const point = await toScreenPoint(message.target, message, message.coordinateSystem);
    // Avoid hot-path logging on every mouse move (serialization + console I/O adds measurable latency/jank under load).
    // Re-enable only for targeted debugging.
    // console.log('[remote-desktop-webrtc-input] desktop move', { ... });
    await desktopService.moveCursor(point.x, point.y);
    return;
  }

  if (message.type === 'click') {
    const point = await toScreenPoint(message.target, message, message.coordinateSystem);
    if (shouldLogWebRtcInputDebug()) {
      console.log('[remote-desktop-webrtc-input] desktop click', {
        sessionId,
        target: message.target,
        input: {
          x: message.x,
          y: message.y,
          clickType: message.clickType ?? 'left',
          coordinateSystem: message.coordinateSystem,
        },
        resolvedPoint: point,
      });
    }
    await desktopService.click(point.x, point.y, message.clickType ?? 'left');
    if (message.target.streamType === 'desktop') {
      validateDesktopInputSession(sessionId, message.target);
    }
    persistWebRtcUserActionBestEffort(employeeId, sessionId, message, {
      directDesktop: false,
    });
    return;
  }

  if (message.type === 'mouseDown') {
    const point = await toScreenPoint(message.target, message, message.coordinateSystem);
    // Avoid hot-path logging for input dispatch.
    await desktopService.mouseDown(point.x, point.y, message.clickType ?? 'left');
    validateDesktopInputSession(sessionId, message.target);
    persistWebRtcUserActionBestEffort(employeeId, sessionId, message, {
      directDesktop: false,
    });
    return;
  }

  if (message.type === 'mouseDrag') {
    const point = await toScreenPoint(message.target, message, message.coordinateSystem);
    if (shouldLogWebRtcInputDebug()) {
      console.log('[remote-desktop-webrtc-input] desktop mouseDrag', {
        sessionId,
        target: message.target,
        input: { x: message.x, y: message.y, clickType: message.clickType ?? 'left' },
        resolvedPoint: point,
      });
    }
    await desktopService.mouseDrag(point.x, point.y, message.clickType ?? 'left');
    return;
  }

  if (message.type === 'mouseUp') {
    const point = await toScreenPoint(message.target, message, message.coordinateSystem);
    if (shouldLogWebRtcInputDebug()) {
      console.log('[remote-desktop-webrtc-input] desktop mouseUp', {
        sessionId,
        target: message.target,
        input: { x: message.x, y: message.y, clickType: message.clickType ?? 'left' },
        resolvedPoint: point,
      });
    }
    await desktopService.mouseUp(point.x, point.y, message.clickType ?? 'left');
    persistWebRtcUserActionBestEffort(employeeId, sessionId, message, {
      directDesktop: false,
    });
    return;
  }

  if (message.type === 'drag') {
    const startPoint = await toScreenPoint(
      message.target,
      {
        x: message.fromX,
        y: message.fromY,
      },
      message.coordinateSystem
    );
    const endPoint = await toScreenPoint(
      message.target,
      {
        x: message.toX,
        y: message.toY,
      },
      message.coordinateSystem
    );
    if (shouldLogWebRtcInputDebug()) {
      console.log('[remote-desktop-webrtc-input] desktop drag', {
        sessionId,
        target: message.target,
        input: {
          fromX: message.fromX,
          fromY: message.fromY,
          toX: message.toX,
          toY: message.toY,
        },
        resolvedStartPoint: startPoint,
        resolvedEndPoint: endPoint,
      });
    }
    await desktopService.drag(startPoint.x, startPoint.y, endPoint.x, endPoint.y);
    persistWebRtcUserActionBestEffort(employeeId, sessionId, message, {
      directDesktop: false,
    });
    return;
  }

  if (message.type === 'scroll') {
    const primaryDelta =
      typeof message.deltaY === 'number' && message.deltaY !== 0
        ? message.deltaY
        : typeof message.deltaX === 'number'
          ? message.deltaX
          : 0;
    if (!primaryDelta) {
      return;
    }
    if (
      process.platform !== 'darwin' &&
      typeof message.x === 'number' &&
      typeof message.y === 'number'
    ) {
      const point = await toScreenPoint(
        message.target,
        { x: message.x, y: message.y },
        message.coordinateSystem
      );
      await desktopService.moveCursor(point.x, point.y);
    }
    const isPredominantlyVertical =
      typeof message.deltaY === 'number' &&
      Math.abs(message.deltaY) >= Math.abs(message.deltaX ?? 0);
    if (process.platform === 'darwin' && isPredominantlyVertical) {
      const pageKey = primaryDelta > 0 ? 'pagedown' : 'pageup';
      const repeatCount = Math.max(1, Math.min(4, Math.round(Math.abs(primaryDelta) / 300)));
      for (let index = 0; index < repeatCount; index += 1) {
        await desktopService.sendKeyAction({
          keys: [pageKey],
          action: 'press',
        });
      }
      persistWebRtcUserActionBestEffort(employeeId, sessionId, message, {
        directDesktop: false,
      });
      return;
    }
    await desktopService.scroll(
      Math.max(1, Math.min(1000, Math.round(Math.abs(primaryDelta)))),
      typeof message.deltaY === 'number' && message.deltaY !== 0
        ? message.deltaY > 0
          ? 'down'
          : 'up'
        : (message.deltaX ?? 0) > 0
          ? 'right'
          : 'left'
    );
    persistWebRtcUserActionBestEffort(employeeId, sessionId, message, {
      directDesktop: false,
    });
    return;
  }

  if (message.type === 'gesture') {
    const point =
      typeof message.x === 'number' && typeof message.y === 'number'
        ? await toScreenPoint(
            message.target,
            { x: message.x, y: message.y },
            message.coordinateSystem
          )
        : null;
    if (message.gestureType === 'touchpad_expand') {
      if (!point) {
        throw new Error('touchpad_expand WebRTC gesture requires x/y coordinates');
      }
      await desktopService.touchpadExpand(point.x, point.y);
    } else {
      await desktopService.sendKeyAction({
        keys: ['f11'],
        action: 'press',
      });
    }
    persistWebRtcUserActionBestEffort(employeeId, sessionId, message, {
      directDesktop: false,
    });
    return;
  }

  if (message.type === 'fileDrop') {
    const assertCurrent = fileDropExecutionGuards.get(message) ?? (() => undefined);
    assertCurrent();
    const destPath = await writeDroppedFileToTransferDirectory(message, assertCurrent);
    assertCurrent();

    if (typeof message.x === 'number' && typeof message.y === 'number') {
      const point = await toScreenPoint(
        message.target,
        { x: message.x, y: message.y },
        message.coordinateSystem
      );
      assertCurrent();
      await desktopService.moveCursor(point.x, point.y);
    }

    const t = await resolveDesktopInputTarget(message.target);
    assertCurrent();
    if (message.target.streamType !== 'desktop' &&
        (t.windowId === null || t.processId === null ||
          !await desktopService.focusWindow(t.appId, t.windowId, t.ownerName, t.processId))) {
      throw new Error('The original app window could not be focused.');
    }

    assertCurrent();
    if (await writeRemoteClipboardFile(destPath)) {
      assertCurrent();
      if (process.platform === 'darwin') {
        await dispatchMacWebRtcInput(
          {
            type: 'key',
            key: 'v',
            keyEvent: 'press',
            modifiers: { command: true },
            forceHid: true,
            globalSeatAuthorized: true,
          },
          undefined,
          MAC_KEY_DISPATCH_OPTIONS
        );
      } else {
        await desktopService.sendKeyAction({ keys: ['v'], action: 'press', modifiers: { control: true } });
      }
    } else {
      assertCurrent();
      await desktopService.type(quoteDroppedPath(destPath));
    }

    persistWebRtcUserActionBestEffort(employeeId, sessionId, message, {
      directDesktop: false,
    });
    return;
  }

  if (message.type === 'type') {
    if (message.target.streamType === 'desktop') {
      validateDesktopInputSession(sessionId, message.target);
      if (process.platform === 'darwin') {
        await dispatchMacWebRtcInput(
          {
            type: 'type',
            text: message.text,
            forceHid: true,
            globalSeatAuthorized: true,
          },
          undefined,
          MAC_TYPE_DISPATCH_OPTIONS
        );
      } else {
        await desktopService.type(message.text);
      }
    } else {
      const target = await resolveDesktopInputTarget(message.target);
      if (target.windowId === null || target.processId === null) {
        throw new Error('Keyboard input requires an explicit live app window and process');
      }
      if (process.platform === 'darwin') {
        await dispatchMacWebRtcInput(
          { type: 'type', text: message.text, pid: target.processId },
          undefined,
          MAC_TYPE_DISPATCH_OPTIONS
        );
      } else {
        if (!await desktopService.focusWindow(target.appId, target.windowId, target.ownerName, target.processId)) {
          throw new Error('The original app window could not be focused.');
        }
        await desktopService.type(message.text);
      }
    }
    persistWebRtcUserActionBestEffort(employeeId, sessionId, message, {
      directDesktop: false,
    });
    return;
  }

  if (message.type === 'clipboard') {
    await writeRemoteClipboardText(message.text);
    persistWebRtcUserActionBestEffort(employeeId, sessionId, message, {
      directDesktop: false,
    });
    return;
  }

  if (message.type === 'key') {
    const repeat = message.repeat ?? 1;
    if (message.target.streamType === 'desktop') {
      validateDesktopInputSession(sessionId, message.target);
      if (process.platform === 'darwin') {
        for (let index = 0; index < repeat; index += 1) {
          const key = message.key.trim().toLowerCase();
          await dispatchMacWebRtcInput(
            {
              type: 'key',
              key,
              keyEvent: message.keyEvent ?? 'press',
              modifiers: message.modifiers,
              forceHid: true,
              globalSeatAuthorized: true,
            },
            undefined,
            MAC_KEY_DISPATCH_OPTIONS
          );
        }
      } else {
        for (let index = 0; index < repeat; index += 1) {
          await desktopService.sendKeyAction({
            keys: [message.key.trim().toLowerCase()],
            action: 'press',
            modifiers: message.modifiers,
          });
        }
      }
    } else {
      const target = await resolveDesktopInputTarget(message.target);
      if (target.windowId === null || target.processId === null) {
        throw new Error('Keyboard input requires an explicit live app window and process');
      }
      if (process.platform === 'darwin') {
        for (let index = 0; index < repeat; index += 1) {
          await dispatchMacWebRtcInput(
            {
              type: 'key',
              key: message.key.trim().toLowerCase(),
              keyEvent: message.keyEvent ?? 'press',
              modifiers: message.modifiers,
              pid: target.processId,
            },
            undefined,
            MAC_KEY_DISPATCH_OPTIONS
          );
        }
      } else {
        if (!await desktopService.focusWindow(target.appId, target.windowId, target.ownerName, target.processId)) {
          throw new Error('The original app window could not be focused.');
        }
        for (let index = 0; index < repeat; index += 1) {
          await desktopService.sendKeyAction({
            keys: [message.key.trim().toLowerCase()],
            action: 'press',
            modifiers: message.modifiers,
          });
        }
      }
    }
    persistWebRtcUserActionBestEffort(employeeId, sessionId, message, {
      directDesktop: false,
    });
  }
};

const GLOBAL_POINTER_ACTIONS = new Set<GlobalPointerAction>([
  'move',
  'mouseDown',
  'mouseDrag',
  'mouseUp',
  'click',
  'drag',
  'scroll',
  'gesture',
]);

const dispatchWebRtcInputOnce = (
  employeeId: string | null | undefined,
  sessionId: string,
  message: WebRtcInputMessage
): Promise<void> =>
  withInputTargetGesture(employeeId, sessionId, message, () => dispatchWebRtcInputOnceForTarget(employeeId, sessionId, message));

const dispatchWebRtcInputOnceForTarget = async (
  employeeId: string | null | undefined,
  sessionId: string,
  message: WebRtcInputMessage
): Promise<void> => {
  if (process.platform === 'darwin' && message.target.streamType === 'app' && !message.target.registeredDeviceId) {
    const owner = macAppInputOwner(employeeId, sessionId, message.target);
    if (message.type === 'key' && (message.keyEvent === 'down' || message.keyEvent === 'up')) {
      if (!owner || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(message.keyHoldId ?? '') ||
          !/^[a-z0-9]{1,24}$/i.test(message.key) || message.repeat !== undefined && message.repeat !== 1) {
        throw new Error('App held keys require one exact native hold identity');
      }
      if (message.keyEvent === 'up') {
        // Releasing a previously admitted mutation cannot resolve or focus a
        // replacement app, and must still work after its signaling lease ends.
        await dispatchMacWebRtcInput({ type: 'key', key: message.key.toLowerCase(), keyEvent: 'up',
          keyHoldId: message.keyHoldId, heldAppKeyOwner: owner }, undefined, MAC_KEY_DISPATCH_OPTIONS);
        return;
      }
      assertLiveMacAppInputLease(employeeId, sessionId, message.target);
      assertFreshMacAppKeyDown(message);
      const target = await resolveDesktopInputTarget(message.target);
      if (target.windowId === null || target.processId === null) throw new Error('Held keys require an exact live app window and process');
      // A queued native lookup must not carry input across lease revocation.
      assertLiveMacAppInputLease(employeeId, sessionId, message.target);
      assertFreshMacAppKeyDown(message);
      await dispatchMacWebRtcInput({ type: 'key', key: message.key.toLowerCase(), keyEvent: 'down',
        keyHoldId: message.keyHoldId, heldAppKeyOwner: owner, pid: target.processId, windowNumber: target.windowId,
        keyHoldRenew: message.keyHoldRenew, keyHoldDeadlineEpochMs: appHeldInputReceivedAt.get(message)! + 750,
        modifiers: message.modifiers }, undefined, { ...MAC_KEY_DISPATCH_OPTIONS, beforeOwnedKeyDown: () => {
          assertLiveMacAppInputLease(employeeId, sessionId, message.target);
          assertFreshMacAppKeyDown(message);
        } });
      return;
    }
    // The native helper uses this verified owner for all app gestures while a
    // keyboard hold is active. Legacy/local paths stay unowned and cannot
    // interrupt another viewer's held app keys.
    if (owner && liveMacAppInputLease(employeeId, sessionId, message.target)) {
      const windowNumber = toNumericWindowId(message.target.windowId);
      if (windowNumber !== null) return withMacWebRtcAppInputOwner(owner, windowNumber,
        () => dispatchWebRtcInputOnceUnarbitrated(employeeId, sessionId, message));
    }
  }
  if (
    (message.target.streamType === 'desktop' ||
      (process.platform === 'darwin' && message.target.streamType === 'app' &&
        message.target.registeredDeviceId &&
        (message.type === 'click' || message.type === 'drag' || message.type === 'scroll'))) &&
    GLOBAL_POINTER_ACTIONS.has(message.type as GlobalPointerAction)
  ) {
    return withGlobalPointerLease(message.target, message.type as GlobalPointerAction, () =>
      dispatchWebRtcInputOnceUnarbitrated(employeeId, sessionId, message)
    );
  }
  return dispatchWebRtcInputOnceUnarbitrated(employeeId, sessionId, message);
};

const macAppInputOwner = (employeeId: string | null | undefined, sessionId: string, target: WebRtcInputTarget): string | null => {
  if (!employeeId?.trim() || target.chatSessionId !== sessionId || !target.streamId?.trim() || !target.webrtcSessionId?.trim() ||
      !target.appId?.trim() || !target.windowId?.trim()) return null;
  return createHash('sha256').update(JSON.stringify([employeeId, sessionId, target.streamId, target.webrtcSessionId,
    target.appId, target.windowId])).digest('hex');
};

const liveMacAppInputLease = (employeeId: string | null | undefined, sessionId: string, target: WebRtcInputTarget): boolean => {
  const lease = container.resolve(RemoteDesktopWebRtcService).getSession(target.webrtcSessionId);
  return !!lease && lease.employeeId === employeeId && lease.chatSessionId === sessionId && target.chatSessionId === sessionId &&
    lease.streamId === target.streamId && lease.target?.streamType === 'app' && !lease.target.registeredDeviceId &&
    lease.target.appId === target.appId && lease.target.windowId === target.windowId;
};

const assertLiveMacAppInputLease = (employeeId: string | null | undefined, sessionId: string, target: WebRtcInputTarget): void => {
  if (!liveMacAppInputLease(employeeId, sessionId, target)) throw new Error('App held-key signaling lease is no longer authorized');
};

const appHeldInputRates = new Map<string, { start: number; count: number; seen: number }>();
const appHeldInputReceivedAt = new WeakMap<object, number>();
const assertFreshMacAppKeyDown = (message: WebRtcInputMessage): void => {
  const receivedAt = appHeldInputReceivedAt.get(message);
  if (receivedAt === undefined || Date.now() - receivedAt >= 750) throw new Error('App held-key input expired in the native queue');
};
const validateAppHeldInput = (employeeId: string | null | undefined, sessionId: string, message: WebRtcInputMessage): void => {
  if (message.type !== 'key' || message.keyHoldId === undefined && message.keyHoldRenew === undefined && !['down', 'up'].includes(message.keyEvent ?? 'press')) return;
  const owner = macAppInputOwner(employeeId, sessionId, message.target);
  const fields = ['type', 'target', 'key', 'keyEvent', 'keyHoldId', 'keyHoldRenew', 'modifiers', 'repeat', 'seq', 'sentAt', 'clientSentAtEpochMs', 'inputDebugId', 'employeeId'];
  const targetFields = ['streamType', 'appId', 'windowId', 'chatSessionId', 'streamId', 'webrtcSessionId', 'deviceId'];
  if (process.platform !== 'darwin' || message.target.streamType !== 'app' || !owner ||
      Object.keys(message).some(field => !fields.includes(field)) || Object.keys(message.target).some(field => !targetFields.includes(field)) ||
      typeof message.key !== 'string' || !/^[a-z0-9]{1,24}$/i.test(message.key) ||
      typeof message.keyHoldId !== 'string' || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(message.keyHoldId) ||
      !['down', 'up'].includes(message.keyEvent ?? '') || message.repeat !== undefined && message.repeat !== 1 ||
      message.keyHoldRenew !== undefined && (message.keyHoldRenew !== true || message.keyEvent !== 'down') ||
      Object.values(message.target).some(value => typeof value !== 'string' || value.length > 256) ||
      message.modifiers && Object.entries(message.modifiers).some(([key, value]) => !['shift', 'control', 'option', 'command'].includes(key) || typeof value !== 'boolean') ||
      JSON.stringify(message).length > 4096) throw new Error('Invalid bounded app held-key input');
  const now = Date.now();
  if (!appHeldInputReceivedAt.has(message)) appHeldInputReceivedAt.set(message, now);
  for (const [key, rate] of appHeldInputRates) if (now - rate.seen > 10_000) appHeldInputRates.delete(key);
  let rate = appHeldInputRates.get(owner);
  if (!rate) {
    if (appHeldInputRates.size >= 128) throw new Error('Too many app held-key viewers');
    rate = { start: now, count: 0, seen: now }; appHeldInputRates.set(owner, rate);
  }
  if (now - rate.start >= 1000) { rate.start = now; rate.count = 0; }
  rate.seen = now;
  if (++rate.count > 256) throw new Error('App held-key input rate exceeded');
};

const UNORDERED_WEBRTC_INPUT_TYPES = new Set<WebRtcInputMessage['type']>([
  'move',
  'mouseDrag',
  'scroll',
]);

type UnorderedInputCoalesceLane = {
  inFlight: boolean;
  pending: {
    employeeId: string | null | undefined;
    sessionId: string;
    message: WebRtcInputMessage;
  } | null;
  tail: Promise<void>;
};

const unorderedInputCoalesceLanes = new Map<string, UnorderedInputCoalesceLane>();

const getOrderedInputDispatchKey = (sessionId: string, target: WebRtcInputTarget): string => {
  const chatSessionId = target.chatSessionId?.trim() || sessionId.trim();
  const streamId = target.streamId?.trim();
  if (streamId) {
    // The viewer session is a replaceable transport connection. Native input
    // must retain one ordered lane for the logical stream across reconnects;
    // otherwise a newer viewer can overtake work already accepted from its
    // predecessor.
    return `${chatSessionId}\u0000${streamId}`;
  }

  // Legacy/local callers may not carry a stream id yet. Keep their queue
  // scoped to the narrowest explicit target instead of serializing the whole
  // chat globally.
  return [
    chatSessionId,
    target.streamType,
    typeof target.displayId === 'number' ? String(target.displayId) : '',
    target.appId?.trim() ?? '',
    target.windowId?.trim() ?? '',
    typeof target.tabId === 'number' ? String(target.tabId) : '',
  ].join('\u0000');
};

const getUnorderedInputCoalesceKey = (sessionId: string, message: WebRtcInputMessage): string =>
  `${getOrderedInputDispatchKey(sessionId, message.target)}\u0000${message.type}`;

const enqueueUnorderedWebRtcInput = (
  employeeId: string | null | undefined,
  sessionId: string,
  message: WebRtcInputMessage
): Promise<void> => {
  const key = getUnorderedInputCoalesceKey(sessionId, message);
  const existing = unorderedInputCoalesceLanes.get(key);
  const lane = existing ?? { inFlight: false, pending: null, tail: Promise.resolve() };
  if (!existing) {
    unorderedInputCoalesceLanes.set(key, lane);
  }
  if (lane.inFlight) {
    lane.pending = { employeeId, sessionId, message };
    return lane.tail;
  }
  lane.inFlight = true;
  const dispatch = dispatchWebRtcInputOnce(employeeId, sessionId, message);
  const tail = dispatch
    .catch(() => {
      // Keep the coalesced tail fulfilled while returning the original rejection.
    })
    .then(() => {
      lane.inFlight = false;
      const pending = lane.pending;
      lane.pending = null;
      if (!pending) {
        if (unorderedInputCoalesceLanes.get(key) === lane) {
          unorderedInputCoalesceLanes.delete(key);
        }
        return;
      }
      return enqueueUnorderedWebRtcInput(pending.employeeId, pending.sessionId, pending.message);
    });
  lane.tail = tail;
  return dispatch;
};

const dispatchWebRtcInputSerialized = (
  employeeId: string | null | undefined,
  sessionId: string,
  message: WebRtcInputMessage
): Promise<void> => {
  const serializedDesktopMotion = message.target.streamType === 'desktop' &&
    !message.target.registeredDeviceId && (message.type === 'move' || message.type === 'mouseDrag');
  if (!serializedDesktopMotion && UNORDERED_WEBRTC_INPUT_TYPES.has(message.type)) {
    return enqueueUnorderedWebRtcInput(employeeId, sessionId, message);
  }

  // Pointer and keyboard events share one reliable lane per stream. A viewer commonly sends
  // click -> type or drag -> type without waiting for native execution; separate lanes allowed
  // the keyboard work to overtake the focus-changing pointer action on Windows.
  const queueKey = getOrderedInputDispatchKey(sessionId, message.target);
  const existingQueue = orderedInputDispatchQueues.get(queueKey);
  const queue = existingQueue ?? { tail: Promise.resolve(), pendingCount: 0, queuedMotion: null };
  if (!existingQueue) {
    orderedInputDispatchQueues.set(queueKey, queue);
  }
  const motion = process.platform === 'win32' && serializedDesktopMotion ? message : null;
  const queuedMotion = queue.queuedMotion;
  if (motion && queuedMotion && queuedMotion.employeeId === employeeId &&
      queuedMotion.message.type === motion.type &&
      queuedMotion.message.target.webrtcSessionId === motion.target.webrtcSessionId &&
      queuedMotion.message.target.displayId === motion.target.displayId) {
    // Replace only the last queued sample, within the same viewer and gesture
    // segment. A click, key, or button release closes that segment.
    const previousSeq = (queuedMotion.message as { seq?: number }).seq;
    const nextSeq = (motion as { seq?: number }).seq;
    if (previousSeq === undefined || nextSeq === undefined || nextSeq > previousSeq) {
      queuedMotion.message = motion;
    }
    return queuedMotion.completion;
  }
  if (
    queue.pendingCount >= ORDERED_INPUT_DISPATCH_MAX_PENDING &&
    (message.type === 'key' && message.keyHoldId !== undefined || !NEVER_DROP_ORDERED_WEBRTC_INPUT_TYPES.has(message.type))
  ) {
    return Promise.reject(
      new Error(
        `Reliable WebRTC input queue reached its ${ORDERED_INPUT_DISPATCH_MAX_PENDING}-item bound`
      )
    );
  }

  queue.pendingCount += 1;
  const motionSlot = motion ? { employeeId, message: motion, completion: queue.tail } : null;
  queue.queuedMotion = motionSlot;
  const dispatch = queue.tail.then(() => {
    if (motionSlot && queue.queuedMotion === motionSlot) {
      queue.queuedMotion = null;
    }
    return dispatchWebRtcInputOnce(employeeId, sessionId, motionSlot?.message ?? message);
  });
  const queueTail = dispatch.catch(() => {
    // A failed action must not poison later input for this target.
  });
  queue.tail = queueTail;

  const completion = dispatch.finally(() => {
    queue.pendingCount = Math.max(0, queue.pendingCount - 1);
    if (queue.pendingCount === 0 && queue.tail === queueTail) {
      orderedInputDispatchQueues.delete(queueKey);
    }
  });
  if (motionSlot) {
    motionSlot.completion = completion;
  }
  return completion;
};

const getInputDispatchDedupKey = (
  sessionId: string,
  message: WebRtcInputMessage
): string | null => {
  const debugMessage = message as WebRtcInputMessage & { inputDebugId?: unknown };
  const inputDebugId =
    typeof debugMessage.inputDebugId === 'string' ? debugMessage.inputDebugId.trim() : '';
  if (!inputDebugId) {
    return null;
  }
  return [
    sessionId.trim(),
    message.target.chatSessionId?.trim() ?? '',
    message.target.streamId?.trim() ?? '',
    message.target.webrtcSessionId?.trim() ?? '',
    inputDebugId,
  ].join('\u0000');
};

const pruneRecentInputDispatches = (now: number): void => {
  for (const [key, entry] of recentInputDispatches) {
    if (entry.completedAt != null && now - entry.completedAt > INPUT_DEBUG_ID_DEDUP_TTL_MS) {
      recentInputDispatches.delete(key);
    }
  }
  if (recentInputDispatches.size <= INPUT_DEBUG_ID_DEDUP_MAX_ENTRIES) {
    return;
  }
  for (const [key, entry] of recentInputDispatches) {
    if (entry.completedAt != null) {
      recentInputDispatches.delete(key);
      if (recentInputDispatches.size <= INPUT_DEBUG_ID_DEDUP_MAX_ENTRIES) {
        return;
      }
    }
  }
};

// Internal callbacks are never read from the wire message. Keep their lifetime through queue completion.
const fileDropExecutionGuards = new WeakMap<WebRtcInputMessage, () => void>();
export const dispatchWebRtcInput = (
  employeeId: string | null | undefined, sessionId: string, message: WebRtcInputMessage,
  assertFileTransferCurrent?: () => void
): Promise<void> => {
  if (!assertFileTransferCurrent) return dispatchWebRtcInputAdmitted(employeeId, sessionId, message);
  if (message.type !== 'fileDrop' || fileDropExecutionGuards.has(message))
    return Promise.reject(new Error('Invalid internal file transfer admission'));
  fileDropExecutionGuards.set(message, assertFileTransferCurrent);
  return dispatchWebRtcInputAdmitted(employeeId, sessionId, message).finally(() => {
    fileDropExecutionGuards.delete(message);
  });
};

const dispatchWebRtcInputAdmitted = (
  employeeId: string | null | undefined,
  sessionId: string,
  message: WebRtcInputMessage
): Promise<void> => {
  try { validateAppHeldInput(employeeId, sessionId, message); }
  catch (error) { return Promise.reject(error); }
  // Sample on arrival so time spent in this queue still counts as delay.
  getWebRtcInputAgeMs(message);
  const dedupKey = getInputDispatchDedupKey(sessionId, message);
  if (!dedupKey) {
    return dispatchWebRtcInputSerialized(employeeId, sessionId, message);
  }

  const now = Date.now();
  pruneRecentInputDispatches(now);
  const existing = recentInputDispatches.get(dedupKey);
  if (
    existing &&
    (existing.completedAt == null || now - existing.completedAt <= INPUT_DEBUG_ID_DEDUP_TTL_MS)
  ) {
    return existing.promise;
  }

  const entry: { promise: Promise<void>; completedAt: number | null } = {
    promise: Promise.resolve(),
    completedAt: null,
  };
  entry.promise = dispatchWebRtcInputSerialized(employeeId, sessionId, message).then(
    () => {
      entry.completedAt = Date.now();
    },
    error => {
      // A native timeout may follow a completed mutation. Preserve its failed
      // receipt so HTTP fallback cannot replay this exact browser/device action.
      if (message.target.streamType === 'browser' || message.target.registeredDeviceId) entry.completedAt = Date.now();
      else if (recentInputDispatches.get(dedupKey) === entry) recentInputDispatches.delete(dedupKey);
      throw error;
    }
  );
  recentInputDispatches.set(dedupKey, entry);
  return entry.promise;
};

export const resetRemoteDesktopWebRtcInputDispatchForTests = (): void => {
  recentInputDispatches.clear();
  inputTargetCache.clear();
  orderedInputDispatchQueues.clear();
  unorderedInputCoalesceLanes.clear();
  pointerButtonLatches.clear();
  lastDesktopInterruptChordAt = 0;
};

const tryDispatchDirectWindowsDesktopWebRtcInput = async (
  sessionId: string,
  message: WebRtcInputMessage,
  options: { allowCriticalInput?: boolean } = {}
): Promise<boolean> => {
  if (
    !options.allowCriticalInput &&
    (message.type === 'click' ||
      message.type === 'mouseDown' ||
      message.type === 'mouseDrag' ||
      message.type === 'mouseUp' ||
      message.type === 'drag' ||
      message.type === 'type' ||
      message.type === 'key' ||
      message.type === 'clipboard' ||
      message.type === 'gesture' ||
      message.type === 'fileDrop')
  ) {
    return false;
  }

  const waitForCompletion = { waitForResponse: true } as const;

  if (message.type === 'move') {
    const point = await toScreenPoint(message.target, message, message.coordinateSystem);
    // Keep backpressure at the ordered queue, where pending motion can be
    // replaced, instead of buffering obsolete positions in the helper pipe.
    await dispatchWinWebRtcInput({ type: 'move', x: point.x, y: point.y });
    return true;
  }
  if (message.type === 'scroll') {
    const point =
      typeof message.x === 'number' && typeof message.y === 'number'
        ? await toScreenPoint(
            message.target,
            { x: message.x, y: message.y },
            message.coordinateSystem
          )
        : null;
    await dispatchWinWebRtcInput(
      {
        type: 'scroll',
        deltaX: message.deltaX ?? 0,
        deltaY: message.deltaY ?? 0,
        ...(point ? { x: point.x, y: point.y } : {}),
      },
      undefined,
      { waitForResponse: false }
    );
    return true;
  }
  if (message.type === 'click') {
    const point = await toScreenPoint(message.target, message, message.coordinateSystem);
    await dispatchWinWebRtcInput(
      {
        type: 'click',
        x: point.x,
        y: point.y,
        clickType:
          message.clickType === 'right'
            ? 'right'
            : message.clickType === 'double'
              ? 'double'
              : 'left',
      },
      undefined,
      waitForCompletion
    );
    validateDesktopInputSession(sessionId, message.target);
    return true;
  }
  if (message.type === 'mouseDown' || message.type === 'mouseDrag' || message.type === 'mouseUp') {
    const point = await toScreenPoint(message.target, message, message.coordinateSystem);
    await dispatchWinWebRtcInput(
      {
        type: message.type,
        x: point.x,
        y: point.y,
        clickType: message.clickType === 'right' ? 'right' : 'left',
      },
      undefined,
      waitForCompletion
    );
    if (message.type === 'mouseDown') {
      validateDesktopInputSession(sessionId, message.target);
    }
    return true;
  }
  if (message.type === 'drag') {
    const start = await toScreenPoint(
      message.target,
      { x: message.fromX, y: message.fromY },
      message.coordinateSystem
    );
    const end = await toScreenPoint(
      message.target,
      { x: message.toX, y: message.toY },
      message.coordinateSystem
    );
    await dispatchWinWebRtcInput(
      {
        type: 'drag',
        fromX: start.x,
        fromY: start.y,
        toX: end.x,
        toY: end.y,
      },
      undefined,
      waitForCompletion
    );
    return true;
  }
  if (message.type === 'type') {
    await dispatchWinWebRtcInput({ type: 'type', text: message.text }, undefined, waitForCompletion);
    return true;
  }
  if (message.type === 'key') {
    for (let index = 0; index < (message.repeat ?? 1); index += 1) {
      await dispatchWinWebRtcInput(
        {
          type: 'key',
          key: message.key,
          keyEvent: message.keyEvent ?? 'press',
          modifiers: normalizeWindowsWebRtcModifiers(message.modifiers),
        },
        undefined,
        waitForCompletion
      );
    }
    return true;
  }
  return false;
};

export const tryDispatchDirectDesktopWebRtcInput = async (
  sessionId: string,
  message: WebRtcInputMessage,
  options: { allowCriticalInput?: boolean } = {}
): Promise<boolean> => {
  if (message.target.streamType !== 'desktop' && message.target.streamType !== 'app') {
    return false;
  }
  if (process.platform === 'win32') {
    try {
      return await tryDispatchDirectWindowsDesktopWebRtcInput(sessionId, message, options);
    } catch (error) {
      console.warn(
        '[remote-desktop-webrtc-input] Windows native helper failed; falling back to standard automation',
        error
      );
      return false;
    }
  }
  if (process.platform !== 'darwin') {
    return false;
  }

  // Keep preflight callers from short-circuiting critical input before the
  // normal dispatch path can persist the user action.
  if (
    !options.allowCriticalInput &&
    (message.type === 'click' ||
      message.type === 'mouseDown' ||
      message.type === 'mouseDrag' ||
      message.type === 'mouseUp' ||
      message.type === 'drag' ||
      message.type === 'type' ||
      message.type === 'key' ||
      message.type === 'clipboard' ||
      message.type === 'gesture' ||
      message.type === 'fileDrop')
  ) {
    return false;
  }

  if (message.target.streamType === 'app') {
    const target = await resolveDesktopInputTarget(message.target);
    if (target.windowId === null || target.processId === null) {
      throw new Error('Isolated app input requires a live target process');
    }
    message.target.resolvedAppId = target.appId;
    message.target.resolvedWindowId = target.windowId;
    message.target.resolvedProcessId = target.processId;
    const coordinateSystem = 'coordinateSystem' in message ? message.coordinateSystem : undefined;
    const registeredWindow = message.target.registeredDeviceId
      ? { appId: target.appId, windowNumber: target.windowId }
      : undefined;
    const pointFor = async (point: { x: number; y: number }) =>
      toScreenPoint(message.target, point, coordinateSystem);

    switch (message.type) {
      case 'move': {
        const point = await pointFor(message);
        await dispatchMacWebRtcInput(
          { type: 'move', x: point.x, y: point.y, pid: target.processId },
          undefined,
          { waitForResponse: false }
        );
        return true;
      }
      case 'click': {
        const point = await pointFor(message);
        await dispatchMacWebRtcInput({
          type: 'click',
          x: point.x,
          y: point.y,
          clickType: message.clickType ?? 'left',
          pid: target.processId,
          windowNumber: target.windowId,
          ...registeredWindow,
        });
        return true;
      }
      case 'mouseDown':
      case 'mouseDrag':
      case 'mouseUp': {
        const point = await pointFor(message);
        await dispatchMacWebRtcInput(
          {
            type: message.type,
            x: point.x,
            y: point.y,
            clickType: message.clickType ?? 'left',
            pid: target.processId,
          },
          undefined,
          message.type === 'mouseDrag'
            ? MAC_POINTER_DRAG_DISPATCH_OPTIONS
            : MAC_POINTER_BUTTON_DISPATCH_OPTIONS
        );
        if (message.type === 'mouseDown') {
          validateDesktopInputSession(sessionId, message.target);
        }
        return true;
      }
      case 'drag': {
        const start = await pointFor({ x: message.fromX, y: message.fromY });
        const end = await pointFor({ x: message.toX, y: message.toY });
        await dispatchMacWebRtcInput({
          type: 'drag',
          fromX: start.x,
          fromY: start.y,
          toX: end.x,
          toY: end.y,
          pid: target.processId,
          ...registeredWindow,
        });
        return true;
      }
      case 'scroll': {
        const point =
          typeof message.x === 'number' && typeof message.y === 'number'
            ? await pointFor({ x: message.x, y: message.y })
            : null;
        await dispatchMacWebRtcInput(
          {
            type: 'scroll',
            deltaX: message.deltaX ?? 0,
            deltaY: message.deltaY ?? 0,
            ...(point ? { x: point.x, y: point.y } : {}),
            pid: target.processId,
            ...registeredWindow,
          },
          undefined,
          { waitForResponse: Boolean(registeredWindow) }
        );
        return true;
      }
      case 'type':
        await dispatchMacWebRtcInput(
          {
            type: 'type',
            text: message.text,
            pid: target.processId,
            windowNumber: target.windowId,
            ...registeredWindow,
            forceHid: true,
          },
          undefined,
          MAC_TYPE_DISPATCH_OPTIONS
        );
        return true;
      case 'key':
        for (let index = 0; index < (message.repeat ?? 1); index += 1) {
          const command = {
            type: 'key' as const,
            key: message.key,
            keyEvent: message.keyEvent ?? 'press',
            modifiers: message.modifiers,
            pid: target.processId,
            windowNumber: target.windowId,
            ...registeredWindow,
            forceHid: true,
          };
          await dispatchMacWebRtcInput(command, undefined, MAC_KEY_DISPATCH_OPTIONS);
        }
        return true;
      case 'clipboard':
        await writeRemoteClipboardText(message.text);
        return true;
      case 'focus':
        return true;
      case 'fileDrop': {
        const destPath = await writeDroppedFileToTransferDirectory(message);
        if (await writeRemoteClipboardFile(destPath)) {
          await dispatchMacWebRtcInput(
            {
              type: 'key',
              key: 'v',
              keyEvent: 'press',
              modifiers: { command: true },
              pid: target.processId,
              windowNumber: target.windowId,
              forceHid: true,
            },
            undefined,
            MAC_KEY_DISPATCH_OPTIONS
          );
        } else {
          await dispatchMacWebRtcInput(
            {
              type: 'type',
              text: quoteDroppedPath(destPath),
              pid: target.processId,
              windowNumber: target.windowId,
              forceHid: true,
            },
            undefined,
            MAC_TYPE_DISPATCH_OPTIONS
          );
        }
        return true;
      }
      case 'gesture':
        throw new Error(`Isolated app input does not support ${message.type}`);
    }
  }

  if (message.type === 'move') {
    const point = await toScreenPoint(message.target, message, message.coordinateSystem);
    // No per-move logging (hot path; see non-direct move path for rationale).
    await dispatchMacWebRtcInput({ type: 'move', x: point.x, y: point.y }, undefined, {
      waitForResponse: false,
    });
    return true;
  }

  if (message.type === 'scroll') {
    const point =
      typeof message.x === 'number' && typeof message.y === 'number'
        ? await toScreenPoint(
            message.target,
            { x: message.x, y: message.y },
            message.coordinateSystem
          )
        : null;
    await dispatchMacWebRtcInput(
      {
        type: 'scroll',
        deltaX: message.deltaX ?? 0,
        deltaY: message.deltaY ?? 0,
        ...(point ? { x: point.x, y: point.y } : {}),
      },
      undefined,
      { waitForResponse: false }
    );
    return true;
  }

  if (message.type === 'gesture') {
    try {
      const point =
        typeof message.x === 'number' && typeof message.y === 'number'
          ? await toScreenPoint(
              message.target,
              { x: message.x, y: message.y },
              message.coordinateSystem
            )
          : null;
      await dispatchMacWebRtcInput({
        type: 'gesture',
        gestureType: message.gestureType,
        ...(point ? { x: point.x, y: point.y } : {}),
      });
      return true;
    } catch (error) {
      console.warn(
        '[remote-desktop-webrtc-input] direct desktop gesture failed; falling back to standard automation',
        error
      );
      return false;
    }
  }

  if (message.type === 'click') {
    const point = await toScreenPoint(message.target, message, message.coordinateSystem);
    // Full-desktop control owns the global OS input seat. The click changes OS
    // focus; it must never be constrained to a window/PID discovered from the
    // coordinate (menu bar, Dock, desktop, and transient system UI have no
    // application window at the clicked point).
    if (shouldLogWebRtcInputDebug()) {
      console.log('[remote-desktop-webrtc-input] direct desktop click', {
        sessionId,
        target: message.target,
        input: { x: message.x, y: message.y, clickType: message.clickType ?? 'left' },
        resolvedPoint: point,
      });
    }
    try {
      await dispatchMacWebRtcInput({
        type: 'click',
        x: point.x,
        y: point.y,
        clickType: message.clickType ?? 'left',
        forceHid: true,
      });
      validateDesktopInputSession(sessionId, message.target);
      return true;
    } catch (error) {
      console.warn(
        '[remote-desktop-webrtc-input] direct desktop click failed; falling back to standard automation',
        error
      );
      return false;
    }
  }

  if (message.type === 'mouseDown' || message.type === 'mouseDrag' || message.type === 'mouseUp') {
    const point = await toScreenPoint(message.target, message, message.coordinateSystem);
    if (shouldLogWebRtcInputDebug()) {
      console.log(`[remote-desktop-webrtc-input] direct desktop ${message.type}`, {
        sessionId,
        target: message.target,
        input: { x: message.x, y: message.y, clickType: message.clickType ?? 'left' },
        resolvedPoint: point,
      });
    }
    try {
      await dispatchMacWebRtcInput(
        {
          type: message.type,
          x: point.x,
          y: point.y,
          clickType: message.clickType ?? 'left',
        },
        undefined,
        message.type === 'mouseDrag'
          ? MAC_POINTER_DRAG_DISPATCH_OPTIONS
          : MAC_POINTER_BUTTON_DISPATCH_OPTIONS
      );
      if (message.type === 'mouseDown') {
        validateDesktopInputSession(sessionId, message.target);
      }
      return true;
    } catch (error) {
      console.warn(
        `[remote-desktop-webrtc-input] direct desktop ${message.type} failed; falling back to standard automation`,
        error
      );
      return false;
    }
  }

  if (message.type === 'drag') {
    const startPoint = await toScreenPoint(
      message.target,
      { x: message.fromX, y: message.fromY },
      message.coordinateSystem
    );
    const endPoint = await toScreenPoint(
      message.target,
      { x: message.toX, y: message.toY },
      message.coordinateSystem
    );
    if (shouldLogWebRtcInputDebug()) {
      console.log('[remote-desktop-webrtc-input] direct desktop drag', {
        sessionId,
        target: message.target,
        input: {
          fromX: message.fromX,
          fromY: message.fromY,
          toX: message.toX,
          toY: message.toY,
        },
        resolvedStartPoint: startPoint,
        resolvedEndPoint: endPoint,
      });
    }
    try {
      await dispatchMacWebRtcInput({
        type: 'drag',
        fromX: startPoint.x,
        fromY: startPoint.y,
        toX: endPoint.x,
        toY: endPoint.y,
      });
      return true;
    } catch (error) {
      console.warn(
        '[remote-desktop-webrtc-input] direct desktop drag failed; falling back to standard automation',
        error
      );
      return false;
    }
  }

  if (message.type === 'type') {
    try {
      validateDesktopInputSession(sessionId, message.target);
      await dispatchMacWebRtcInput(
        {
          type: 'type',
          text: message.text,
          forceHid: true,
          globalSeatAuthorized: true,
        },
        undefined,
        MAC_TYPE_DISPATCH_OPTIONS
      );
      return true;
    } catch (error) {
      console.warn('[remote-desktop-webrtc-input] targeted desktop type failed', error);
      throw error;
    }
  }

  if (message.type === 'clipboard') {
    try {
      await writeRemoteClipboardText(message.text);
      return true;
    } catch (error) {
      console.warn(
        '[remote-desktop-webrtc-input] direct desktop clipboard failed; falling back to standard automation',
        error
      );
      return false;
    }
  }

  if (message.type === 'key') {
    try {
      validateDesktopInputSession(sessionId, message.target);
      for (let index = 0; index < (message.repeat ?? 1); index += 1) {
        const command = {
          type: 'key' as const,
          key: message.key,
          keyEvent: message.keyEvent ?? 'press',
          modifiers: message.modifiers,
          forceHid: true,
          globalSeatAuthorized: true,
        };
        await dispatchMacWebRtcInput(command, undefined, MAC_KEY_DISPATCH_OPTIONS);
      }
      return true;
    } catch (error) {
      console.warn('[remote-desktop-webrtc-input] targeted desktop key failed', error);
      throw error;
    }
  }

  return false;
};
