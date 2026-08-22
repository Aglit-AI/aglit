import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawn } from 'child_process';
import { container } from 'tsyringe';

import { BrowserService } from '../browser/browser-automation-service';
import { DesktopService } from '../desktop-automation-service';
import { PathManager } from '../../../utils/path-manager';
import { dispatchMacWebRtcInput } from './macos-webrtc-input-worker';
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
    agentId: string;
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
const AGLIT_DESKTOP_APP_ID = 'ai.aglit.desktop';

// Helper stdin is already ordered. Waiting for each key ACK serializes every
// keystroke behind a helper round-trip and makes rapid input feel broken.
const MAC_KEY_DISPATCH_OPTIONS = { waitForResponse: false } as const;
// Same for mouse buttons: an ACK-waited mouseUp can land after later mouseDrag
// samples, which leaves the remote button held and makes click-and-hold overshoot.
const MAC_POINTER_BUTTON_DISPATCH_OPTIONS = { waitForResponse: false } as const;

type DesktopInputBinding = {
  appId: string;
  windowId: number;
  processId: number;
  ownerName: string;
};

const desktopInputBindings = new Map<string, DesktopInputBinding>();
const desktopInputBindingGenerations = new Map<string, number>();
const desktopInputBindingCaptures = new Map<string, Promise<void>>();
const desktopInputSeatAuthorizations = new Set<string>();
const DESKTOP_INPUT_BINDING_WARN_MS = 250;
const DESKTOP_INPUT_BINDING_WAIT_MS = 1_500;
const RELIABLE_WEBRTC_INPUT_MAX_AGE_MS = 3_000;
const recentInputDispatches = new Map<
  string,
  { promise: Promise<void>; completedAt: number | null }
>();
const orderedInputDispatchQueues = new Map<string, { tail: Promise<void>; pendingCount: number }>();
const ORDERED_INPUT_DISPATCH_MAX_PENDING = 64;
type PointerButtonLatch = {
  x: number;
  y: number;
  clickType: 'left' | 'right';
  coordinateSystem?: WebRtcInputCoordinateSystem;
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

export type WebRtcInputTarget = {
  streamType: 'desktop' | 'app' | 'browser';
  chatSessionId: string;
  streamId: string;
  webrtcSessionId: string;
  appId?: string;
  windowId?: string;
  tabId?: number;
  displayId?: number;
  resolvedAppId?: string;
  resolvedWindowId?: number;
  resolvedProcessId?: number;
};

const getDesktopInputBindingKey = (sessionId: string, target: WebRtcInputTarget): string => {
  const chatSessionId = target.chatSessionId?.trim();
  const streamId = target.streamId?.trim();
  const webrtcSessionId = target.webrtcSessionId?.trim();
  if (!chatSessionId || !streamId || !webrtcSessionId) {
    throw new Error('WebRTC input requires explicit chatSessionId, streamId, and webrtcSessionId');
  }
  if (chatSessionId !== sessionId.trim()) {
    throw new Error('WebRTC input chatSessionId does not match the dispatch session');
  }
  // Window/PID binding stays tied to the live WebRTC transport session so a
  // replacement viewer cannot inherit another controller's exact window.
  return `${chatSessionId}\u0000${streamId}\u0000${webrtcSessionId}`;
};

const getDesktopInputSeatKey = (sessionId: string, target: WebRtcInputTarget): string => {
  const chatSessionId = target.chatSessionId?.trim();
  const streamId = target.streamId?.trim();
  if (!chatSessionId || !streamId) {
    throw new Error('WebRTC input requires explicit chatSessionId and streamId');
  }
  if (chatSessionId !== sessionId.trim()) {
    throw new Error('WebRTC input chatSessionId does not match the dispatch session');
  }
  // Keyboard seat is the chat stream, not the transport session. Video reconnects
  // mint a new webrtcSessionId; requiring another click made typing die while the
  // desktop picture came back.
  return `${chatSessionId}\u0000${streamId}`;
};

const authorizeDesktopInputSeat = (sessionId: string, target: WebRtcInputTarget): void => {
  desktopInputSeatAuthorizations.add(getDesktopInputSeatKey(sessionId, target));
};

const isAglitDesktopWindow = (appId: string): boolean =>
  appId.trim().toLowerCase() === AGLIT_DESKTOP_APP_ID;

const invalidateDesktopInputBinding = (
  sessionId: string,
  target: WebRtcInputTarget
): { key: string; generation: number } => {
  const key = getDesktopInputBindingKey(sessionId, target);
  const generation = (desktopInputBindingGenerations.get(key) ?? 0) + 1;
  desktopInputBindingGenerations.set(key, generation);
  desktopInputBindings.delete(key);
  desktopInputBindingCaptures.delete(key);
  desktopInputSeatAuthorizations.delete(key);
  return { key, generation };
};

const requireDesktopInputSeatAuthorization = (
  sessionId: string,
  target: WebRtcInputTarget
): void => {
  const key = getDesktopInputSeatKey(sessionId, target);
  if (!desktopInputSeatAuthorizations.has(key)) {
    throw new Error('Desktop keyboard input requires a click from this stream session');
  }
};

const startDesktopInputBindingCapture = (
  sessionId: string,
  target: WebRtcInputTarget,
  invalidation: { key: string; generation: number },
  clickedPoint: { x: number; y: number }
): void => {
  const startedAt = Date.now();
  const capture: Promise<void> = (async () => {
    // Resolve ownership from the click coordinate and the CGWindowList z-order,
    // not from whichever window happens to be frontmost while macOS is still
    // processing the click. The old frontmost lookup could bind typing to the
    // previously active window during an immediate click-then-type sequence.
    const windows = await getDesktopService().getWindows();
    const window = windows.find(candidate => {
      const processId = candidate.ownerProcessId;
      const bounds = candidate.bounds;
      return (
        typeof processId === 'number' &&
        processId > 0 &&
        !isAglitDesktopWindow(candidate.appId) &&
        !!bounds &&
        clickedPoint.x >= bounds.x &&
        clickedPoint.x < bounds.x + bounds.width &&
        clickedPoint.y >= bounds.y &&
        clickedPoint.y < bounds.y + bounds.height
      );
    });
    if (desktopInputBindingGenerations.get(invalidation.key) !== invalidation.generation) {
      return;
    }
    const processId = window?.ownerProcessId;
    if (!window || typeof processId !== 'number' || processId <= 0) {
      throw new Error(
        `No exact input window exists at ${Math.round(clickedPoint.x)},${Math.round(clickedPoint.y)}`
      );
    }
    desktopInputBindings.set(invalidation.key, {
      appId: window.appId,
      windowId: window.id,
      processId,
      ownerName: window.ownerName || window.appId,
    });
    target.resolvedAppId = window.appId;
    target.resolvedWindowId = window.id;
    target.resolvedProcessId = processId;
  })()
    .catch(error => {
      console.warn('[remote-desktop-webrtc-input] could not bind clicked desktop window', {
        sessionId,
        target,
        generation: invalidation.generation,
        elapsedMs: Date.now() - startedAt,
        error,
      });
    })
    .finally(() => {
      if (desktopInputBindingCaptures.get(invalidation.key) === capture) {
        desktopInputBindingCaptures.delete(invalidation.key);
      }
      const elapsedMs = Date.now() - startedAt;
      if (elapsedMs >= DESKTOP_INPUT_BINDING_WARN_MS) {
        console.warn('[remote-desktop-webrtc-input] slow desktop input binding capture', {
          sessionId,
          target,
          generation: invalidation.generation,
          elapsedMs,
          bound: desktopInputBindings.has(invalidation.key),
        });
      }
    });
  desktopInputBindingCaptures.set(invalidation.key, capture);
};

const resolveDesktopInputBinding = async (
  sessionId: string,
  target: WebRtcInputTarget
): Promise<DesktopInputBinding> => {
  const key = getDesktopInputBindingKey(sessionId, target);
  let binding = desktopInputBindings.get(key);
  const pendingCapture = desktopInputBindingCaptures.get(key);
  if (!binding && pendingCapture) {
    await Promise.race([
      pendingCapture,
      new Promise<void>(resolve => {
        const timer = setTimeout(resolve, DESKTOP_INPUT_BINDING_WAIT_MS);
        timer.unref?.();
      }),
    ]);
    binding = desktopInputBindings.get(key);
  }
  if (!binding) {
    throw new Error('Desktop keyboard input requires a window selected by this stream session');
  }
  // The click which created this binding already resolved and validated the
  // explicit chat/stream/WebRTC target. Keep subsequent keyboard packets pinned
  // to that PID instead of enumerating every desktop window for each small type
  // batch. Posting directly to the captured PID also prevents a transient
  // frontmost-window change from redirecting input to another application.
  target.resolvedAppId = binding.appId;
  target.resolvedWindowId = binding.windowId;
  target.resolvedProcessId = binding.processId;
  return binding;
};

export type WebRtcInputCoordinateSystem = 'viewport' | 'window' | 'display' | 'screen';

export type WebRtcInputMessage =
  | {
      type: 'focus';
      target: WebRtcInputTarget;
    }
  | {
      type: 'move';
      target: WebRtcInputTarget;
      x: number;
      y: number;
      coordinateSystem?: WebRtcInputCoordinateSystem;
    }
  | {
      type: 'mouseDown';
      target: WebRtcInputTarget;
      x: number;
      y: number;
      clickType?: 'left' | 'right';
      coordinateSystem?: WebRtcInputCoordinateSystem;
    }
  | {
      type: 'mouseUp';
      target: WebRtcInputTarget;
      x: number;
      y: number;
      clickType?: 'left' | 'right';
      coordinateSystem?: WebRtcInputCoordinateSystem;
    }
  | {
      type: 'mouseDrag';
      target: WebRtcInputTarget;
      x: number;
      y: number;
      clickType?: 'left' | 'right';
      coordinateSystem?: WebRtcInputCoordinateSystem;
    }
  | {
      type: 'click';
      target: WebRtcInputTarget;
      x: number;
      y: number;
      clickType?: 'left' | 'right' | 'double';
      coordinateSystem?: WebRtcInputCoordinateSystem;
    }
  | {
      type: 'drag';
      target: WebRtcInputTarget;
      fromX: number;
      fromY: number;
      toX: number;
      toY: number;
      coordinateSystem?: WebRtcInputCoordinateSystem;
    }
  | {
      type: 'scroll';
      target: WebRtcInputTarget;
      deltaX?: number;
      deltaY?: number;
      x?: number;
      y?: number;
      coordinateSystem?: WebRtcInputCoordinateSystem;
    }
  | {
      type: 'gesture';
      target: WebRtcInputTarget;
      gestureType: 'touchpad_expand' | 'show_desktop';
      x?: number;
      y?: number;
      coordinateSystem?: WebRtcInputCoordinateSystem;
    }
  | {
      type: 'type';
      target: WebRtcInputTarget;
      text: string;
      sensitive?: boolean;
    }
  | {
      type: 'clipboard';
      target: WebRtcInputTarget;
      text: string;
      sensitive?: boolean;
    }
  | {
      type: 'key';
      target: WebRtcInputTarget;
      key: string;
      repeat?: number;
      keyEvent?: 'press' | 'down' | 'up';
      modifiers?: {
        shift?: boolean;
        control?: boolean;
        option?: boolean;
        command?: boolean;
      };
    }
  | {
      type: 'fileDrop';
      target: WebRtcInputTarget;
      name: string;
      mimeType?: string;
      size?: number;
      dataBase64?: string;
      x?: number;
      y?: number;
      coordinateSystem?: WebRtcInputCoordinateSystem;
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
  return sentAt === null ? null : Math.max(0, timestamp - sentAt);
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
const getBrowserService = () => container.resolve(BrowserService);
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
  message.type !== 'move';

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
          { sessionId: batch.sessionId, agentId: batch.agentId, error }
        );
      }
    }

    const existingActions = Array.isArray(parsed.actions) ? parsed.actions : [];
    const actions = [...existingActions, ...entries].slice(-USER_ACTION_MAX_PERSISTED_ENTRIES);
    const payload = {
      sessionId: batch.sessionId,
      agentId: batch.agentId,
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
  agentId: string | null | undefined,
  sessionId: string,
  message: WebRtcInputMessage,
  options: { directDesktop: boolean }
): void => {
  const normalizedAgentId = typeof agentId === 'string' ? agentId.trim() : '';
  if (!normalizedAgentId || !shouldPersistWebRtcUserAction(message)) {
    return;
  }

  const sessionPath = path.join(PathManager.getUserDataPath(), 'sessions', sessionId);
  const userActionsPath = path.join(sessionPath, 'user-actions.json');
  const entry = buildPersistedWebRtcUserAction(message, options);

  const batch = pendingUserActionBatches.get(userActionsPath) ?? {
    sessionId,
    agentId: normalizedAgentId,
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
        agentId: normalizedAgentId,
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
          agentId: normalizedAgentId,
          error,
        });
      });
    }, USER_ACTION_FLUSH_DEBOUNCE_MS);
  }
};

const persistWebRtcUserActionBestEffort = (
  agentId: string | null | undefined,
  sessionId: string,
  message: WebRtcInputMessage,
  options: { directDesktop: boolean }
): void => {
  try {
    queueWebRtcUserAction(agentId, sessionId, message, options);
  } catch (error) {
    console.warn('[remote-desktop-webrtc-input] Failed to persist user action', {
      sessionId,
      agentId,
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

const resolveDesktopInputTarget = async (target: WebRtcInputTarget) => {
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
  message: Extract<WebRtcInputMessage, { type: 'fileDrop' }>
): Promise<string> => {
  const transfersDir = path.join(os.homedir(), 'Desktop', 'Aglit-Transfers');
  await fs.promises.mkdir(transfersDir, { recursive: true });

  const safeName = (message.name || 'dropped-file').replace(/[\\/:*?"<>|]/g, '_');
  const destPath = path.join(transfersDir, safeName);

  if (message.dataBase64) {
    const buffer = Buffer.from(message.dataBase64, 'base64');
    await fs.promises.writeFile(destPath, buffer);
  }

  return destPath;
};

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

const buildBrowserFileDropScript = (
  message: Extract<WebRtcInputMessage, { type: 'fileDrop' }>
): string => {
  const payload = {
    name: message.name || 'dropped-file',
    mimeType: message.mimeType || 'application/octet-stream',
    dataBase64: message.dataBase64 || '',
    x: typeof message.x === 'number' ? Math.round(message.x) : null,
    y: typeof message.y === 'number' ? Math.round(message.y) : null,
  };

  return `
const payload = ${JSON.stringify(payload)};
const decodeBase64 = value => {
  const binary = atob(value || '');
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
};
const file = new File([decodeBase64(payload.dataBase64)], payload.name, {
  type: payload.mimeType || 'application/octet-stream',
});
const dataTransfer = new DataTransfer();
dataTransfer.items.add(file);
const x = Number.isFinite(payload.x) ? payload.x : Math.floor(window.innerWidth / 2);
const y = Number.isFinite(payload.y) ? payload.y : Math.floor(window.innerHeight / 2);
const pointTarget = document.elementFromPoint(x, y) || document.body || document.documentElement;
const fileInput =
  pointTarget?.matches?.('input[type="file"]')
    ? pointTarget
    : pointTarget?.closest?.('label,[data-testid],[role="button"],form,body')
        ?.querySelector?.('input[type="file"]:not([disabled])') ||
      document.querySelector('input[type="file"]:not([disabled])');
if (fileInput) {
  fileInput.files = dataTransfer.files;
  fileInput.dispatchEvent(new Event('input', { bubbles: true }));
  fileInput.dispatchEvent(new Event('change', { bubbles: true }));
  return { ok: true, mode: 'file-input', fileName: file.name };
}
for (const type of ['dragenter', 'dragover', 'drop']) {
  const event = new DragEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX: x,
    clientY: y,
    dataTransfer,
  });
  pointTarget.dispatchEvent(event);
}
return { ok: true, mode: 'drop-event', fileName: file.name };
`;
};

const tryDispatchBrowserFileDrop = async (
  sessionId: string,
  message: Extract<WebRtcInputMessage, { type: 'fileDrop' }>
): Promise<boolean> => {
  if (!message.dataBase64) {
    return false;
  }
  const browserService = getBrowserService();
  const targetWindowId =
    typeof message.target.windowId === 'string' && message.target.windowId.trim().length > 0
      ? message.target.windowId.trim()
      : sessionId;
  const result = await browserService.executeJavaScript(
    targetWindowId,
    buildBrowserFileDropScript(message),
    {
      ...(typeof message.target.tabId === 'number' ? { tabId: message.target.tabId } : {}),
      timeoutMs: 15_000,
    }
  );
  if (!result.success) {
    console.warn('[remote-desktop-webrtc-input] browser fileDrop injection failed', {
      sessionId,
      windowId: targetWindowId,
      tabId: message.target.tabId,
      error: result.error,
    });
    return false;
  }
  return true;
};

const dispatchWebRtcInputOnceUnarbitrated = async (
  agentId: string | null | undefined,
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
  let dispatchMessage = message;
  if (message.type === 'mouseDrag' && !pointerButtonLatches.has(pointerButtonKey)) {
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
      };
    }
    return null;
  };

  try {
    const existingLatch = pointerButtonLatches.get(pointerButtonKey);
    const shouldReleaseAtLatch =
      existingLatch != null &&
      (dispatchMessage.type === 'move' || message.type === 'mouseDown' || message.type === 'click');
    if (shouldReleaseAtLatch && existingLatch) {
      // mouseUp was dropped, but the OS still has the button down. Finish the
      // old drag at its last known point, never at the new click/hover — that
      // would shrink a completed resize into the next click.
      await dispatchWebRtcInputOnceUnarbitratedBody(agentId, sessionId, {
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

    await dispatchWebRtcInputOnceUnarbitratedBody(agentId, sessionId, toDispatch);
  } finally {
    if (message.type === 'mouseUp' || message.type === 'click' || message.type === 'drag') {
      pointerButtonLatches.delete(pointerButtonKey);
    }
  }
};

const dispatchWebRtcInputOnceUnarbitratedBody = async (
  agentId: string | null | undefined,
  sessionId: string,
  message: WebRtcInputMessage
): Promise<void> => {
  if (message.type === 'key') {
    await paceDesktopInterruptChord(message);
  }
  if (
    await tryDispatchDirectDesktopWebRtcInput(sessionId, message, {
      allowCriticalInput: true,
    })
  ) {
    persistWebRtcUserActionBestEffort(agentId, sessionId, message, {
      directDesktop: true,
    });
    return;
  }

  if (message.target.streamType === 'browser') {
    const browserService = getBrowserService();
    if (!browserService.hasSession(sessionId)) {
      const normalizedAgentId = typeof agentId === 'string' ? agentId.trim() : '';
      if (!normalizedAgentId) {
        throw new Error('Browser WebRTC input requires a tracked session or agentId');
      }
      await browserService.ensureSessionForAgent({
        sessionId,
        agentId: normalizedAgentId,
        windowId: message.target.windowId ?? undefined,
        ...(typeof message.target.tabId === 'number' ? { tabId: message.target.tabId } : {}),
      });
    }

    if (message.type === 'move') {
      await browserService.mouseMove(sessionId, Math.round(message.x), Math.round(message.y));
      return;
    }
    if (message.type === 'mouseDown') {
      await browserService.mouseDown(sessionId, Math.round(message.x), Math.round(message.y));
      persistWebRtcUserActionBestEffort(agentId, sessionId, message, {
        directDesktop: false,
      });
      return;
    }
    if (message.type === 'mouseDrag') {
      await browserService.mouseMove(sessionId, Math.round(message.x), Math.round(message.y));
      return;
    }
    if (message.type === 'mouseUp') {
      await browserService.mouseUp(sessionId, Math.round(message.x), Math.round(message.y));
      persistWebRtcUserActionBestEffort(agentId, sessionId, message, {
        directDesktop: false,
      });
      return;
    }
    if (message.type === 'click') {
      await browserService.clickAtCoordinates(
        sessionId,
        Math.round(message.x),
        Math.round(message.y),
        {
          clickType: message.clickType ?? 'left',
          ...(typeof message.target.tabId === 'number' ? { tabId: message.target.tabId } : {}),
        }
      );
      persistWebRtcUserActionBestEffort(agentId, sessionId, message, {
        directDesktop: false,
      });
      return;
    }
    if (message.type === 'drag') {
      await browserService.mouseMove(
        sessionId,
        Math.round(message.fromX),
        Math.round(message.fromY)
      );
      await browserService.mouseDown(
        sessionId,
        Math.round(message.fromX),
        Math.round(message.fromY)
      );
      await browserService.mouseMove(sessionId, Math.round(message.toX), Math.round(message.toY));
      await browserService.mouseUp(sessionId, Math.round(message.toX), Math.round(message.toY));
      persistWebRtcUserActionBestEffort(agentId, sessionId, message, {
        directDesktop: false,
      });
      return;
    }
    if (message.type === 'scroll') {
      await browserService.scrollBy(
        sessionId,
        {
          deltaX: message.deltaX ?? 0,
          deltaY: message.deltaY ?? 0,
        },
        {
          ...(typeof message.target.tabId === 'number' ? { tabId: message.target.tabId } : {}),
          ...(typeof message.x === 'number' ? { x: Math.round(message.x) } : {}),
          ...(typeof message.y === 'number' ? { y: Math.round(message.y) } : {}),
        }
      );
      persistWebRtcUserActionBestEffort(agentId, sessionId, message, {
        directDesktop: false,
      });
      return;
    }
    if (message.type === 'type') {
      await browserService.typeWithSpecialKeys(sessionId, message.text, {
        ...(typeof message.target.tabId === 'number' ? { tabId: message.target.tabId } : {}),
      } as any);
      persistWebRtcUserActionBestEffort(agentId, sessionId, message, {
        directDesktop: false,
      });
      return;
    }
    if (message.type === 'key') {
      const repeat = message.repeat ?? 1;
      await browserService.typeWithSpecialKeys(sessionId, '', {
        specialKeys: Array.from({ length: repeat }, () => mapBrowserKey(message.key)),
        ...(typeof message.target.tabId === 'number' ? { tabId: message.target.tabId } : {}),
      } as any);
      persistWebRtcUserActionBestEffort(agentId, sessionId, message, {
        directDesktop: false,
      });
    }
    if (message.type === 'fileDrop') {
      await writeDroppedFileToTransferDirectory(message);
      if (!(await tryDispatchBrowserFileDrop(sessionId, message))) {
        console.warn(
          '[remote-desktop-webrtc-input] browser fileDrop fell back to transfer directory only',
          {
            sessionId,
            fileName: message.name,
          }
        );
      }
      persistWebRtcUserActionBestEffort(agentId, sessionId, message, {
        directDesktop: false,
      });
    }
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
    const bindingInvalidation =
      message.target.streamType === 'desktop' &&
      message.target.chatSessionId?.trim() &&
      message.target.streamId?.trim() &&
      message.target.webrtcSessionId?.trim()
        ? invalidateDesktopInputBinding(sessionId, message.target)
        : null;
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
    if (bindingInvalidation) {
      authorizeDesktopInputSeat(sessionId, message.target);
    }
    persistWebRtcUserActionBestEffort(agentId, sessionId, message, {
      directDesktop: false,
    });
    return;
  }

  if (message.type === 'mouseDown') {
    const point = await toScreenPoint(message.target, message, message.coordinateSystem);
    // Avoid hot-path logging for input dispatch.
    await desktopService.mouseDown(point.x, point.y, message.clickType ?? 'left');
    authorizeDesktopInputSeat(sessionId, message.target);
    persistWebRtcUserActionBestEffort(agentId, sessionId, message, {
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
    persistWebRtcUserActionBestEffort(agentId, sessionId, message, {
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
    persistWebRtcUserActionBestEffort(agentId, sessionId, message, {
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
      persistWebRtcUserActionBestEffort(agentId, sessionId, message, {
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
    persistWebRtcUserActionBestEffort(agentId, sessionId, message, {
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
    persistWebRtcUserActionBestEffort(agentId, sessionId, message, {
      directDesktop: false,
    });
    return;
  }

  if (message.type === 'fileDrop') {
    try {
      const destPath = await writeDroppedFileToTransferDirectory(message);

      if (typeof message.x === 'number' && typeof message.y === 'number') {
        const point = await toScreenPoint(
          message.target,
          { x: message.x, y: message.y },
          message.coordinateSystem
        );
        await desktopService.moveCursor(point.x, point.y);
      }

      const t = await resolveDesktopInputTarget(message.target);
      if (t.windowId !== null) {
        await desktopService.focusWindow(t.appId, t.windowId, t.ownerName);
      }

      const quoted = destPath.includes(' ') ? `"${destPath}"` : destPath;
      await desktopService.type(quoted);

      persistWebRtcUserActionBestEffort(agentId, sessionId, message, {
        directDesktop: false,
      });
    } catch (err) {
      console.warn('[remote-desktop-webrtc-input] fileDrop handling failed', err);
    }
    return;
  }

  if (message.type === 'type') {
    if (message.target.streamType === 'desktop') {
      requireDesktopInputSeatAuthorization(sessionId, message.target);
      if (process.platform === 'darwin') {
        await dispatchMacWebRtcInput({ type: 'type', text: message.text });
      } else {
        await desktopService.type(message.text);
      }
    } else {
      const target = await resolveDesktopInputTarget(message.target);
      if (target.windowId === null || target.processId === null) {
        throw new Error('Keyboard input requires an explicit live app window and process');
      }
      if (process.platform === 'darwin') {
        await dispatchMacWebRtcInput({ type: 'type', text: message.text, pid: target.processId });
      } else {
        await desktopService.focusWindow(target.appId, target.windowId, target.ownerName);
        await desktopService.type(message.text);
      }
    }
    persistWebRtcUserActionBestEffort(agentId, sessionId, message, {
      directDesktop: false,
    });
    return;
  }

  if (message.type === 'clipboard') {
    await writeRemoteClipboardText(message.text);
    persistWebRtcUserActionBestEffort(agentId, sessionId, message, {
      directDesktop: false,
    });
    return;
  }

  if (message.type === 'key') {
    const repeat = message.repeat ?? 1;
    if (message.target.streamType === 'desktop') {
      requireDesktopInputSeatAuthorization(sessionId, message.target);
      if (process.platform === 'darwin') {
        for (let index = 0; index < repeat; index += 1) {
          const key = message.key.trim().toLowerCase();
          await dispatchMacWebRtcInput(
            {
              type: 'key',
              key,
              keyEvent: message.keyEvent ?? 'press',
              modifiers: message.modifiers,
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
        await desktopService.focusWindow(target.appId, target.windowId, target.ownerName);
        for (let index = 0; index < repeat; index += 1) {
          await desktopService.sendKeyAction({
            keys: [message.key.trim().toLowerCase()],
            action: 'press',
            modifiers: message.modifiers,
          });
        }
      }
    }
    persistWebRtcUserActionBestEffort(agentId, sessionId, message, {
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

const dispatchWebRtcInputOnce = async (
  agentId: string | null | undefined,
  sessionId: string,
  message: WebRtcInputMessage
): Promise<void> => {
  if (
    message.target.streamType === 'desktop' &&
    GLOBAL_POINTER_ACTIONS.has(message.type as GlobalPointerAction)
  ) {
    return withGlobalPointerLease(message.target, message.type as GlobalPointerAction, () =>
      dispatchWebRtcInputOnceUnarbitrated(agentId, sessionId, message)
    );
  }
  return dispatchWebRtcInputOnceUnarbitrated(agentId, sessionId, message);
};

const UNORDERED_WEBRTC_INPUT_TYPES = new Set<WebRtcInputMessage['type']>([
  'move',
  'mouseDrag',
  'scroll',
]);

type UnorderedInputCoalesceLane = {
  inFlight: boolean;
  pending: {
    agentId: string | null | undefined;
    sessionId: string;
    message: WebRtcInputMessage;
  } | null;
  tail: Promise<void>;
};

const unorderedInputCoalesceLanes = new Map<string, UnorderedInputCoalesceLane>();

const getOrderedInputLane = (
  type: WebRtcInputMessage['type']
): 'keyboard' | 'pointer' | 'control' => {
  switch (type) {
    case 'key':
    case 'type':
    case 'clipboard':
      return 'keyboard';
    case 'mouseDown':
    case 'mouseDrag':
    case 'mouseUp':
    case 'click':
    case 'drag':
    case 'gesture':
    case 'fileDrop':
      return 'pointer';
    default:
      return 'control';
  }
};

const getOrderedInputDispatchKey = (sessionId: string, target: WebRtcInputTarget): string => {
  const chatSessionId = target.chatSessionId?.trim() || sessionId.trim();
  const streamId = target.streamId?.trim();
  if (streamId) {
    const webrtcSessionId = target.webrtcSessionId?.trim();
    // A replacement viewer is a new control generation. Never allow reliable
    // keyboard work queued by its predecessor to cross the reconnect boundary.
    return `${chatSessionId}\u0000${streamId}\u0000${webrtcSessionId}`;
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
  agentId: string | null | undefined,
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
    lane.pending = { agentId, sessionId, message };
    return lane.tail;
  }
  lane.inFlight = true;
  const dispatch = dispatchWebRtcInputOnce(agentId, sessionId, message);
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
      return enqueueUnorderedWebRtcInput(pending.agentId, pending.sessionId, pending.message);
    });
  lane.tail = tail;
  return dispatch;
};

const dispatchWebRtcInputSerialized = (
  agentId: string | null | undefined,
  sessionId: string,
  message: WebRtcInputMessage
): Promise<void> => {
  if (UNORDERED_WEBRTC_INPUT_TYPES.has(message.type)) {
    return enqueueUnorderedWebRtcInput(agentId, sessionId, message);
  }

  const queueKey = `${getOrderedInputDispatchKey(sessionId, message.target)}\u0000${getOrderedInputLane(message.type)}`;
  const existingQueue = orderedInputDispatchQueues.get(queueKey);
  const queue = existingQueue ?? { tail: Promise.resolve(), pendingCount: 0 };
  if (!existingQueue) {
    orderedInputDispatchQueues.set(queueKey, queue);
  }
  if (
    queue.pendingCount >= ORDERED_INPUT_DISPATCH_MAX_PENDING &&
    !NEVER_DROP_ORDERED_WEBRTC_INPUT_TYPES.has(message.type)
  ) {
    return Promise.reject(
      new Error(
        `Reliable WebRTC input queue reached its ${ORDERED_INPUT_DISPATCH_MAX_PENDING}-item bound`
      )
    );
  }

  queue.pendingCount += 1;
  const dispatch = queue.tail
    .catch(() => {
      // A failed action must not poison later input for this target.
    })
    .then(() => dispatchWebRtcInputOnce(agentId, sessionId, message));
  const queueTail = dispatch.catch(() => {
    // Keep the serialized tail fulfilled while returning the original rejection
    // to this caller below.
  });
  queue.tail = queueTail;

  return dispatch.finally(() => {
    queue.pendingCount = Math.max(0, queue.pendingCount - 1);
    if (queue.pendingCount === 0 && queue.tail === queueTail) {
      orderedInputDispatchQueues.delete(queueKey);
    }
  });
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

export const dispatchWebRtcInput = (
  agentId: string | null | undefined,
  sessionId: string,
  message: WebRtcInputMessage
): Promise<void> => {
  const dedupKey = getInputDispatchDedupKey(sessionId, message);
  if (!dedupKey) {
    return dispatchWebRtcInputSerialized(agentId, sessionId, message);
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
  entry.promise = dispatchWebRtcInputSerialized(agentId, sessionId, message).then(
    () => {
      entry.completedAt = Date.now();
    },
    error => {
      if (recentInputDispatches.get(dedupKey) === entry) {
        recentInputDispatches.delete(dedupKey);
      }
      throw error;
    }
  );
  recentInputDispatches.set(dedupKey, entry);
  return entry.promise;
};

export const resetRemoteDesktopWebRtcInputDispatchForTests = (): void => {
  desktopInputBindings.clear();
  desktopInputBindingGenerations.clear();
  desktopInputBindingCaptures.clear();
  desktopInputSeatAuthorizations.clear();
  recentInputDispatches.clear();
  orderedInputDispatchQueues.clear();
  unorderedInputCoalesceLanes.clear();
  pointerButtonLatches.clear();
  lastDesktopInterruptChordAt = 0;
};

export const tryDispatchDirectDesktopWebRtcInput = async (
  sessionId: string,
  message: WebRtcInputMessage,
  options: { allowCriticalInput?: boolean } = {}
): Promise<boolean> => {
  if (
    process.platform !== 'darwin' ||
    (message.target.streamType !== 'desktop' && message.target.streamType !== 'app')
  ) {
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
          MAC_POINTER_BUTTON_DISPATCH_OPTIONS
        );
        if (message.type === 'mouseDown') {
          authorizeDesktopInputSeat(sessionId, message.target);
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
          },
          undefined,
          { waitForResponse: false }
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
            forceHid: true,
          },
          undefined,
          // The helper consumes newline-delimited commands from one stdin stream, so write order
          // already preserves text/key sequencing. Do not hold the host input queue until the
          // helper echoes completion for every small browser-side text batch.
          { waitForResponse: false }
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
      case 'gesture':
      case 'fileDrop':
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
    // A click is the authorization boundary for keyboard ownership. Clear the
    // old PID before injection, then discover the new target outside the host's
    // ordered reliable-input queue. A generation check prevents an older slow
    // lookup from overwriting a newer click's binding. Legacy unscoped pointer
    // packets remain clickable but cannot authorize keyboard input.
    const bindingInvalidation =
      message.target.chatSessionId?.trim() &&
      message.target.streamId?.trim() &&
      message.target.webrtcSessionId?.trim()
        ? invalidateDesktopInputBinding(sessionId, message.target)
        : null;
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
      if (bindingInvalidation) {
        // Full-desktop WebRTC control follows the global macOS input seat: the click changes
        // focus and all subsequent keyboard input follows that focus in wire order. Keep the
        // exact-window capture only for targeted/fallback delivery; it is not the keyboard route.
        authorizeDesktopInputSeat(sessionId, message.target);
        startDesktopInputBindingCapture(sessionId, message.target, bindingInvalidation, point);
      }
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
        MAC_POINTER_BUTTON_DISPATCH_OPTIONS
      );
      if (message.type === 'mouseDown') {
        authorizeDesktopInputSeat(sessionId, message.target);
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
      requireDesktopInputSeatAuthorization(sessionId, message.target);
      await dispatchMacWebRtcInput(
        {
          type: 'type',
          text: message.text,
        },
        undefined,
        { waitForResponse: false }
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
      requireDesktopInputSeatAuthorization(sessionId, message.target);
      for (let index = 0; index < (message.repeat ?? 1); index += 1) {
        const command = {
          type: 'key' as const,
          key: message.key,
          keyEvent: message.keyEvent ?? 'press',
          modifiers: message.modifiers,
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
