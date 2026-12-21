import { useToast } from '../../../hooks/useToast';
import { hasOpenEscapeLayer } from '../../../hooks/useEscapeToClose';
import { WEBRTC_NORMALIZED_WINDOW_UNITS, type DeviceControlEvent, type RegisteredDeviceInputWarning, type WebRtcInputCoordinateSystem, type WebRtcInputTarget } from '@aglit-ai/types/device-control';
import { mobileNativeRuntimeBridge } from '../../../api/private-native-runtime';
import { recordNativeInputStage } from './nativeInputDiagnostics';
/* eslint-disable max-lines */
import type {
  KeyboardEvent as ReactKeyboardEvent,
  MouseEvent,
  PointerEvent,
  TouchEvent,
  WheelEvent,
} from 'react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { RuntimeApiEndpoint, type VisualFrame } from '@aglit-ai/types';

import { runtimeAPI } from '../../../api/runtime-api';
import { isCustomerHostGuestView } from '../../../api/customer-host-transport';
import { detectMobileEmbed } from '../../../utils/mobileEmbed';
import { type LiveStreamInteractionMode } from './live-stream-props';
import { getWebRtcErrorMessage, isTransientWebRtcFailure } from './webRtcLiveStreamShared';
import type { RemoteDesktopInputTransport } from './cloudflareRealtimeProtocol';
import { getVisualStreamType, supportsDeviceControlInput, useVisualStreamInteraction } from './useVisualStreamInteraction';
import {
  type MediaContentRect,
  getContainedMediaContentRect,
  getCoveredMediaContentRect,
  getMediaObjectPositionAlignment,
} from './mediaContentRect';
import { getTouchCentroid, getTouchDistance } from './visualStreamTouchUtils';
import {
  type ActiveTouchGestureState,
  type InteractionCoordinateSet,
  type ResolvedInteractionTarget,
  type WebRtcHostCursorShape,
  fixedDesktopModifierKeyRows,
  mapSpecialKeyFromKeyboardEvent,
} from './webRtcLiveStreamShared';

type UseWebRtcLiveStreamInteractionsOptions = {
  employeeId?: string | null;
  appId?: string | null;
  browserInteractionWindowId?: string | null;
  browserTabId?: string | number | null;
  currentFrame: VisualFrame | null;
  desktopDisplayId?: number | null;
  deviceId?: string | null;
  registeredDeviceId?: string | null;
  supportedInputs?: readonly DeviceControlEvent['type'][];
  hasInteractionContext: boolean;
  isInteractive: boolean;
  isPreview: boolean;
  sessionId?: string | null;
  streamId?: string | null;
  webrtcSessionId?: string | null;
  streamType: ReturnType<typeof getVisualStreamType>;
  remotePlatform?: string | null;
  webRtcInputReliableChannelRef: React.MutableRefObject<RemoteDesktopInputTransport | null>;
  lastViewerInputAtRef?: React.MutableRefObject<number>;
  webRtcInputVolatileChannelRef: React.MutableRefObject<RemoteDesktopInputTransport | null>;
  webRtcInputReady?: boolean;
  recoverInputBindingRef?: React.RefObject<((rejectedSessionId: string) => boolean) | null>;
  webRtcVideoRef: React.MutableRefObject<HTMLVideoElement | null>;
};

export type LocalCursorOverlayState = {
  visible: boolean;
  x: number;
  y: number;
  pressed: boolean;
  pulseKey: number;
  cursorShape: WebRtcHostCursorShape;
  source: 'mouse' | 'touch' | 'trackpad' | 'host';
  nativeCursor?: boolean;
  videoCursorFree?: boolean;
};

// Cloudflare Realtime exposes one ordered input DataChannel for both volatile pointer samples and
// reliable clicks/keys. Cap pointer delivery to the display cadence so motion cannot queue ahead
// of typing while retaining the latest sample each frame.
const POINTER_MOVE_THROTTLE_MS = 16;
const TWO_FINGER_PINCH_DISTANCE_THRESHOLD_PX = 12;
const TWO_FINGER_SCROLL_THRESHOLD_PX = 6;
const FOUR_FINGER_SPREAD_THRESHOLD_PX = 28;
const FOUR_FINGER_SWIPE_THRESHOLD_PX = 44;
const TOUCH_DRAG_THRESHOLD_PX = 4;
// Keep the long-press fallback short enough to feel direct on iOS WebViews.
// Pointer-capable paths still begin dragging immediately once movement crosses
// the threshold; this only covers WebKit cases where pointer targeting lags.
const TOUCH_HOLD_DRAG_DELAY_MS = 180;
// Keep a tiny coalescing window so adjacent browser key events share one packet without making
// the remote field visibly trail the user's keyboard. Host-side input remains ordered.
// Two seconds of dropped hover after every key made the remote cursor freeze until refresh.
const KEYBOARD_HOVER_SUPPRESS_MS = 32;
const KEYBOARD_TYPE_BATCH_DELAY_MS = 24;
const KEYBOARD_TYPE_BATCH_MAX_DELAY_MS = 64;
const KEYBOARD_TYPE_BATCH_MAX_CHARS = 256;
const KEYBOARD_TYPE_MAX_PENDING_CHARACTERS = 16 * 1024;
const KEYBOARD_INPUT_FOCUS_LEASE_MS = 10 * 60_000;
const WEBRTC_RELIABLE_INPUT_MAX_BUFFERED_AMOUNT = 64 * 1024;
const FILE_DROP_CHUNK_BYTES = 1024 * 1024;
const FILE_DROP_LEGACY_MAX_BYTES = 48 * 1024;
const FILE_DROP_MAX_BYTES = 16 * 1024 * 1024;
// Motion shares the ordered reliable channel with clicks. A 64 KiB motion backlog
// can replay seconds of obsolete cursor positions before a click reaches the host.
// Keep at most a few packets in flight and coalesce the rest to the latest position.
const WEBRTC_VOLATILE_INPUT_MAX_BUFFERED_AMOUNT = 1024;
const NATIVE_MOUSE_POINTER_MOVE_GRACE_MS = 64;

const shouldSuppressHoverAfterRecentKeyboard = (lastKeyboardInputAt: number, now = Date.now()) =>
  lastKeyboardInputAt > 0 && now - lastKeyboardInputAt < KEYBOARD_HOVER_SUPPRESS_MS;
const WEBRTC_CRITICAL_RELIABLE_INPUT_TYPES = new Set([
  'key',
  'type',
  // A paste or file the user handed over must not be dropped behind a pointer
  // motion backlog; file chunks are paced on bufferedAmount by the sender.
  'clipboard',
  'fileDrop',
  'mouseDown',
  'mouseDrag',
  'mouseUp',
  'click',
  'drag',
]);
const DESKTOP_DOUBLE_CLICK_MAX_INTERVAL_MS = 500;
const DESKTOP_DOUBLE_CLICK_MAX_DISTANCE_PX = 8;
const REMOTE_CLIPBOARD_COPY_INITIAL_DELAY_MS = 80;
const REMOTE_CLIPBOARD_COPY_POLL_INTERVAL_MS = 80;
// Each poll is an HTTP read that may cross the relay (hundreds of ms from the
// Console), so 1.6 s often expired before the copied text was seen.
const REMOTE_CLIPBOARD_COPY_TIMEOUT_MS = 5_000;
// Chromium can deliver the native `paste` event on a later task than the shortcut keydown.
// Keep the Clipboard API fallback behind a short grace period so both paths cannot dispatch
// the same user paste. The native event remains immediate; only the compatibility fallback waits.
const NATIVE_PASTE_EVENT_GRACE_MS = 100;
type PendingKeyboardDispatch = {
  kind: 'type' | 'backspace' | 'action';
  text: string;
  dispatch: (text: string) => Promise<void>;
};
type KeyboardTypeDispatchQueue = {
  inFlight: boolean;
  pendingCharacters: number;
  jobs: PendingKeyboardDispatch[];
};
const isPositiveFiniteNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0;

const resolveDesktopInteractionNaturalSize = (
  intrinsicSize: { width: number; height: number },
  currentFrame: VisualFrame | null
): { width: number; height: number } => {
  const displayWidth = currentFrame?.displayBounds?.width;
  const displayHeight = currentFrame?.displayBounds?.height;
  if (isPositiveFiniteNumber(displayWidth) && isPositiveFiniteNumber(displayHeight)) {
    return { width: displayWidth, height: displayHeight };
  }

  const viewportWidth = currentFrame?.viewportWidth;
  const viewportHeight = currentFrame?.viewportHeight;
  if (isPositiveFiniteNumber(viewportWidth) && isPositiveFiniteNumber(viewportHeight)) {
    return { width: viewportWidth, height: viewportHeight };
  }

  const captureWidth = currentFrame?.captureWidth;
  const captureHeight = currentFrame?.captureHeight;
  if (isPositiveFiniteNumber(captureWidth) && isPositiveFiniteNumber(captureHeight)) {
    return { width: captureWidth, height: captureHeight };
  }

  return intrinsicSize;
};

const getMediaIntrinsicSize = (
  media: Element,
  frameImageNaturalSize: { width: number; height: number },
  currentFrame: VisualFrame | null
): { width: number; height: number } => {
  if (media instanceof HTMLVideoElement) {
    return {
      width: media.videoWidth || frameImageNaturalSize.width || currentFrame?.captureWidth || 0,
      height: media.videoHeight || frameImageNaturalSize.height || currentFrame?.captureHeight || 0,
    };
  }
  if (media instanceof HTMLImageElement) {
    return {
      width: media.naturalWidth || frameImageNaturalSize.width || currentFrame?.captureWidth || 0,
      height:
        media.naturalHeight || frameImageNaturalSize.height || currentFrame?.captureHeight || 0,
    };
  }
  return {
    width: frameImageNaturalSize.width || currentFrame?.captureWidth || 0,
    height: frameImageNaturalSize.height || currentFrame?.captureHeight || 0,
  };
};

const intersectMediaContentRect = (
  mediaRect: MediaContentRect,
  clipRect: DOMRect
): MediaContentRect | null => {
  const left = Math.max(mediaRect.left, clipRect.left);
  const top = Math.max(mediaRect.top, clipRect.top);
  const right = Math.min(mediaRect.right, clipRect.right);
  const bottom = Math.min(mediaRect.bottom, clipRect.bottom);
  const width = right - left;
  const height = bottom - top;
  if (width <= 0 || height <= 0) {
    return null;
  }
  return {
    left,
    top,
    right,
    bottom,
    width,
    height,
  };
};

const clipDesktopMediaContentRectToVisibleSurface = (
  media: Element,
  mediaRect: MediaContentRect,
  streamType: ReturnType<typeof getVisualStreamType>
): MediaContentRect => {
  if (streamType !== 'desktop') {
    return mediaRect;
  }
  const parent = media.parentElement;
  if (!parent) {
    return mediaRect;
  }
  const clipRect = parent.getBoundingClientRect();
  if (clipRect.width <= 0 || clipRect.height <= 0) {
    return mediaRect;
  }
  if (
    mediaRect.left >= clipRect.left &&
    mediaRect.top >= clipRect.top &&
    mediaRect.right <= clipRect.right &&
    mediaRect.bottom <= clipRect.bottom
  ) {
    return mediaRect;
  }
  return intersectMediaContentRect(mediaRect, clipRect) ?? mediaRect;
};

const resolveDesktopInteractionContentRect = (
  media: Element,
  transformedContentRect: MediaContentRect,
  zoom: number,
  panOffset: { x: number; y: number }
): MediaContentRect => {
  if (zoom <= 1) {
    // Keep the full decoded desktop content rect as the normalization basis. The stream
    // viewport may clip that rect because the chat shell reserves header/footer spacing;
    // treating only the visible slice as the full display shifts every dispatched click.
    return transformedContentRect;
  }

  const parentRect = media.parentElement?.getBoundingClientRect();
  const transformedMediaRect = media.getBoundingClientRect();
  if (
    !parentRect ||
    parentRect.width <= 0 ||
    parentRect.height <= 0 ||
    transformedMediaRect.width <= 0 ||
    transformedMediaRect.height <= 0
  ) {
    return transformedContentRect;
  }

  // The desktop stream can already be cropped to its logical display surface before the
  // viewer's zoom transform is applied. Recover that zoom=1 surface, clip it once, and then
  // reapply the viewer transform. Clipping the already-zoomed rectangle would incorrectly map
  // every visible tap across the entire remote display.
  const transformedOriginX = transformedMediaRect.left + transformedMediaRect.width / 2;
  const transformedOriginY = transformedMediaRect.top + transformedMediaRect.height / 2;
  const baseOriginX = transformedOriginX - panOffset.x;
  const baseOriginY = transformedOriginY - panOffset.y;
  const baseContentRect: MediaContentRect = {
    left: baseOriginX + (transformedContentRect.left - transformedOriginX) / zoom,
    top: baseOriginY + (transformedContentRect.top - transformedOriginY) / zoom,
    right: baseOriginX + (transformedContentRect.right - transformedOriginX) / zoom,
    bottom: baseOriginY + (transformedContentRect.bottom - transformedOriginY) / zoom,
    width: transformedContentRect.width / zoom,
    height: transformedContentRect.height / zoom,
  };
  const baseVisibleRect = intersectMediaContentRect(baseContentRect, parentRect) ?? baseContentRect;
  const left = baseOriginX + (baseVisibleRect.left - baseOriginX) * zoom + panOffset.x;
  const top = baseOriginY + (baseVisibleRect.top - baseOriginY) * zoom + panOffset.y;
  const right = baseOriginX + (baseVisibleRect.right - baseOriginX) * zoom + panOffset.x;
  const bottom = baseOriginY + (baseVisibleRect.bottom - baseOriginY) * zoom + panOffset.y;
  return {
    left,
    top,
    right,
    bottom,
    width: right - left,
    height: bottom - top,
  };
};

/** Zoom has no upper bound; it only never drops below fit-to-screen. */
const clampViewerZoom = (value: number): number =>
  Number.isFinite(value) ? Math.max(1, value) : 1;

const preventDefaultIfAllowed = (
  event: Pick<Event, 'cancelable' | 'defaultPrevented' | 'preventDefault'>
): void => {
  if (event.cancelable && !event.defaultPrevented) {
    event.preventDefault();
  }
};

const delay = (ms: number): Promise<void> =>
  new Promise(resolve => {
    window.setTimeout(resolve, ms);
  });

const shouldLogInputDebug = (): boolean =>
  typeof window !== 'undefined' &&
  (window.location.search.includes('debugInputEvents=1') ||
    window.localStorage.getItem('aglit.debugInputEvents') === '1');

const logInputDebug = (event: string, details: Record<string, unknown>): void => {
  if (!shouldLogInputDebug()) {
    return;
  }
  console.log('[WebRtcInputDebug]', event, details);
};

let lastInputTransportUnavailableLogAt = 0;
const logInputTransportUnavailable = (details: Record<string, unknown>): void => {
  const now = Date.now();
  if (now - lastInputTransportUnavailableLogAt < 2_000) {
    return;
  }
  lastInputTransportUnavailableLogAt = now;
  console.warn('[WebRTCLiveStreamInteractions] Direct input channel is not open', details);
};

const INPUT_COORDINATE_DEBUG_INTERVAL_MS = 250;

const roundDebugNumber = (value: number): number => Math.round(value * 100) / 100;

type TouchPointList = ArrayLike<{ clientX: number; clientY: number }>;

const getTouchListCentroid = (touches: TouchPointList): { x: number; y: number } | null => {
  if (touches.length === 0) {
    return null;
  }
  let x = 0;
  let y = 0;
  for (let index = 0; index < touches.length; index += 1) {
    x += touches[index]?.clientX ?? 0;
    y += touches[index]?.clientY ?? 0;
  }
  return { x: x / touches.length, y: y / touches.length };
};

const getTouchListSpread = (
  touches: TouchPointList,
  centroid: { x: number; y: number }
): number => {
  let spread = 0;
  for (let index = 0; index < touches.length; index += 1) {
    const touch = touches[index];
    if (!touch) {
      continue;
    }
    spread += Math.hypot(touch.clientX - centroid.x, touch.clientY - centroid.y);
  }
  return spread / Math.max(1, touches.length);
};

const isEditableKeyboardTarget = (target: EventTarget | null): boolean => {
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  const tagName = target.tagName.toLowerCase();
  return (
    tagName === 'input' ||
    tagName === 'textarea' ||
    tagName === 'select' ||
    target.isContentEditable
  );
};

const isLocalEditableElementFocused = (remoteKeyboardCapture?: Element | null): boolean => {
  if (typeof document === 'undefined') {
    return false;
  }
  const activeElement = document.activeElement;
  if (remoteKeyboardCapture != null && activeElement === remoteKeyboardCapture) {
    return false;
  }
  return isEditableKeyboardTarget(activeElement);
};

const isFnProxyKeyboardEvent = (event: Pick<globalThis.KeyboardEvent, 'key' | 'code'>): boolean => {
  const key = event.key.trim().toLowerCase();
  const code = event.code.trim().toLowerCase();
  return key === 'fn' || key === 'function' || code === 'fn' || code === 'function';
};

const isElementVisiblyMeasurable = (element: Element | null | undefined): element is Element => {
  if (!element) {
    return false;
  }
  const rect = element.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) {
    return false;
  }
  if (typeof window === 'undefined' || typeof window.getComputedStyle !== 'function') {
    return true;
  }
  const style = window.getComputedStyle(element);
  return style.display !== 'none' && style.visibility !== 'hidden' && style.opacity !== '0';
};

const resolveRemoteDesktopPlatform = (
  remotePlatform: string | null | undefined
): 'mac' | 'windows' | 'linux' | 'unknown' => {
  const normalized = remotePlatform?.trim().toLowerCase() ?? '';
  if (!normalized) {
    return 'unknown';
  }
  if (
    normalized === 'darwin' ||
    normalized === 'mac' ||
    normalized === 'macos' ||
    normalized.includes('os x')
  ) {
    return 'mac';
  }
  if (normalized.startsWith('win') || normalized.includes('windows')) {
    return 'windows';
  }
  if (normalized === 'linux' || normalized.includes('linux')) {
    return 'linux';
  }
  return 'linux';
};

export const useWebRtcLiveStreamInteractions = ({
  employeeId,
  appId,
  browserInteractionWindowId,
  browserTabId,
  currentFrame,
  desktopDisplayId,
  deviceId,
  registeredDeviceId,
  supportedInputs,
  hasInteractionContext,
  isInteractive,
  isPreview,
  sessionId,
  streamId,
  webrtcSessionId,
  streamType,
  remotePlatform,
  webRtcInputReliableChannelRef,
  lastViewerInputAtRef,
  webRtcInputVolatileChannelRef,
  webRtcInputReady = true,
  recoverInputBindingRef,
  webRtcVideoRef,
}: UseWebRtcLiveStreamInteractionsOptions) => {
  const { error: showInputError } = useToast();
  const lastDeviceInputErrorAtRef = useRef(0);
  const notifyDeviceInputWarning = useCallback((warning: RegisteredDeviceInputWarning) => {
    if (Date.now() - lastDeviceInputErrorAtRef.current < 4000) return;
    lastDeviceInputErrorAtRef.current = Date.now();
    showInputError(warning === 'iphone-approval-required'
      ? 'Complete the XCTest prompt on the iPhone if shown, then try a new input.'
      : 'The last input could not be confirmed. Check the live screen before trying it again.');
  }, [showInputError]);
  const supportedInputsRef = useRef(supportedInputs);
  supportedInputsRef.current = supportedInputs;
  const supportsInput = useCallback(
    (type: unknown) => supportsDeviceControlInput(supportedInputsRef.current, type),
    []
  );
  const nativeDesktopCursor = streamType === 'desktop' && !registeredDeviceId;
  // Native desktops get the button press when the user presses, not one atomic
  // click at let-go (which delayed every click by the hold time). The host lets
  // go of a held button itself if the viewer disappears. Set
  // window.__AGLIT_ATOMIC_DESKTOP_CLICKS__ = true to compare with atomic clicks.
  const nativeMobileInput = Boolean(mobileNativeRuntimeBridge());
  const pressReleaseDesktopPointer = nativeDesktopCursor && !nativeMobileInput;
  const registeredNativeDevice = streamType === 'desktop' && Boolean(registeredDeviceId);
  const registeredAppDevice = streamType === 'app' && Boolean(registeredDeviceId);
  // Registered apps that declare complete gestures use the same click and
  // drag route as native mobile devices. The held-pointer sequence remains
  // available to app adapters that declare it instead of complete gestures.
  const hasCompleteAppGestures = registeredAppDevice && supportedInputs != null &&
    supportsDeviceControlInput(supportedInputs, 'click') &&
    supportsDeviceControlInput(supportedInputs, 'drag');
  const atomicPointer = registeredNativeDevice || hasCompleteAppGestures ||
    (Boolean(registeredDeviceId) &&
      (!supportsDeviceControlInput(supportedInputs, 'mouseDown') ||
        !supportsDeviceControlInput(supportedInputs, 'mouseDrag') ||
        !supportsDeviceControlInput(supportedInputs, 'mouseUp')));
  const preferFallbackInputTransport = !nativeMobileInput && (registeredNativeDevice || registeredAppDevice ||
    detectMobileEmbed() || (Boolean(registeredDeviceId) && isCustomerHostGuestView()));
  const defaultMode: LiveStreamInteractionMode =
    !isPreview && hasInteractionContext ? 'interact' : 'replay';
  const mode: LiveStreamInteractionMode = defaultMode;
  const [zoom, setZoom] = useState(1);
  const [panOffset, setPanOffset] = useState({ x: 0, y: 0 });
  const [showTypePanel, setShowTypePanel] = useState(false);
  const [typeInput, setTypeInput] = useState('');
  const [pointerMode, setPointerMode] = useState<'touch' | 'trackpad'>('touch');
  const [pendingModifier, setPendingModifier] = useState<string | null>(null);
  const [frameImageNaturalSize, setFrameImageNaturalSize] = useState({ width: 0, height: 0 });
  const [localCursorOverlay, setLocalCursorOverlay] = useState<LocalCursorOverlayState>({
    visible: false,
    x: 0,
    y: 0,
    pressed: false,
    pulseKey: 0,
    cursorShape: 'default',
    source: 'mouse',
  });

  const nativeCursorPointRef = useRef<{ x: number; y: number } | null>(null);
  const zoomRef = useRef(1);
  const panOffsetRef = useRef({ x: 0, y: 0 });
  const interactiveContainerRef = useRef<HTMLDivElement | null>(null);
  const keyboardCaptureInputRef = useRef<HTMLTextAreaElement | null>(null);
  const focusKeyboardCapture = useCallback(() => {
    const keyboardCapture = keyboardCaptureInputRef.current;
    if (keyboardCapture) {
      keyboardCapture.focus({ preventScroll: true });
      return;
    }
    interactiveContainerRef.current?.focus({ preventScroll: true });
  }, []);
  const typeInputRef = useRef<HTMLInputElement | null>(null);
  const activeTouchGestureRef = useRef<ActiveTouchGestureState | null>(null);
  const nativePinchGestureRef = useRef<{
    initialZoom: number;
    initialPanX: number;
    initialPanY: number;
    initialClientX: number | null;
    initialClientY: number | null;
  } | null>(null);
  // Pointer events continue after a pinch drops from two fingers to one on iOS.
  // Keep the whole multi-touch sequence local until every finger is released so
  // the surviving pointer cannot become a remote mouse drag or click.
  const suppressRemoteTouchPointerUntilReleaseRef = useRef(false);
  const activeTouchPointerIdsRef = useRef<Set<number>>(new Set());
  const suppressClickUntilRef = useRef(0);
  const hoverFocusedRef = useRef(false);
  const pointerCaptureRef = useRef<number | null>(null);
  // Track recent pointer activity over the stream so keyboard (incl. Cmd+C/V) keeps
  // working even if DOM focus drifts off the container div (common after clicks, video
  // interactions, or page focus changes). This fixes "sudden typing stops" and "copy
  // stays on host".
  const lastPointerActivityRef = useRef<number>(0);
  const remoteKeyboardOwnershipTargetRef = useRef<string | null>(null);
  const resetTrackedTouchSequence = useCallback(() => {
    activeTouchPointerIdsRef.current.clear();
    suppressRemoteTouchPointerUntilReleaseRef.current = false;
    nativePinchGestureRef.current = null;
    activeTouchGestureRef.current = null;
  }, []);
  const releaseTrackedTouchPointer = useCallback((pointerId: number) => {
    activeTouchPointerIdsRef.current.delete(pointerId);
  }, []);
  const pointerDragStartRef = useRef<{
    x: number;
    y: number;
    coordinateSystem: WebRtcInputCoordinateSystem;
  } | null>(null);
  const pointerDragStartClientRef = useRef<{
    pointerId: number;
    x: number;
    y: number;
  } | null>(null);
  const pointerMouseButtonDownRef = useRef(false);
  const touchDragAtomicFallbackRef = useRef(false);
  const mouseFallbackButtonDownRef = useRef(false);
  const lastDesktopPrimaryClickRef = useRef<{
    x: number;
    y: number;
    coordinateSystem: WebRtcInputCoordinateSystem;
    timestamp: number;
  } | null>(null);
  const suppressNextDoubleClickRef = useRef(false);
  const pointerDragLastTargetRef = useRef<{
    x: number;
    y: number;
    coordinateSystem: WebRtcInputCoordinateSystem;
  } | null>(null);
  // Hover updates lastTarget. Button recovery must use the last mouseDown/drag
  // point or a later click will finish the old resize at the new cursor.
  const remoteButtonDownPointRef = useRef<{
    x: number;
    y: number;
    coordinateSystem: WebRtcInputCoordinateSystem;
  } | null>(null);
  const mouseDragStartRef = useRef<{
    x: number;
    y: number;
  } | null>(null);
  const pointerDragMovedRef = useRef(false);
  const pendingMoveTimeoutRef = useRef<number | null>(null);
  const pendingVolatilePayloadRef = useRef<Record<string, unknown> | null>(null);
  const pendingVolatileFlushTimerRef = useRef<number | null>(null);
  const lastPointerMoveSentAtRef = useRef(0);
  const lastNativeMousePointerMoveAtRef = useRef(0);
  const lastCoordinateDebugLoggedAtRef = useRef(0);
  const pendingMoveEventRef = useRef<{
    x: number;
    y: number;
    coordinateSystem: WebRtcInputCoordinateSystem;
    screenX: number;
    screenY: number;
  } | null>(null);
  const pendingMouseDragFrameRef = useRef<number | null>(null);
  const pendingMouseDragEventRef = useRef<{
    x: number;
    y: number;
    clickType: 'left' | 'right';
    coordinateSystem: WebRtcInputCoordinateSystem;
  } | null>(null);
  const releaseCursorPressTimerRef = useRef<number | null>(null);
  const pendingKeyboardTextRef = useRef('');
  const pendingKeyboardTypeTimerRef = useRef<number | null>(null);
  const pendingClipboardPasteFallbackTimerRef = useRef<number | null>(null);
  const processedKeyboardEventsRef = useRef<WeakSet<Event>>(new WeakSet());
  const pendingClipboardPasteKeyPayloadRef = useRef<{
    key: string;
    reason: string;
    modifiers?: {
      shift?: boolean;
      control?: boolean;
      option?: boolean;
      command?: boolean;
    };
  } | null>(null);
  const pendingKeyboardBatchStartedAtRef = useRef<number | null>(null);
  const pendingKeyboardBatchGenerationRef = useRef(0);
  const keyboardTypeDispatchQueuesRef = useRef(new Map<string, KeyboardTypeDispatchQueue>());
  const lastKeyboardInputForwardedAtRef = useRef(0);
  const fnProxyActiveRef = useRef(false);
  const trackpadTouchStartTimerRef = useRef<number | null>(null);
  const pendingTouchTapTimerRef = useRef<number | null>(null);
  const pendingTouchTapRef = useRef<{ x: number; y: number; timestamp: number } | null>(null);
  const touchDragHoldTimerRef = useRef<number | null>(null);
  const touchDragStartRef = useRef<{
    x: number;
    y: number;
    coordinateSystem: WebRtcInputCoordinateSystem;
    clientX: number;
    clientY: number;
    active: boolean;
  } | null>(null);
  const remoteDesktopPlatform = useMemo(
    () => resolveRemoteDesktopPlatform(remotePlatform),
    [remotePlatform]
  );
  const remoteKeyboardTargetIdentity = useMemo(() => {
    const normalizedSessionId = sessionId?.trim() ?? '';
    const normalizedStreamId = streamId?.trim() ?? '';
    if (!normalizedSessionId || !normalizedStreamId) {
      return null;
    }
    // Full-desktop control owns the global OS input seat. A display id is capture metadata,
    // not keyboard identity: stream-only sessions can legitimately omit it while the desktop
    // video and input channel are already live. Requiring it here silently focused the hidden
    // capture textarea but prevented its text from ever reaching the WebRTC input lane.
    if (
      streamType === 'app' &&
      !(
        appId?.trim() &&
        typeof browserInteractionWindowId === 'string' &&
        browserInteractionWindowId.trim().length > 0
      )
    ) {
      return null;
    }
    if (
      streamType === 'browser' &&
      !(
        (typeof browserInteractionWindowId === 'string' &&
          browserInteractionWindowId.trim().length > 0) ||
        (typeof browserTabId === 'number' && Number.isFinite(browserTabId))
      )
    ) {
      return null;
    }
    return JSON.stringify({
      chatSessionId: normalizedSessionId,
      streamId: normalizedStreamId,
      registeredDeviceId: registeredDeviceId ?? null,
      streamType,
      appId: appId?.trim() || null,
      windowId: browserInteractionWindowId?.trim() || null,
      tabId:
        typeof browserTabId === 'number' && Number.isFinite(browserTabId) ? browserTabId : null,
    });
  }, [
    appId,
    browserInteractionWindowId,
    browserTabId,
    sessionId,
    streamId,
    streamType,
    registeredDeviceId,
  ]);

  const platformModifierKeys = useMemo(() => {
    const platform = remoteDesktopPlatform === 'mac' ? 'mac' : 'windows';
    return new Set(
      fixedDesktopModifierKeyRows(platform)
        .map(item => item.key)
        .filter(key => key !== 'escape')
    );
  }, [remoteDesktopPlatform]);
  const schedulePendingVolatileFlush = useCallback(() => {
    if (pendingVolatileFlushTimerRef.current != null) {
      return;
    }
    const flush = () => {
      pendingVolatileFlushTimerRef.current = null;
      const pending = pendingVolatilePayloadRef.current;
      const channel = webRtcInputVolatileChannelRef.current;
      if (!pending) {
        return;
      }
      if (!supportsInput(pending.type)) {
        pendingVolatilePayloadRef.current = null;
        return;
      }
      if (
        pending.type === 'move' &&
        shouldSuppressHoverAfterRecentKeyboard(lastKeyboardInputForwardedAtRef.current)
      ) {
        pendingVolatilePayloadRef.current = null;
        return;
      }
      if (!channel || channel.readyState !== 'open') {
        pendingVolatilePayloadRef.current = null;
        return;
      }
      if (channel.bufferedAmount > WEBRTC_VOLATILE_INPUT_MAX_BUFFERED_AMOUNT) {
        schedulePendingVolatileFlush();
        return;
      }
      pendingVolatilePayloadRef.current = null;
      try {
        channel.send(JSON.stringify(pending));
        logInputDebug('transport-dispatch', {
          transport: 'volatile',
          outcome: 'flushed',
          type: pending.type,
          seq: pending.seq,
          inputDebugId: pending.inputDebugId,
          bufferedAmount: channel.bufferedAmount,
        });
      } catch {
        pendingVolatilePayloadRef.current = pending;
        schedulePendingVolatileFlush();
      }
    };
    if (typeof requestAnimationFrame === 'function') {
      pendingVolatileFlushTimerRef.current = requestAnimationFrame(flush);
      return;
    }
    pendingVolatileFlushTimerRef.current = window.setTimeout(flush, 16);
  }, [supportsInput, webRtcInputVolatileChannelRef]);

  useEffect(
    () => () => {
      if (pendingVolatileFlushTimerRef.current != null) {
        if (typeof cancelAnimationFrame === 'function') {
          cancelAnimationFrame(pendingVolatileFlushTimerRef.current);
        }
        window.clearTimeout(pendingVolatileFlushTimerRef.current);
        pendingVolatileFlushTimerRef.current = null;
      }
      pendingVolatilePayloadRef.current = null;
    },
    []
  );

  const keyPanelRows = useMemo(() => {
    const platform = remoteDesktopPlatform === 'mac' ? 'mac' : 'windows';
    return fixedDesktopModifierKeyRows(platform);
  }, [remoteDesktopPlatform]);
  const modifierPanelRows = useMemo(
    () => keyPanelRows.filter(item => item.key !== 'escape'),
    [keyPanelRows]
  );
  const interaction = useVisualStreamInteraction({
    sessionId: sessionId ?? '',
    streamId: streamId ?? '',
    webrtcSessionId: webrtcSessionId ?? '',
    employeeId: employeeId ?? '',
    deviceId: deviceId ?? undefined,
    registeredDeviceId: registeredDeviceId ?? undefined,
    supportedInputs,
    streamType,
    windowId: browserInteractionWindowId ?? undefined,
    appId: appId ?? undefined,
    displayId: desktopDisplayId ?? undefined,
    tabId: typeof browserTabId === 'number' ? browserTabId : undefined,
    screenshotWidth:
      currentFrame?.captureWidth ??
      (frameImageNaturalSize.width > 0 ? frameImageNaturalSize.width : undefined),
    screenshotHeight:
      currentFrame?.captureHeight ??
      (frameImageNaturalSize.height > 0 ? frameImageNaturalSize.height : undefined),
    enabled: isInteractive && hasInteractionContext,
    // Prefer the peer DataChannel, but keep the authenticated, target-scoped HTTP
    // lane available while a mobile WebView repairs its input channel. The fallback
    // scheduler preserves reliable ordering and target identity, so Send must not
    // silently no-op while decoded video remains usable during a reconnect.
    requireDirectInputTransport: nativeMobileInput,
    directInputFallback: async payload => {
      if (!supportsInput(payload.type === 'fileDropChunkV1' ? 'fileDrop' : payload.type))
        throw new Error('This device does not support that input event');
      const resolvedEmployeeId = (employeeId ?? '').trim();
      if (!sessionId || !resolvedEmployeeId) {
        throw new Error('Remote desktop input fallback requires a chat session and agent');
      }
      if (lastViewerInputAtRef) lastViewerInputAtRef.current = Date.now();
      const registeredInput = (registeredNativeDevice || registeredAppDevice) &&
        ['click', 'drag', 'type', 'key'].includes(String(payload.type));
      try {
        await runtimeAPI.requestEndpoint(RuntimeApiEndpoint.SUBMIT_REMOTE_DESKTOP_WEB_RTC_INPUT, {
          input: {
            sessionId,
            body: {
              ...payload,
              employeeId: resolvedEmployeeId,
            },
          },
          query: {
            employeeId: resolvedEmployeeId,
            ...(deviceId ? { deviceId } : {}),
            ...(registeredInput ? { inputAck: 'queued' } : {}),
          },
          transport: 'http',
        });
      } catch (error) {
        if (registeredInput) {
          const message = getWebRtcErrorMessage(error);
          const rejectedSessionId = (payload.target as WebRtcInputTarget | undefined)?.webrtcSessionId;
          const bindingRejected = (error as { status?: number } | null)?.status === 409 &&
            message === 'WebRTC input target does not match the requested chat and stream session';
          if (bindingRejected && rejectedSessionId && recoverInputBindingRef?.current?.(rejectedSessionId)) {
            lastDeviceInputErrorAtRef.current = Date.now();
            showInputError('Reconnecting device controls. Try a new input once the stream reconnects.');
            throw error;
          }
          const needsApproval = /UI Automation was not authorized|WebDriverAgent startup is still in progress/i.test(message);
          if (bindingRejected || needsApproval || isTransientWebRtcFailure(error)) {
            notifyDeviceInputWarning(needsApproval ? 'iphone-approval-required' : 'unconfirmed');
          } else if (Date.now() - lastDeviceInputErrorAtRef.current >= 4000) {
            lastDeviceInputErrorAtRef.current = Date.now();
            showInputError(registeredAppDevice
              ? 'Device input failed. Check the registered app window and reconnect the stream.'
              : 'Device input failed. Check the phone connection and control setup on its host.');
          }
        }
        throw error;
      }
    },
    preferFallbackInputTransport,
    directInputTransport: {
      isReady: transport => {
        if (transport === 'volatile') {
          const volatileChannel = webRtcInputVolatileChannelRef.current;
          // Cloudflare Realtime exposes one ordered input DataChannel for the
          // viewer. It is intentionally shared by reliable clicks/keys and
          // coalesced pointer motion. Both traffic classes must share the same
          // session lifecycle so media cannot silently outlive input.
          return volatileChannel?.readyState === 'open';
        }
        return webRtcInputReliableChannelRef.current?.readyState === 'open';
      },
      sendReliable: payload => {
        if (!supportsInput(payload.type)) return false;
        if (lastViewerInputAtRef) lastViewerInputAtRef.current = Date.now();
        const channel = webRtcInputReliableChannelRef.current;
        if (!channel || channel.readyState !== 'open') {
          logInputTransportUnavailable({
            transport: 'reliable',
            type: payload.type,
            seq: payload.seq,
            handshakeReady: webRtcInputReady,
            reliableReadyState: channel?.readyState ?? null,
          });
          return false;
        }
        const payloadType = typeof payload.type === 'string' ? payload.type : '';
        const isCriticalReliableInput = WEBRTC_CRITICAL_RELIABLE_INPUT_TYPES.has(payloadType);
        if (
          channel.bufferedAmount > WEBRTC_RELIABLE_INPUT_MAX_BUFFERED_AMOUNT &&
          !isCriticalReliableInput
        ) {
          logInputDebug('transport-backpressure', {
            transport: 'reliable',
            outcome: 'backpressured',
            type: payload.type,
            seq: payload.seq,
            inputDebugId: payload.inputDebugId,
            bufferedAmount: channel.bufferedAmount,
            maxBufferedAmount: WEBRTC_RELIABLE_INPUT_MAX_BUFFERED_AMOUNT,
          });
          return false;
        }
        try {
          channel.send(JSON.stringify(payload));
          if (['click', 'mouseDown', 'mouseUp'].includes(String(payload.type))) recordNativeInputStage('reliable-sent');
          logInputDebug('transport-dispatch', {
            transport: 'reliable',
            outcome: 'sent',
            type: payload.type,
            seq: payload.seq,
            inputDebugId: payload.inputDebugId,
            bufferedAmount: channel.bufferedAmount,
          });
          return true;
        } catch {
          return false;
        }
      },
      subscribeReliableDeliveryFailures: handler =>
        webRtcInputReliableChannelRef.current?.subscribeReliableDeliveryFailures?.(handler) ??
        (() => undefined),
      sendVolatile: payload => {
        if (!supportsInput(payload.type)) return false;
        if (lastViewerInputAtRef) lastViewerInputAtRef.current = Date.now();
        const volatileChannel = webRtcInputVolatileChannelRef.current;
        const reliableChannel = webRtcInputReliableChannelRef.current;
        if (payload.type === 'mouseDrag' && streamType === 'desktop' && !registeredDeviceId) {
          if (reliableChannel?.readyState !== 'open') return false;
          if (reliableChannel.bufferedAmount > WEBRTC_VOLATILE_INPUT_MAX_BUFFERED_AMOUNT) return true;
          try {
            reliableChannel.send(JSON.stringify(payload));
            return true;
          } catch {
            return false;
          }
        }
        if (!volatileChannel || volatileChannel.readyState !== 'open') {
          logInputTransportUnavailable({
            transport: 'volatile',
            type: payload.type,
            seq: payload.seq,
            handshakeReady: webRtcInputReady,
            reliableReadyState: reliableChannel?.readyState ?? null,
            volatileReadyState: volatileChannel?.readyState ?? null,
          });
          logInputDebug('transport-state', {
            transport: 'volatile',
            outcome: 'unavailable',
            type: payload.type,
            seq: payload.seq,
            inputDebugId: payload.inputDebugId,
            reliableReadyState: reliableChannel?.readyState ?? null,
            reliableBufferedAmount: reliableChannel?.bufferedAmount ?? null,
            volatileReadyState: volatileChannel?.readyState ?? null,
            volatileBufferedAmount: volatileChannel?.bufferedAmount ?? null,
          });
          return false;
        }
        // A shared reliable channel is the only direct control path provided by
        // Cloudflare Realtime today. Keep the latest hover/drag/scroll even when
        // the channel is over-buffered — dropping it froze the remote cursor
        // until the next mousemove after drain, which often never came.
        if (
          payload.type === 'move' &&
          shouldSuppressHoverAfterRecentKeyboard(lastKeyboardInputForwardedAtRef.current)
        ) {
          return true;
        }
        if (volatileChannel.bufferedAmount > WEBRTC_VOLATILE_INPUT_MAX_BUFFERED_AMOUNT) {
          pendingVolatilePayloadRef.current = payload;
          schedulePendingVolatileFlush();
          logInputDebug('transport-backpressure', {
            transport: 'volatile',
            outcome: 'coalesced',
            type: payload.type,
            seq: payload.seq,
            inputDebugId: payload.inputDebugId,
            bufferedAmount: volatileChannel.bufferedAmount,
            maxBufferedAmount: WEBRTC_VOLATILE_INPUT_MAX_BUFFERED_AMOUNT,
          });
          return true;
        }
        pendingVolatilePayloadRef.current = null;
        try {
          volatileChannel.send(JSON.stringify(payload));
          logInputDebug('transport-dispatch', {
            transport: 'volatile',
            outcome: 'sent',
            type: payload.type,
            seq: payload.seq,
            inputDebugId: payload.inputDebugId,
            bufferedAmount: volatileChannel.bufferedAmount,
          });
          return true;
        } catch {
          pendingVolatilePayloadRef.current = payload;
          schedulePendingVolatileFlush();
          return true;
        }
      },
    },
  });
  const interactionRef = useRef(interaction);
  useEffect(() => {
    interactionRef.current = interaction;
  }, [interaction]);
  useEffect(() => {
    remoteKeyboardOwnershipTargetRef.current = null;
    pendingVolatilePayloadRef.current = null;
  }, [remoteKeyboardTargetIdentity]);
  useEffect(() => {
    return () => {
      remoteKeyboardOwnershipTargetRef.current = null;
    };
  }, []);
  const previousInteractionReadyRef = useRef(false);
  useEffect(() => {
    const becameReady = interaction.isReady && !previousInteractionReadyRef.current;
    previousInteractionReadyRef.current = interaction.isReady;
    if (becameReady && remoteKeyboardOwnershipTargetRef.current) {
      focusKeyboardCapture();
    }
  }, [focusKeyboardCapture, interaction.isReady]);
  useEffect(() => {
    if (
      !isInteractive ||
      !remoteKeyboardTargetIdentity ||
      remoteKeyboardOwnershipTargetRef.current !== remoteKeyboardTargetIdentity
    ) {
      return;
    }
    focusKeyboardCapture();
  }, [focusKeyboardCapture, isInteractive, remoteKeyboardTargetIdentity]);
  const acquireRemoteKeyboardOwnership = useCallback((): boolean => {
    if (!remoteKeyboardTargetIdentity) {
      logInputDebug('keyboard-ownership-rejected', {
        reason: 'ambiguous-target',
        interactionReady: interaction.isReady,
        streamType,
      });
      remoteKeyboardOwnershipTargetRef.current = null;
      return false;
    }
    if (!interaction.isReady) {
      // Keep the existing seat while video/input is reconnecting. Clearing it here
      // made typing die even after the desktop picture came back.
      return Boolean(remoteKeyboardOwnershipTargetRef.current);
    }
    remoteKeyboardOwnershipTargetRef.current = remoteKeyboardTargetIdentity;
    return true;
  }, [interaction.isReady, remoteKeyboardTargetIdentity, streamType]);
  const hasExplicitRemoteKeyboardOwnership = useCallback(
    (): boolean =>
      remoteKeyboardTargetIdentity != null &&
      remoteKeyboardOwnershipTargetRef.current === remoteKeyboardTargetIdentity,
    [remoteKeyboardTargetIdentity]
  );
  const prefersBrowserViewportCoordinates =
    streamType === 'app' &&
    typeof browserTabId === 'number' &&
    Number.isFinite(browserTabId) &&
    typeof browserInteractionWindowId === 'string' &&
    browserInteractionWindowId.trim().length > 0;

  const clearPendingKeyboardType = useCallback(() => {
    if (pendingKeyboardTypeTimerRef.current != null) {
      window.clearTimeout(pendingKeyboardTypeTimerRef.current);
      pendingKeyboardTypeTimerRef.current = null;
    }
    pendingKeyboardTextRef.current = '';
    pendingKeyboardBatchStartedAtRef.current = null;
    pendingKeyboardBatchGenerationRef.current += 1;
  }, []);

  // A WebRTC session id identifies one transport connection, not a different
  // keyboard target. Keep the queue stable while that connection is replaced
  // so input accepted immediately before reconnect cannot be dropped or
  // overtaken by input accepted immediately after reconnect.
  const keyboardTargetIdentity = `${sessionId ?? ''}\u0000${streamId ?? ''}`;
  const keyboardTargetIdentityRef = useRef(keyboardTargetIdentity);
  useEffect(() => {
    if (keyboardTargetIdentityRef.current === keyboardTargetIdentity) {
      return;
    }
    clearPendingKeyboardType();
    keyboardTypeDispatchQueuesRef.current.clear();
    keyboardTargetIdentityRef.current = keyboardTargetIdentity;
  }, [clearPendingKeyboardType, keyboardTargetIdentity]);

  const enqueueKeyboardTypeDispatch = useCallback(
    (
      targetIdentity: string,
      text: string,
      dispatch: (text: string) => Promise<void>,
      kind: PendingKeyboardDispatch['kind'] = 'type'
    ): boolean => {
      const queues = keyboardTypeDispatchQueuesRef.current;
      let queue = queues.get(targetIdentity);
      if (!queue) {
        queue = { inFlight: false, pendingCharacters: 0, jobs: [] };
        queues.set(targetIdentity, queue);
      }
      if (queue.pendingCharacters + text.length > KEYBOARD_TYPE_MAX_PENDING_CHARACTERS) {
        console.warn('[WebRtcLiveStreamInteractions] Keyboard type queue reached its bound', {
          targetIdentity,
          pendingCharacters: queue.pendingCharacters,
          rejectedCharacters: text.length,
        });
        return false;
      }

      const lastJob = queue.jobs[queue.jobs.length - 1];
      if (
        lastJob?.kind === kind &&
        (kind === 'type' || (kind === 'backspace' && lastJob.text.length < 32))
      ) {
        lastJob.text += text;
        lastJob.dispatch = dispatch;
      } else {
        queue.jobs.push({ kind, text, dispatch });
      }
      queue.pendingCharacters += text.length;
      if (queue.inFlight) {
        return true;
      }

      queue.inFlight = true;
      void (async () => {
        try {
          while (queue.jobs.length > 0) {
            const job = queue.jobs.shift();
            if (!job) {
              continue;
            }
            try {
              await job.dispatch(job.text);
            } catch (error) {
              console.warn('[WebRtcLiveStreamInteractions] Keyboard type dispatch failed', {
                targetIdentity,
                textLength: job.text.length,
                error,
              });
            } finally {
              queue.pendingCharacters = Math.max(0, queue.pendingCharacters - job.text.length);
            }
          }
        } finally {
          queue.inFlight = false;
          if (queue.jobs.length === 0) {
            queues.delete(targetIdentity);
          }
        }
      })();
      return true;
    },
    []
  );

  const enqueueKeyboardActionDispatch = useCallback(
    (dispatch: () => Promise<void>): boolean => {
      if (!remoteKeyboardTargetIdentity) {
        return false;
      }
      return enqueueKeyboardTypeDispatch(
        remoteKeyboardTargetIdentity,
        '',
        async () => dispatch(),
        'action'
      );
    },
    [enqueueKeyboardTypeDispatch, remoteKeyboardTargetIdentity]
  );

  const flushPendingKeyboardType = useCallback(
    (expectedGeneration?: number) => {
      if (
        expectedGeneration != null &&
        expectedGeneration !== pendingKeyboardBatchGenerationRef.current
      ) {
        return;
      }
      const text = pendingKeyboardTextRef.current;
      if (!text) {
        return;
      }
      const currentInteraction = interactionRef.current;
      if (!currentInteraction.isReady) {
        return;
      }
      if (!remoteKeyboardTargetIdentity) {
        return;
      }
      clearPendingKeyboardType();
      enqueueKeyboardTypeDispatch(remoteKeyboardTargetIdentity, text, nextText =>
        currentInteraction.type({ text: nextText })
      );
    },
    [clearPendingKeyboardType, enqueueKeyboardTypeDispatch, remoteKeyboardTargetIdentity]
  );

  useEffect(() => {
    if (!interaction.isReady || !remoteKeyboardTargetIdentity) {
      return;
    }
    flushPendingKeyboardType();
  }, [flushPendingKeyboardType, interaction.isReady, remoteKeyboardTargetIdentity]);

  const enqueueKeyboardBackspaceDispatch = useCallback((): boolean => {
    if (!remoteKeyboardTargetIdentity) {
      return false;
    }
    return enqueueKeyboardTypeDispatch(
      remoteKeyboardTargetIdentity,
      '\b',
      text =>
        interaction.key({
          key: 'backspace',
          repeat: text.length,
          reason: 'User Backspace key press',
        }),
      'backspace'
    );
  }, [enqueueKeyboardTypeDispatch, interaction, remoteKeyboardTargetIdentity]);

  const queueKeyboardType = useCallback(
    (text: string) => {
      const now = Date.now();
      if (
        pendingKeyboardTextRef.current.length === 0 ||
        pendingKeyboardBatchStartedAtRef.current == null
      ) {
        pendingKeyboardBatchStartedAtRef.current = now;
        pendingKeyboardBatchGenerationRef.current += 1;
      }
      pendingKeyboardTextRef.current += text;
      // The open reliable channel and host already serialize input. Batch only
      // when the viewer may need to send text through the HTTP fallback.
      if (!preferFallbackInputTransport && webRtcInputReliableChannelRef.current?.readyState === 'open') {
        flushPendingKeyboardType();
        return;
      }
      if (pendingKeyboardTypeTimerRef.current != null) {
        window.clearTimeout(pendingKeyboardTypeTimerRef.current);
      }
      const batchStartedAt = pendingKeyboardBatchStartedAtRef.current;
      const elapsedMs = Math.max(0, now - batchStartedAt);
      if (
        pendingKeyboardTextRef.current.length >= KEYBOARD_TYPE_BATCH_MAX_CHARS ||
        elapsedMs >= KEYBOARD_TYPE_BATCH_MAX_DELAY_MS
      ) {
        flushPendingKeyboardType();
        return;
      }
      const delayMs = Math.min(
        KEYBOARD_TYPE_BATCH_DELAY_MS,
        KEYBOARD_TYPE_BATCH_MAX_DELAY_MS - elapsedMs
      );
      const batchGeneration = pendingKeyboardBatchGenerationRef.current;
      pendingKeyboardTypeTimerRef.current = window.setTimeout(() => {
        flushPendingKeyboardType(batchGeneration);
      }, delayMs);
    },
    [flushPendingKeyboardType, preferFallbackInputTransport, webRtcInputReliableChannelRef]
  );

  useEffect(() => {
    return () => {
      if (trackpadTouchStartTimerRef.current != null) {
        window.clearTimeout(trackpadTouchStartTimerRef.current);
        trackpadTouchStartTimerRef.current = null;
      }
      if (pendingTouchTapTimerRef.current != null) {
        window.clearTimeout(pendingTouchTapTimerRef.current);
        pendingTouchTapTimerRef.current = null;
      }
      if (touchDragHoldTimerRef.current != null) {
        window.clearTimeout(touchDragHoldTimerRef.current);
        touchDragHoldTimerRef.current = null;
      }
      clearPendingKeyboardType();
      pendingTouchTapRef.current = null;
      touchDragStartRef.current = null;
    };
  }, [clearPendingKeyboardType]);

  useEffect(() => {
    return () => {
      if (releaseCursorPressTimerRef.current != null) {
        window.clearTimeout(releaseCursorPressTimerRef.current);
        releaseCursorPressTimerRef.current = null;
      }
    };
  }, []);

  const clampPanOffset = useCallback((nextPan: { x: number; y: number }, zoomValue: number) => {
    if (zoomValue <= 1) {
      return { x: 0, y: 0 };
    }
    const containerRect = interactiveContainerRef.current?.getBoundingClientRect();
    if (!containerRect || containerRect.width <= 0 || containerRect.height <= 0) {
      return nextPan;
    }
    const maxX = (containerRect.width * (zoomValue - 1)) / 2;
    const maxY = (containerRect.height * (zoomValue - 1)) / 2;
    return {
      x: Math.min(Math.max(nextPan.x, -maxX), maxX),
      y: Math.min(Math.max(nextPan.y, -maxY), maxY),
    };
  }, []);

  const setClampedPanOffset = useCallback(
    (nextPan: { x: number; y: number }, zoomValue = zoomRef.current) => {
      const clamped = clampPanOffset(nextPan, zoomValue);
      panOffsetRef.current = clamped;
      setPanOffset(prev => (prev.x === clamped.x && prev.y === clamped.y ? prev : clamped));
    },
    [clampPanOffset]
  );

  // Pan that keeps the content point under `anchor` (seen at fromZoom/fromPan) under `target`
  // at toZoom. The media transform is translate(pan) scale(zoom) about the container center.
  const anchoredPanOffset = useCallback(
    (
      anchor: { x: number; y: number },
      target: { x: number; y: number },
      fromZoom: number,
      fromPan: { x: number; y: number },
      toZoom: number
    ): { x: number; y: number } | null => {
      const rect = interactiveContainerRef.current?.getBoundingClientRect();
      if (!rect || rect.width <= 0 || rect.height <= 0 || !(fromZoom > 0)) return null;
      if (![anchor.x, anchor.y, target.x, target.y].every(Number.isFinite)) return null;
      const centerX = rect.left + rect.width / 2;
      const centerY = rect.top + rect.height / 2;
      const ratio = toZoom / fromZoom;
      return {
        x: target.x - centerX - (anchor.x - centerX - fromPan.x) * ratio,
        y: target.y - centerY - (anchor.y - centerY - fromPan.y) * ratio,
      };
    },
    []
  );

  const updateZoom = useCallback(
    (nextZoom: number) => {
      const clamped = clampViewerZoom(nextZoom);
      zoomRef.current = clamped;
      setZoom(prev => (prev === clamped ? prev : clamped));
      setClampedPanOffset(panOffsetRef.current, clamped);
    },
    [setClampedPanOffset]
  );

  useEffect(() => {
    zoomRef.current = 1;
    panOffsetRef.current = { x: 0, y: 0 };
    setZoom(1);
    setPanOffset({ x: 0, y: 0 });
  }, [
    sessionId,
    streamType,
    appId,
    browserInteractionWindowId,
    browserTabId,
    desktopDisplayId,
    registeredDeviceId,
  ]);

  const handleVideoLoadedMetadata = useCallback(() => {
    const video = webRtcVideoRef.current;
    if (!video) {
      return;
    }
    const nextWidth = video.videoWidth || 0;
    const nextHeight = video.videoHeight || 0;
    setFrameImageNaturalSize(prev =>
      prev.width === nextWidth && prev.height === nextHeight
        ? prev
        : { width: nextWidth, height: nextHeight }
    );
  }, [webRtcVideoRef]);

  const getMediaNaturalSize = useCallback(
    (media: Element): { width: number; height: number } => {
      const intrinsicSize = getMediaIntrinsicSize(media, frameImageNaturalSize, currentFrame);
      return streamType === 'desktop'
        ? resolveDesktopInteractionNaturalSize(intrinsicSize, currentFrame)
        : intrinsicSize;
    },
    [currentFrame, frameImageNaturalSize, streamType]
  );

  const getMediaContentNaturalSize = useCallback(
    (media: Element): { width: number; height: number } => {
      return getMediaIntrinsicSize(media, frameImageNaturalSize, currentFrame);
    },
    [currentFrame, frameImageNaturalSize]
  );

  const getMediaContentRect = useCallback(
    (media: Element): MediaContentRect | null => {
      const rect = media.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) {
        return null;
      }
      const rawRect = {
        left: rect.left,
        top: rect.top,
        right: rect.right,
        bottom: rect.bottom,
        width: rect.width,
        height: rect.height,
      };
      const objectFit =
        typeof window !== 'undefined' && typeof window.getComputedStyle === 'function'
          ? window.getComputedStyle(media).objectFit
          : '';
      if (objectFit === 'fill') {
        return rawRect;
      }
      return objectFit === 'cover'
        ? getCoveredMediaContentRect(rawRect, getMediaContentNaturalSize(media))
        : getContainedMediaContentRect(
            rawRect,
            getMediaContentNaturalSize(media),
            getMediaObjectPositionAlignment(media)
          );
    },
    [getMediaContentNaturalSize, streamType]
  );

  const isRotatedSurfaceActive = useCallback((element: Element): boolean => {
    if (typeof window === 'undefined') {
      return false;
    }
    if (element.closest('[data-tiny-landscape-rotation="true"]')) {
      return true;
    }
    if (!element.closest('[data-rotate-small="true"]')) {
      return false;
    }
    return window.matchMedia?.('(orientation: portrait) and (max-width: 639px)').matches ?? false;
  }, []);

  const getMediaClientPosition = useCallback(
    (
      media: Element,
      clientX: number,
      clientY: number
    ): { relX: number; relY: number; width: number; height: number } | null => {
      if (!isRotatedSurfaceActive(media)) {
        const fullRect = getMediaContentRect(media);
        const rect =
          fullRect && streamType === 'desktop'
            ? resolveDesktopInteractionContentRect(
                media,
                fullRect,
                zoomRef.current,
                panOffsetRef.current
              )
            : fullRect;
        if (!rect || rect.width === 0 || rect.height === 0) {
          return null;
        }
        return {
          relX: clientX - rect.left,
          relY: clientY - rect.top,
          width: rect.width,
          height: rect.height,
        };
      }

      const transformedRect = media.getBoundingClientRect();
      if (transformedRect.width <= 0 || transformedRect.height <= 0) {
        return null;
      }
      const localMediaWidth = transformedRect.height;
      const localMediaHeight = transformedRect.width;
      const localX = clientY - transformedRect.top;
      const localY = transformedRect.right - clientX;
      const objectFit =
        typeof window.getComputedStyle === 'function'
          ? window.getComputedStyle(media).objectFit
          : '';
      const contentRect =
        objectFit === 'fill'
          ? {
              left: 0,
              top: 0,
              width: localMediaWidth,
              height: localMediaHeight,
            }
          : objectFit === 'cover'
            ? getCoveredMediaContentRect(
                {
                  left: 0,
                  top: 0,
                  right: localMediaWidth,
                  bottom: localMediaHeight,
                  width: localMediaWidth,
                  height: localMediaHeight,
                },
                getMediaContentNaturalSize(media)
              )
            : getContainedMediaContentRect(
                {
                  left: 0,
                  top: 0,
                  right: localMediaWidth,
                  bottom: localMediaHeight,
                  width: localMediaWidth,
                  height: localMediaHeight,
                },
                getMediaContentNaturalSize(media),
                getMediaObjectPositionAlignment(media)
              );
      return {
        relX: localX - contentRect.left,
        relY: localY - contentRect.top,
        width: contentRect.width,
        height: contentRect.height,
      };
    },
    [getMediaContentRect, getMediaContentNaturalSize, isRotatedSurfaceActive, streamType]
  );

  const updateLocalCursorOverlay = useCallback(
    (
      clientX: number,
      clientY: number,
      options?: {
        visible?: boolean;
        pressed?: boolean;
        pulse?: boolean;
        source?: LocalCursorOverlayState['source'];
      }
    ) => {
      const source = options?.source ?? 'mouse';
      if (nativeDesktopCursor && source === 'mouse' &&
          options?.visible !== false && !options?.pressed && !options?.pulse) {
        // The system draws desktop hover independently of the viewer's React render.
        // Retain the latest point for a transition to the touch trackpad.
        const wasNativeHover = nativeCursorPointRef.current !== null;
        nativeCursorPointRef.current = { x: clientX, y: clientY };
        if (!wasNativeHover) {
          setLocalCursorOverlay(prev => ({ ...prev, visible: true, pressed: false, source, nativeCursor: true }));
        }
        return;
      }
      nativeCursorPointRef.current = null;
      const containerRect = interactiveContainerRef.current?.getBoundingClientRect();
      const video = webRtcVideoRef.current;
      const fallbackMedia = interactiveContainerRef.current?.querySelector(
        '[data-aglit-remote-stream-fallback-media="true"]'
      );
      const media = isElementVisiblyMeasurable(video)
        ? video
        : isElementVisiblyMeasurable(fallbackMedia)
          ? fallbackMedia
          : (video ?? fallbackMedia ?? interactiveContainerRef.current?.querySelector('img'));
      const fullMediaRect = media ? getMediaContentRect(media) : null;
      const mediaRect =
        media && fullMediaRect
          ? clipDesktopMediaContentRectToVisibleSurface(media, fullMediaRect, streamType)
          : fullMediaRect;
      if (!containerRect || !media || !mediaRect || mediaRect.width <= 0 || mediaRect.height <= 0) {
        return;
      }
      const nextX =
        Math.min(Math.max(clientX, mediaRect.left), mediaRect.right) - containerRect.left;
      const nextY =
        Math.min(Math.max(clientY, mediaRect.top), mediaRect.bottom) - containerRect.top;
      if (
        registeredNativeDevice && source === 'mouse' &&
        (clientX < mediaRect.left || clientX > mediaRect.right ||
          clientY < mediaRect.top || clientY > mediaRect.bottom)
      ) {
        setLocalCursorOverlay(prev =>
          prev.visible || prev.pressed ? { ...prev, visible: false, pressed: false } : prev
        );
        return;
      }
      setLocalCursorOverlay(prev => ({
        visible: options?.visible ?? true,
        x: nextX,
        y: nextY,
        pressed: options?.pressed ?? prev.pressed,
        pulseKey: options?.pulse ? prev.pulseKey + 1 : prev.pulseKey,
        cursorShape: prev.cursorShape,
        source,
      }));
    },
    [getMediaContentRect, nativeDesktopCursor, registeredNativeDevice, webRtcVideoRef]
  );

  const hideLocalCursorOverlay = useCallback(() => {
    nativeCursorPointRef.current = null;
    setLocalCursorOverlay(prev =>
      prev.visible || prev.pressed ? { ...prev, visible: false, pressed: false } : prev
    );
  }, []);

  const updateHoverFocus = useCallback((focused: boolean) => {
    if (hoverFocusedRef.current === focused) {
      return;
    }
    hoverFocusedRef.current = focused;
    // Hover/focus is local viewer state only. It must never activate a remote
    // application, browser tab, or OS window.
  }, []);

  const convertToVideoCoordinates = useCallback(
    (clientX: number, clientY: number): InteractionCoordinateSet | null => {
      const video = webRtcVideoRef.current;
      const fallbackMedia = interactiveContainerRef.current?.querySelector(
        '[data-aglit-remote-stream-fallback-media="true"]'
      );
      const media = isElementVisiblyMeasurable(video)
        ? video
        : isElementVisiblyMeasurable(fallbackMedia)
          ? fallbackMedia
          : (video ?? fallbackMedia ?? interactiveContainerRef.current?.querySelector('img'));
      if (!media) {
        return null;
      }

      const position = getMediaClientPosition(media, clientX, clientY);
      if (!position || position.width === 0 || position.height === 0) {
        return null;
      }

      const { relX, relY } = position;
      if (relX < 0 || relY < 0 || relX > position.width || relY > position.height) {
        return null;
      }

      const intrinsicSize = getMediaNaturalSize(media);
      const intrinsicWidth = intrinsicSize.width;
      const intrinsicHeight = intrinsicSize.height;
      const naturalWidth =
        intrinsicWidth ||
        frameImageNaturalSize.width ||
        currentFrame?.captureWidth ||
        position.width;
      const naturalHeight =
        intrinsicHeight ||
        frameImageNaturalSize.height ||
        currentFrame?.captureHeight ||
        position.height;
      if (!naturalWidth || !naturalHeight) {
        return null;
      }

      const normalizedX = relX / position.width;
      const normalizedY = relY / position.height;
      const captureX = Math.min(Math.max(normalizedX * naturalWidth, 0), naturalWidth);
      const captureY = Math.min(Math.max(normalizedY * naturalHeight, 0), naturalHeight);
      const isLiveWebRtcVideo =
        media instanceof HTMLVideoElement && media.videoWidth > 0 && media.videoHeight > 0;

      const clampValue = (value: number, max: number) => Math.min(Math.max(value, 0), max);
      const coords: InteractionCoordinateSet = {};
      if (registeredAppDevice) {
        return {
          windowNormalized: {
            x: Math.round(clampValue(normalizedX, 1) * WEBRTC_NORMALIZED_WINDOW_UNITS),
            y: Math.round(clampValue(normalizedY, 1) * WEBRTC_NORMALIZED_WINDOW_UNITS),
          },
        };
      }

      if (isLiveWebRtcVideo && streamType === 'desktop') {
        const displayWidth =
          typeof currentFrame?.displayBounds?.width === 'number' &&
          Number.isFinite(currentFrame.displayBounds.width) &&
          currentFrame.displayBounds.width > 0
            ? currentFrame.displayBounds.width
            : typeof currentFrame?.viewportWidth === 'number' &&
                Number.isFinite(currentFrame.viewportWidth) &&
                currentFrame.viewportWidth > 0
              ? currentFrame.viewportWidth
              : naturalWidth;
        const displayHeight =
          typeof currentFrame?.displayBounds?.height === 'number' &&
          Number.isFinite(currentFrame.displayBounds.height) &&
          currentFrame.displayBounds.height > 0
            ? currentFrame.displayBounds.height
            : typeof currentFrame?.viewportHeight === 'number' &&
                Number.isFinite(currentFrame.viewportHeight) &&
                currentFrame.viewportHeight > 0
              ? currentFrame.viewportHeight
              : naturalHeight;

        const displayPoint = {
          x: Math.round(clampValue(normalizedX * displayWidth, displayWidth)),
          y: Math.round(clampValue(normalizedY * displayHeight, displayHeight)),
        };
        coords.display = displayPoint;

        const offsetX =
          typeof currentFrame?.displayBounds?.x === 'number' &&
          Number.isFinite(currentFrame.displayBounds.x)
            ? currentFrame.displayBounds.x
            : typeof currentFrame?.offsetX === 'number'
              ? currentFrame.offsetX
              : undefined;
        const offsetY =
          typeof currentFrame?.displayBounds?.y === 'number' &&
          Number.isFinite(currentFrame.displayBounds.y)
            ? currentFrame.displayBounds.y
            : typeof currentFrame?.offsetY === 'number'
              ? currentFrame.offsetY
              : undefined;
        if (offsetX !== undefined || offsetY !== undefined) {
          coords.screen = {
            x: Math.round(displayPoint.x + (offsetX ?? 0)),
            y: Math.round(displayPoint.y + (offsetY ?? 0)),
          };
        }

        if (shouldLogInputDebug()) {
          const mediaRect = media.getBoundingClientRect();
          logInputDebug('coordinateMapping.liveDesktop', {
            client: { x: clientX, y: clientY },
            relative: {
              x: roundDebugNumber(relX),
              y: roundDebugNumber(relY),
              width: roundDebugNumber(position.width),
              height: roundDebugNumber(position.height),
            },
            normalized: {
              x: roundDebugNumber(normalizedX),
              y: roundDebugNumber(normalizedY),
            },
            mediaRect: {
              left: roundDebugNumber(mediaRect.left),
              top: roundDebugNumber(mediaRect.top),
              width: roundDebugNumber(mediaRect.width),
              height: roundDebugNumber(mediaRect.height),
            },
            video: {
              width: media.videoWidth,
              height: media.videoHeight,
            },
            display: {
              width: displayWidth,
              height: displayHeight,
              offsetX,
              offsetY,
            },
            coords,
          });
        }

        return coords;
      }

      if (!currentFrame || (isLiveWebRtcVideo && streamType !== 'desktop')) {
        const directPoint = {
          x: Math.round(clampValue(captureX, naturalWidth)),
          y: Math.round(clampValue(captureY, naturalHeight)),
        };
        if (streamType === 'desktop') {
          coords.display = directPoint;
        } else if (streamType === 'app') {
          coords.window = directPoint;
        } else {
          coords.viewport = directPoint;
        }
        return coords;
      }

      const devicePixelRatio =
        typeof currentFrame.devicePixelRatio === 'number' && currentFrame.devicePixelRatio > 0
          ? currentFrame.devicePixelRatio
          : 1;
      const resolveDimension = (value?: number | null, fallback?: number): number => {
        if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
          return value;
        }
        if (typeof fallback === 'number' && Number.isFinite(fallback) && fallback > 0) {
          return fallback;
        }
        return 0;
      };

      const surfaceWidth = resolveDimension(
        currentFrame.displayBounds?.width,
        currentFrame.viewportWidth ?? naturalWidth
      );
      const surfaceHeight = resolveDimension(
        currentFrame.displayBounds?.height,
        currentFrame.viewportHeight ?? naturalHeight
      );
      const encodedSurfaceWidth =
        streamType === 'desktop' && surfaceWidth ? surfaceWidth * devicePixelRatio : naturalWidth;
      const encodedSurfaceHeight =
        streamType === 'desktop' && surfaceHeight
          ? surfaceHeight * devicePixelRatio
          : naturalHeight;
      const sourceEncodedWidth =
        isLiveWebRtcVideo && streamType !== 'desktop'
          ? naturalWidth
          : streamType === 'desktop'
            ? resolveDimension(currentFrame.captureWidth, encodedSurfaceWidth || naturalWidth)
            : encodedSurfaceWidth || naturalWidth;
      const sourceEncodedHeight =
        isLiveWebRtcVideo && streamType !== 'desktop'
          ? naturalHeight
          : streamType === 'desktop'
            ? resolveDimension(currentFrame.captureHeight, encodedSurfaceHeight || naturalHeight)
            : encodedSurfaceHeight || naturalHeight;
      const encodedContentRect =
        isLiveWebRtcVideo && streamType !== 'desktop'
          ? {
              left: 0,
              top: 0,
              width: naturalWidth,
              height: naturalHeight,
            }
          : streamType === 'desktop' &&
              sourceEncodedWidth > 0 &&
              sourceEncodedHeight > 0 &&
              naturalWidth > 0 &&
              naturalHeight > 0
            ? getContainedMediaContentRect(
                {
                  left: 0,
                  top: 0,
                  right: naturalWidth,
                  bottom: naturalHeight,
                  width: naturalWidth,
                  height: naturalHeight,
                },
                { width: sourceEncodedWidth, height: sourceEncodedHeight }
              )
            : {
                left: 0,
                top: 0,
                width: encodedSurfaceWidth || naturalWidth,
                height: encodedSurfaceHeight || naturalHeight,
              };
      const activeCaptureX = Math.min(
        Math.max(captureX - encodedContentRect.left, 0),
        encodedContentRect.width || sourceEncodedWidth || naturalWidth
      );
      const activeCaptureY = Math.min(
        Math.max(captureY - encodedContentRect.top, 0),
        encodedContentRect.height || sourceEncodedHeight || naturalHeight
      );

      const viewportWidth = resolveDimension(
        currentFrame.viewportWidth,
        (sourceEncodedWidth || naturalWidth) / devicePixelRatio
      );
      const viewportHeight = resolveDimension(
        currentFrame.viewportHeight,
        (sourceEncodedHeight || naturalHeight) / devicePixelRatio
      );
      if (viewportWidth && viewportHeight) {
        coords.viewport = {
          x: Math.round(
            clampValue(
              ((activeCaptureX / (encodedContentRect.width || sourceEncodedWidth || naturalWidth)) *
                (sourceEncodedWidth || naturalWidth)) /
                devicePixelRatio,
              viewportWidth
            )
          ),
          y: Math.round(
            clampValue(
              ((activeCaptureY /
                (encodedContentRect.height || sourceEncodedHeight || naturalHeight)) *
                (sourceEncodedHeight || naturalHeight)) /
                devicePixelRatio,
              viewportHeight
            )
          ),
        };
      }

      if (surfaceWidth && surfaceHeight) {
        const coordinateSurfaceWidth =
          encodedContentRect.width || sourceEncodedWidth || naturalWidth;
        const coordinateSurfaceHeight =
          encodedContentRect.height || sourceEncodedHeight || naturalHeight;
        const rounded = {
          x: Math.round(
            clampValue((activeCaptureX / coordinateSurfaceWidth) * surfaceWidth, surfaceWidth)
          ),
          y: Math.round(
            clampValue((activeCaptureY / coordinateSurfaceHeight) * surfaceHeight, surfaceHeight)
          ),
        };

        if (streamType === 'desktop') {
          coords.display = rounded;
        } else if (streamType === 'app') {
          coords.window = rounded;
        }

        const offsetX =
          typeof currentFrame.displayBounds?.x === 'number' &&
          Number.isFinite(currentFrame.displayBounds.x)
            ? currentFrame.displayBounds.x
            : typeof currentFrame.offsetX === 'number'
              ? currentFrame.offsetX
              : undefined;
        const offsetY =
          typeof currentFrame.displayBounds?.y === 'number' &&
          Number.isFinite(currentFrame.displayBounds.y)
            ? currentFrame.displayBounds.y
            : typeof currentFrame.offsetY === 'number'
              ? currentFrame.offsetY
              : undefined;
        if (offsetX !== undefined || offsetY !== undefined) {
          coords.screen = {
            x: Math.round(rounded.x + (offsetX ?? 0)),
            y: Math.round(rounded.y + (offsetY ?? 0)),
          };
        }
      }

      if (shouldLogInputDebug()) {
        const now = Date.now();
        if (now - lastCoordinateDebugLoggedAtRef.current >= INPUT_COORDINATE_DEBUG_INTERVAL_MS) {
          lastCoordinateDebugLoggedAtRef.current = now;
          const mediaRect = media.getBoundingClientRect();
          logInputDebug('coordinateMapping', {
            streamType,
            desktopDisplayId,
            client: { x: clientX, y: clientY },
            relative: {
              x: roundDebugNumber(relX),
              y: roundDebugNumber(relY),
              width: roundDebugNumber(position.width),
              height: roundDebugNumber(position.height),
            },
            mediaRect: {
              left: roundDebugNumber(mediaRect.left),
              top: roundDebugNumber(mediaRect.top),
              width: roundDebugNumber(mediaRect.width),
              height: roundDebugNumber(mediaRect.height),
            },
            natural: {
              width: naturalWidth,
              height: naturalHeight,
              intrinsicWidth,
              intrinsicHeight,
              frameImageWidth: frameImageNaturalSize.width,
              frameImageHeight: frameImageNaturalSize.height,
            },
            frame: currentFrame
              ? {
                  captureWidth: currentFrame.captureWidth,
                  captureHeight: currentFrame.captureHeight,
                  viewportWidth: currentFrame.viewportWidth,
                  viewportHeight: currentFrame.viewportHeight,
                  displayBounds: currentFrame.displayBounds,
                  devicePixelRatio,
                }
              : null,
            encoded: {
              encodedSurfaceWidth,
              encodedSurfaceHeight,
              sourceEncodedWidth,
              sourceEncodedHeight,
              contentRect: {
                left: roundDebugNumber(encodedContentRect.left),
                top: roundDebugNumber(encodedContentRect.top),
                width: roundDebugNumber(encodedContentRect.width),
                height: roundDebugNumber(encodedContentRect.height),
              },
              activeCaptureX: roundDebugNumber(activeCaptureX),
              activeCaptureY: roundDebugNumber(activeCaptureY),
            },
            coords,
          });
        }
      }

      return coords.viewport || coords.window || coords.display || coords.screen ? coords : null;
    },
    [
      currentFrame,
      desktopDisplayId,
      frameImageNaturalSize.height,
      frameImageNaturalSize.width,
      getMediaClientPosition,
      getMediaNaturalSize,
      registeredAppDevice,
      streamType,
      webRtcVideoRef,
    ]
  );

  const resolveInteractionPoints = useCallback(
    (coordSet: InteractionCoordinateSet | null): ResolvedInteractionTarget => {
      if (!coordSet) {
        return { target: null, screen: null, coordinateSystem: 'screen' };
      }

      const screenPoint =
        coordSet.screen ?? coordSet.display ?? coordSet.window ?? coordSet.viewport ?? null;

      if (streamType === 'desktop') {
        // A full-desktop stream owns the global input seat. Resolve the display offset while
        // mapping the decoded frame, then send one absolute screen point end to end. Re-resolving
        // a display- or window-relative point in the runtime can use stale capture metadata and
        // shift a Dock click into a neighboring application.
        return {
          target: screenPoint,
          screen: screenPoint,
          coordinateSystem: 'screen',
        };
      }

      if (prefersBrowserViewportCoordinates && coordSet.viewport) {
        return {
          target: coordSet.viewport,
          screen: screenPoint,
          coordinateSystem: 'viewport',
        };
      }

      if (coordSet.windowNormalized) {
        return { target: coordSet.windowNormalized, screen: null, coordinateSystem: 'windowNormalized' };
      }

      if (coordSet.window) {
        return {
          target: coordSet.window,
          screen: screenPoint,
          coordinateSystem: 'window',
        };
      }

      if (coordSet.viewport) {
        return {
          target: coordSet.viewport,
          screen: screenPoint,
          coordinateSystem: 'viewport',
        };
      }

      return {
        target: screenPoint,
        screen: screenPoint,
        coordinateSystem: 'screen',
      };
    },
    [desktopDisplayId, prefersBrowserViewportCoordinates, streamType]
  );

  const convertContainerPointToTarget = useCallback(
    (localX: number, localY: number): ResolvedInteractionTarget => {
      const containerRect = interactiveContainerRef.current?.getBoundingClientRect();
      if (!containerRect) {
        return { target: null, screen: null, coordinateSystem: 'screen' };
      }
      const coords = convertToVideoCoordinates(
        containerRect.left + localX,
        containerRect.top + localY
      );
      return resolveInteractionPoints(coords);
    },
    [convertToVideoCoordinates, resolveInteractionPoints]
  );

  // Coalesce trackpad cursor updates and move sends using RAF to avoid layout thrashing
  // and excessive state updates / React renders during fast mouse movement (common source of "laggy" feel).
  const trackpadRafRef = useRef<number | null>(null);
  const pendingTrackpadDeltaRef = useRef({ x: 0, y: 0 });

  const flushTrackpadCursor = useCallback(() => {
    trackpadRafRef.current = null;
    const delta = pendingTrackpadDeltaRef.current;
    if (delta.x === 0 && delta.y === 0) return;

    const containerRect = interactiveContainerRef.current?.getBoundingClientRect();
    if (!containerRect || containerRect.width <= 0 || containerRect.height <= 0) {
      pendingTrackpadDeltaRef.current = { x: 0, y: 0 };
      return;
    }

    const nativeCursorPoint = nativeCursorPointRef.current;
    nativeCursorPointRef.current = null;
    setLocalCursorOverlay(prev => {
      let originX = prev.visible ? prev.x : containerRect.width / 2;
      let originY = prev.visible ? prev.y : containerRect.height / 2;
      if (nativeCursorPoint) {
        originX = nativeCursorPoint.x - containerRect.left;
        originY = nativeCursorPoint.y - containerRect.top;
      }
      const nextX = Math.min(Math.max(originX + delta.x, 0), containerRect.width);
      const nextY = Math.min(Math.max(originY + delta.y, 0), containerRect.height);
      const { target, coordinateSystem } = convertContainerPointToTarget(nextX, nextY);
      if (
        target &&
        isInteractive &&
        interaction.isReady &&
        !shouldSuppressHoverAfterRecentKeyboard(lastKeyboardInputForwardedAtRef.current)
      ) {
        // Send the latest position; the host coalesces high-rate move input before dispatch.
        void interaction.move({
          x: target.x,
          y: target.y,
          coordinateSystem,
        });
      }
      return {
        visible: true,
        x: nextX,
        y: nextY,
        pressed: false,
        pulseKey: prev.pulseKey,
        cursorShape: prev.cursorShape,
        source: 'trackpad',
      };
    });

    pendingTrackpadDeltaRef.current = { x: 0, y: 0 };
  }, [convertContainerPointToTarget, interaction, isInteractive]);

  const moveTrackpadCursor = useCallback(
    (deltaX: number, deltaY: number) => {
      pendingTrackpadDeltaRef.current.x += deltaX;
      pendingTrackpadDeltaRef.current.y += deltaY;

      if (trackpadRafRef.current == null) {
        trackpadRafRef.current = window.requestAnimationFrame(flushTrackpadCursor);
      }
    },
    [flushTrackpadCursor]
  );

  const cancelPendingMouseDrag = useCallback(() => {
    if (pendingMouseDragFrameRef.current != null) {
      window.cancelAnimationFrame(pendingMouseDragFrameRef.current);
      pendingMouseDragFrameRef.current = null;
    }
    pendingMouseDragEventRef.current = null;
  }, []);

  const flushPendingMouseDrag = useCallback(() => {
    pendingMouseDragFrameRef.current = null;
    const pending = pendingMouseDragEventRef.current;
    pendingMouseDragEventRef.current = null;
    if (!pending || !interactionRef.current.isReady) {
      return;
    }
    void interactionRef.current.mouseDrag(pending);
  }, []);

  const flushPendingMouseDragReliably = useCallback(() => {
    if (pendingMouseDragFrameRef.current != null) {
      window.cancelAnimationFrame(pendingMouseDragFrameRef.current);
      pendingMouseDragFrameRef.current = null;
    }
    const pending = pendingMouseDragEventRef.current;
    pendingMouseDragEventRef.current = null;
    if (!pending || !interactionRef.current.isReady) {
      return;
    }
    try {
      void interactionRef.current.mouseDrag({ ...pending, reliable: true });
    } catch {
      // Keep the let-go path moving even if the last drag sample cannot be sent.
    }
  }, []);

  const queueMouseDrag = useCallback(
    (event: {
      x: number;
      y: number;
      clickType?: 'left' | 'right';
      coordinateSystem: WebRtcInputCoordinateSystem;
    }) => {
      remoteButtonDownPointRef.current = {
        x: event.x,
        y: event.y,
        coordinateSystem: event.coordinateSystem,
      };
      pendingMouseDragEventRef.current = {
        x: event.x,
        y: event.y,
        clickType: event.clickType ?? 'left',
        coordinateSystem: event.coordinateSystem,
      };
      if (pendingMouseDragFrameRef.current != null) {
        return;
      }
      pendingMouseDragFrameRef.current = window.requestAnimationFrame(flushPendingMouseDrag);
    },
    [flushPendingMouseDrag]
  );

  const getTouchClickType = useCallback(
    (): 'left' | 'right' => (pointerMode === 'trackpad' ? 'right' : 'left'),
    [pointerMode]
  );

  const suppressNextSyntheticClick = useCallback(() => {
    suppressClickUntilRef.current = Date.now() + 350;
  }, []);

  const shouldDeferSingleTouchToPointerPath = useCallback(
    (touchCount: number): boolean => touchCount < 2 && pointerCaptureRef.current != null,
    []
  );

  const triggerInteractionClick = useCallback(
    (clientX: number, clientY: number, clickType: 'left' | 'double' | 'right', reason: string) => {
      if (!isInteractive || !interaction.isReady) {
        return;
      }

      const coords = convertToVideoCoordinates(clientX, clientY);
      const { target, coordinateSystem } = resolveInteractionPoints(coords);
      if (!target || !acquireRemoteKeyboardOwnership()) {
        return;
      }

      void interaction.click({
        x: target.x,
        y: target.y,
        clickType,
        reason,
        coordinateSystem,
      });
    },
    [
      acquireRemoteKeyboardOwnership,
      convertToVideoCoordinates,
      interaction,
      isInteractive,
      resolveInteractionPoints,
    ]
  );

  const clearPendingTouchTap = useCallback(() => {
    if (pendingTouchTapTimerRef.current != null) {
      window.clearTimeout(pendingTouchTapTimerRef.current);
      pendingTouchTapTimerRef.current = null;
    }
    pendingTouchTapRef.current = null;
  }, []);

  const handleClick = useCallback(
    (event: MouseEvent<HTMLDivElement>) => {
      if (!isInteractive || !interaction.isReady) {
        return;
      }
      focusKeyboardCapture();
      if (event.detail >= 2) {
        return;
      }
      // Desktop mouseup and touch handlers already commit physical gestures.
      // Keep click-only activations (for example assistive input) available.
      if (Date.now() < suppressClickUntilRef.current ||
          (streamType === 'desktop' && event.detail > 0)) {
        return;
      }
      triggerInteractionClick(
        event.clientX,
        event.clientY,
        event.button === 2 ? 'right' : 'left',
        'User click'
      );
    },
    [
      focusKeyboardCapture,
      interaction,
      isInteractive,
      streamType,
      triggerInteractionClick,
    ]
  );

  const handlePointerEnter = useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      if (!isInteractive || !interaction.isReady) {
        return;
      }
      if (isLocalEditableElementFocused(keyboardCaptureInputRef.current)) {
        return;
      }
      lastPointerActivityRef.current = Date.now();
      updateLocalCursorOverlay(event.clientX, event.clientY, {
        visible: true,
        pressed: event.buttons === 1,
        source: event.pointerType === 'touch' ? 'touch' : 'mouse',
      });
      updateHoverFocus(true);
    },
    [interaction.isReady, isInteractive, updateLocalCursorOverlay, updateHoverFocus]
  );

  const handleMouseDown = useCallback(
    (event: MouseEvent<HTMLDivElement>) => {
      if (!isInteractive || !interaction.isReady || event.button !== 0) {
        return;
      }
      focusKeyboardCapture();
      acquireRemoteKeyboardOwnership();
      lastPointerActivityRef.current = Date.now();
      if (mouseFallbackButtonDownRef.current) {
        const releasePoint = remoteButtonDownPointRef.current;
        flushPendingMouseDragReliably();
        mouseFallbackButtonDownRef.current = false;
        remoteButtonDownPointRef.current = null;
        if (releasePoint && interactionRef.current.isReady) {
          void interactionRef.current.mouseUp({
            x: releasePoint.x,
            y: releasePoint.y,
            clickType: 'left',
            coordinateSystem: releasePoint.coordinateSystem,
          });
        }
      }
      logInputDebug('mouseDown', {
        button: event.button,
        buttons: event.buttons,
        clientX: event.clientX,
        clientY: event.clientY,
        ready: interaction.isReady,
      });
      mouseDragStartRef.current = {
        x: event.clientX,
        y: event.clientY,
      };
      pointerDragMovedRef.current = false;
      mouseFallbackButtonDownRef.current = false;
      suppressNextDoubleClickRef.current = false;
      const coords = convertToVideoCoordinates(event.clientX, event.clientY);
      const { target, coordinateSystem } = resolveInteractionPoints(coords);
      if (!target) {
        mouseDragStartRef.current = null;
        return;
      }
      pointerDragLastTargetRef.current = {
        x: target.x,
        y: target.y,
        coordinateSystem,
      };
    },
    [
      acquireRemoteKeyboardOwnership,
      convertToVideoCoordinates,
      flushPendingMouseDragReliably,
      focusKeyboardCapture,
      interaction,
      isInteractive,
      resolveInteractionPoints,
    ]
  );

  const handleMouseMove = useCallback(
    (event: MouseEvent<HTMLDivElement>) => {
      if (!isInteractive) {
        return;
      }
      lastPointerActivityRef.current = Date.now();
      updateHoverFocus(true);
      if (mouseFallbackButtonDownRef.current && (event.buttons & 1) === 0) {
        const releasePoint = remoteButtonDownPointRef.current;
        flushPendingMouseDragReliably();
        mouseFallbackButtonDownRef.current = false;
        mouseDragStartRef.current = null;
        pointerDragMovedRef.current = false;
        remoteButtonDownPointRef.current = null;
        if (releasePoint && interactionRef.current.isReady) {
          logInputDebug('mouseMove.releaseMissedMouseUp', {
            x: releasePoint.x,
            y: releasePoint.y,
            coordinateSystem: releasePoint.coordinateSystem,
          });
          void interactionRef.current.mouseUp({
            x: releasePoint.x,
            y: releasePoint.y,
            clickType: 'left',
            coordinateSystem: releasePoint.coordinateSystem,
          });
        }
        pointerDragLastTargetRef.current = null;
        updateLocalCursorOverlay(event.clientX, event.clientY, { visible: true, pressed: false });
        return;
      }
      // Chrome emits a mousemove for the same physical motion after pointermove.
      // The pointer handler already forwarded it; this handler is a fallback for
      // browsers that stop producing pointer events.
      if (
        lastNativeMousePointerMoveAtRef.current > 0 &&
        Date.now() - lastNativeMousePointerMoveAtRef.current < NATIVE_MOUSE_POINTER_MOVE_GRACE_MS
      ) {
        return;
      }
      if (event.buttons !== 0 && !mouseDragStartRef.current) return;
      updateLocalCursorOverlay(event.clientX, event.clientY, {
        visible: true,
        pressed: event.buttons === 1 || mouseFallbackButtonDownRef.current,
        source: 'mouse',
      });
      if (!mouseDragStartRef.current || (event.buttons & 1) === 0) {
        if (shouldSuppressHoverAfterRecentKeyboard(lastKeyboardInputForwardedAtRef.current)) {
          return;
        }
        if (interaction.isReady) {
          const coords = convertToVideoCoordinates(event.clientX, event.clientY);
          const { target, coordinateSystem } = resolveInteractionPoints(coords);
          if (target) {
            pointerDragLastTargetRef.current = {
              x: target.x,
              y: target.y,
              coordinateSystem,
            };
            void interaction.move({
              x: target.x,
              y: target.y,
              coordinateSystem,
            });
          }
        }
        return;
      }
      const deltaX = event.clientX - mouseDragStartRef.current.x;
      const deltaY = event.clientY - mouseDragStartRef.current.y;
      if (Math.hypot(deltaX, deltaY) > 3) {
        pointerDragMovedRef.current = true;
        logInputDebug('mouseMove.dragThreshold', {
          clientX: event.clientX,
          clientY: event.clientY,
          deltaX,
          deltaY,
        });
      }
      if (
        !atomicPointer &&
        pointerDragMovedRef.current &&
        !mouseFallbackButtonDownRef.current &&
        interaction.isReady
      ) {
        const startCoords = convertToVideoCoordinates(
          mouseDragStartRef.current.x,
          mouseDragStartRef.current.y
        );
        const { target: startTarget, coordinateSystem: startCoordinateSystem } =
          resolveInteractionPoints(startCoords);
        if (startTarget) {
          pointerDragLastTargetRef.current = {
            x: startTarget.x,
            y: startTarget.y,
            coordinateSystem: startCoordinateSystem,
          };
          lastDesktopPrimaryClickRef.current = null;
          mouseFallbackButtonDownRef.current = true;
          remoteButtonDownPointRef.current = {
            x: startTarget.x,
            y: startTarget.y,
            coordinateSystem: startCoordinateSystem,
          };
          void interaction.mouseDown({
            x: startTarget.x,
            y: startTarget.y,
            clickType: 'left',
            coordinateSystem: startCoordinateSystem,
          });
        }
      }
      if (mouseFallbackButtonDownRef.current && interaction.isReady) {
        const coords = convertToVideoCoordinates(event.clientX, event.clientY);
        const { target, coordinateSystem } = resolveInteractionPoints(coords);
        if (target) {
          pointerDragLastTargetRef.current = {
            x: target.x,
            y: target.y,
            coordinateSystem,
          };
          queueMouseDrag({
            x: target.x,
            y: target.y,
            clickType: 'left',
            coordinateSystem,
          });
        }
      }
    },
    [
      atomicPointer,
      convertToVideoCoordinates,
      flushPendingMouseDragReliably,
      interaction,
      isInteractive,
      queueMouseDrag,
      resolveInteractionPoints,
      updateHoverFocus,
      updateLocalCursorOverlay,
    ]
  );

  const releaseActiveRemoteMouseButton = useCallback(
    (reason: string, clientX?: number, clientY?: number, commitDrag = false): boolean => {
      const touchDragStart = touchDragStartRef.current;
      const hadActiveDown =
        pointerMouseButtonDownRef.current ||
        mouseFallbackButtonDownRef.current ||
        touchDragStart?.active === true;
      if (!hadActiveDown) {
        return false;
      }

      // Never use hover lastTarget. That is the current cursor and would finish
      // a leftover resize at the next click instead of the last drag point.
      const lastButtonPoint = remoteButtonDownPointRef.current;
      const nativeDesktop = streamType === 'desktop' && !registeredDeviceId;
      const endpoint =
        nativeDesktop && commitDrag && typeof clientX === 'number' && typeof clientY === 'number'
          ? resolveInteractionPoints(convertToVideoCoordinates(clientX, clientY))
          : null;
      const releaseTarget = endpoint?.target
        ? { x: endpoint.target.x, y: endpoint.target.y, coordinateSystem: endpoint.coordinateSystem }
        : lastButtonPoint && typeof lastButtonPoint.x === 'number'
          ? lastButtonPoint
          : touchDragStart && typeof touchDragStart.x === 'number'
            ? {
                x: touchDragStart.x,
                y: touchDragStart.y,
                coordinateSystem: touchDragStart.coordinateSystem,
              }
            : null;

      const currentInteraction = interactionRef.current;
      if (nativeDesktop) {
        cancelPendingMouseDrag();
      } else {
        flushPendingMouseDragReliably();
      }
      suppressNextSyntheticClick();
      try {
        if (releaseTarget && currentInteraction.isReady) {
          if (commitDrag && nativeDesktop) {
            // Replay only the terminal position on the ordered lane. The last
            // animation frame may have already been skipped under backpressure.
            void currentInteraction.mouseDrag({ ...releaseTarget, clickType: 'left', reliable: true });
          }
          logInputDebug('releaseActiveRemoteMouseButton', {
            reason,
            x: releaseTarget.x,
            y: releaseTarget.y,
            coordinateSystem: releaseTarget.coordinateSystem,
          });
          void currentInteraction.mouseUp({
            x: releaseTarget.x,
            y: releaseTarget.y,
            clickType: 'left',
            coordinateSystem: releaseTarget.coordinateSystem,
          });
        }
      } catch {
        // Never let overlay/coordinate failures keep the remote button held.
      } finally {
        pointerMouseButtonDownRef.current = false;
        mouseFallbackButtonDownRef.current = false;
        mouseDragStartRef.current = null;
        pointerDragStartRef.current = null;
        pointerDragStartClientRef.current = null;
        pointerDragLastTargetRef.current = null;
        remoteButtonDownPointRef.current = null;
        pointerCaptureRef.current = null;
        pointerDragMovedRef.current = false;
        touchDragStartRef.current = null;
        if (touchDragHoldTimerRef.current != null) {
          window.clearTimeout(touchDragHoldTimerRef.current);
          touchDragHoldTimerRef.current = null;
        }
      }
      if (typeof clientX === 'number' && typeof clientY === 'number') {
        try {
          updateLocalCursorOverlay(clientX, clientY, {
            visible: true,
            pressed: false,
          });
        } catch {
          setLocalCursorOverlay(prev => (prev.pressed ? { ...prev, pressed: false } : prev));
        }
      } else {
        setLocalCursorOverlay(prev => (prev.pressed ? { ...prev, pressed: false } : prev));
      }
      return true;
    },
    [
      cancelPendingMouseDrag,
      convertToVideoCoordinates,
      flushPendingMouseDragReliably,
      registeredDeviceId,
      resolveInteractionPoints,
      streamType,
      suppressNextSyntheticClick,
      updateLocalCursorOverlay,
    ]
  );

  const handleMouseUp = useCallback(
    (event: MouseEvent<HTMLDivElement>) => {
      if (event.button !== 0) return;
      const hadStreamingButtonDown =
        pointerMouseButtonDownRef.current || mouseFallbackButtonDownRef.current;
      if (hadStreamingButtonDown) {
        // Click-and-hold already sent mouseDown. The let-go path must send mouseUp
        // even when the data channel blips or the pointer left the video.
        preventDefaultIfAllowed(event);
        event.stopPropagation();
        releaseActiveRemoteMouseButton('mouseup streaming', event.clientX, event.clientY, true);
        return;
      }
      if (!isInteractive || !interaction.isReady) {
        mouseDragStartRef.current = null;
        return;
      }
      const start = mouseDragStartRef.current;
      mouseDragStartRef.current = null;
      flushPendingMouseDragReliably();
      if (!start || event.button !== 0) {
        logInputDebug('mouseUp.noStart', {
          hasStart: Boolean(start),
          button: event.button,
          ready: interaction.isReady,
        });
        return;
      }
      const delta = Math.hypot(event.clientX - start.x, event.clientY - start.y);
      const startCoords = convertToVideoCoordinates(start.x, start.y);
      const endCoords = convertToVideoCoordinates(event.clientX, event.clientY);
      const { target: startTarget } = resolveInteractionPoints(startCoords);
      const { target: endTarget, coordinateSystem } = resolveInteractionPoints(endCoords);
      if (!startTarget || !endTarget) {
        logInputDebug('mouseUp.noTarget', {
          startCoords,
          endCoords,
          hasStartTarget: Boolean(startTarget),
          hasEndTarget: Boolean(endTarget),
        });
        return;
      }
      if (delta <= 3) {
        logInputDebug('mouseUp.clickDistance', { delta });
        preventDefaultIfAllowed(event);
        event.stopPropagation();
        suppressNextSyntheticClick();
        if (streamType === 'desktop' || atomicPointer) {
          if (!acquireRemoteKeyboardOwnership()) {
            return;
          }
          const now = Date.now();
          const lastClick = lastDesktopPrimaryClickRef.current;
          const isDoubleClick =
            lastClick != null &&
            now - lastClick.timestamp <= DESKTOP_DOUBLE_CLICK_MAX_INTERVAL_MS &&
            lastClick.coordinateSystem === coordinateSystem &&
            Math.hypot(startTarget.x - lastClick.x, startTarget.y - lastClick.y) <=
              DESKTOP_DOUBLE_CLICK_MAX_DISTANCE_PX;
          lastDesktopPrimaryClickRef.current = isDoubleClick
            ? null
            : {
                x: startTarget.x,
                y: startTarget.y,
                coordinateSystem,
                timestamp: now,
              };
          if (isDoubleClick) {
            suppressNextDoubleClickRef.current = true;
          }
          void interaction.click({
            x: startTarget.x,
            y: startTarget.y,
            clickType: isDoubleClick ? 'double' : 'left',
            reason: isDoubleClick ? 'User double-click' : 'User click',
            coordinateSystem,
          });
        } else {
          void interaction.mouseDown({
            x: endTarget.x,
            y: endTarget.y,
            clickType: 'left',
            coordinateSystem,
          });
          window.setTimeout(() => {
            void interactionRef.current.mouseUp({
              x: endTarget.x,
              y: endTarget.y,
              clickType: 'left',
              coordinateSystem,
            });
          }, 16);
        }
        return;
      }
      lastDesktopPrimaryClickRef.current = null;
      logInputDebug('mouseUp.drag', {
        fromX: startTarget.x,
        fromY: startTarget.y,
        toX: endTarget.x,
        toY: endTarget.y,
        coordinateSystem,
      });
      preventDefaultIfAllowed(event);
      event.stopPropagation();
      suppressNextSyntheticClick();
      pointerDragMovedRef.current = false;
      void interaction.drag({
        fromX: startTarget.x,
        fromY: startTarget.y,
        toX: endTarget.x,
        toY: endTarget.y,
        coordinateSystem,
      });
    },
    [
      acquireRemoteKeyboardOwnership,
      atomicPointer,
      convertToVideoCoordinates,
      flushPendingMouseDragReliably,
      interaction,
      isInteractive,
      releaseActiveRemoteMouseButton,
      resolveInteractionPoints,
      suppressNextSyntheticClick,
      streamType,
    ]
  );

  const handlePointerLeave = useCallback(() => {
    if (registeredNativeDevice) {
      hideLocalCursorOverlay();
    }
    if (pointerCaptureRef.current != null) {
      return;
    }
    updateHoverFocus(false);
  }, [hideLocalCursorOverlay, registeredNativeDevice, updateHoverFocus]);

  const handlePointerDown = useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      recordNativeInputStage('pointer-down', { interactive: isInteractive, ready: interaction.isReady, bound: Boolean(sessionId), peer: Boolean(webrtcSessionId), reliable: webRtcInputReliableChannelRef.current?.readyState === 'open' });
      if (!isInteractive) {
        return;
      }
      if (event.pointerType === 'touch') {
        if (event.isPrimary !== false) {
          touchDragAtomicFallbackRef.current = false;
        }
        // A primary pointer starts a new touch sequence. Recover if iOS omitted
        // the terminal event for the previous sequence during reconnect,
        // rotation, or replacement of the interactive container.
        if (
          event.isPrimary !== false &&
          (suppressRemoteTouchPointerUntilReleaseRef.current ||
            activeTouchPointerIdsRef.current.size > 0)
        ) {
          releaseActiveRemoteMouseButton(
            'stale touch sequence before primary pointer start',
            event.clientX,
            event.clientY
          );
          resetTrackedTouchSequence();
          pointerCaptureRef.current = null;
        }
        activeTouchPointerIdsRef.current.add(event.pointerId);
        if (
          suppressRemoteTouchPointerUntilReleaseRef.current ||
          event.isPrimary === false ||
          activeTouchPointerIdsRef.current.size >= 2
        ) {
          suppressRemoteTouchPointerUntilReleaseRef.current = true;
          touchDragAtomicFallbackRef.current = false;
          cancelPendingMouseDrag();
          suppressNextSyntheticClick();
          releaseActiveRemoteMouseButton('multi-touch pointer start', event.clientX, event.clientY);
          preventDefaultIfAllowed(event);
          event.stopPropagation();
          return;
        }
        lastPointerActivityRef.current = Date.now();
        interactiveContainerRef.current?.focus();
        updateHoverFocus(true);
        updateLocalCursorOverlay(event.clientX, event.clientY, {
          visible: true,
          pressed: false,
          source: 'touch',
        });
        pointerCaptureRef.current = event.pointerId;
        pointerDragStartClientRef.current = {
          pointerId: event.pointerId,
          x: event.clientX,
          y: event.clientY,
        };
        const coords = convertToVideoCoordinates(event.clientX, event.clientY);
        const { target, coordinateSystem } = resolveInteractionPoints(coords);
        pointerDragStartRef.current = target
          ? {
              x: target.x,
              y: target.y,
              coordinateSystem,
            }
          : null;
        pointerDragLastTargetRef.current = target
          ? {
              x: target.x,
              y: target.y,
              coordinateSystem,
            }
          : null;
        touchDragStartRef.current = target
          ? {
              x: target.x,
              y: target.y,
              coordinateSystem,
              clientX: event.clientX,
              clientY: event.clientY,
              active: false,
            }
          : null;
        pointerDragMovedRef.current = false;
        pointerMouseButtonDownRef.current = false;
        event.currentTarget.setPointerCapture?.(event.pointerId);
        if (touchDragHoldTimerRef.current != null) {
          window.clearTimeout(touchDragHoldTimerRef.current);
          touchDragHoldTimerRef.current = null;
        }
        // Do not send a remote button-down while touch intent is ambiguous. A
        // second finger can join at any point to begin a local pinch/pan, and a
        // down followed by cancellation is still interpreted remotely as a click.
        // Short stationary touches become one atomic click on pointer-up; moving
        // a single finger only moves the remote pointer without holding a button.
        preventDefaultIfAllowed(event);
        event.stopPropagation();
        return;
      }
      if (event.button !== 0 || event.isPrimary === false) return;
      const coords = convertToVideoCoordinates(event.clientX, event.clientY);
      const { target, coordinateSystem } = resolveInteractionPoints(coords);
      if (!target) return;
      pendingMoveEventRef.current = null;
      pendingVolatilePayloadRef.current = null;
      lastPointerActivityRef.current = Date.now();
      interactiveContainerRef.current?.focus();
      updateHoverFocus(true);
      // A missed let-go leaves the remote button held, so a later click (for
      // example on another window while a resize is still latched) must end the
      // previous drag before this new press starts.
      releaseActiveRemoteMouseButton('pointerdown ends stuck button', event.clientX, event.clientY);
      updateLocalCursorOverlay(event.clientX, event.clientY, {
        visible: true,
        pressed: true,
        pulse: true,
        source: 'mouse',
      });
      logInputDebug('pointerDown', {
        pointerId: event.pointerId,
        pointerType: event.pointerType,
        button: event.button,
        buttons: event.buttons,
        clientX: event.clientX,
        clientY: event.clientY,
        ready: interaction.isReady,
      });
      pointerCaptureRef.current = event.pointerId;
      pointerDragStartClientRef.current = {
        pointerId: event.pointerId,
        x: event.clientX,
        y: event.clientY,
      };
      pointerDragStartRef.current = { x: target.x, y: target.y, coordinateSystem };
      pointerDragLastTargetRef.current = pointerDragStartRef.current;
      pointerDragMovedRef.current = false;
      pointerMouseButtonDownRef.current = false;
      event.currentTarget.setPointerCapture?.(event.pointerId);
      if (
        pressReleaseDesktopPointer &&
        event.pointerType === 'mouse' &&
        interaction.isReady &&
        supportsInput('mouseDown') &&
        supportsInput('mouseUp') &&
        (window as { __AGLIT_ATOMIC_DESKTOP_CLICKS__?: boolean }).__AGLIT_ATOMIC_DESKTOP_CLICKS__ !== true
      ) {
        const now = Date.now();
        const lastClick = lastDesktopPrimaryClickRef.current;
        if (
          lastClick != null &&
          now - lastClick.timestamp <= DESKTOP_DOUBLE_CLICK_MAX_INTERVAL_MS &&
          lastClick.coordinateSystem === coordinateSystem &&
          Math.hypot(target.x - lastClick.x, target.y - lastClick.y) <= DESKTOP_DOUBLE_CLICK_MAX_DISTANCE_PX
        ) {
          // The second press of a double-click stays one atomic double click at
          // let-go: hosts need its click count, which a bare press cannot carry.
          lastDesktopPrimaryClickRef.current = { ...lastClick, timestamp: now };
        } else if (acquireRemoteKeyboardOwnership()) {
          lastDesktopPrimaryClickRef.current = { x: target.x, y: target.y, coordinateSystem, timestamp: now };
          pointerMouseButtonDownRef.current = true;
          remoteButtonDownPointRef.current = { x: target.x, y: target.y, coordinateSystem };
          void interaction.mouseDown({ x: target.x, y: target.y, clickType: 'left', coordinateSystem });
        }
      }
    },
    [
      acquireRemoteKeyboardOwnership,
      pressReleaseDesktopPointer,
      supportsInput,
      cancelPendingMouseDrag,
      convertToVideoCoordinates,
      interaction,
      isInteractive,
      releaseActiveRemoteMouseButton,
      resolveInteractionPoints,
      resetTrackedTouchSequence,
      updateLocalCursorOverlay,
      updateHoverFocus,
      suppressNextSyntheticClick,
    ]
  );

  const releaseActiveTouchMouseButton = useCallback(
    (clientX?: number, clientY?: number): boolean => {
      const touchDragStart = touchDragStartRef.current;
      const hadActiveDown = pointerMouseButtonDownRef.current || touchDragStart?.active === true;
      if (!hadActiveDown) {
        return false;
      }

      const coords =
        typeof clientX === 'number' && typeof clientY === 'number'
          ? convertToVideoCoordinates(clientX, clientY)
          : null;
      const { target, coordinateSystem } = resolveInteractionPoints(coords);
      const releaseTarget = target
        ? { x: target.x, y: target.y, coordinateSystem }
        : (pointerDragLastTargetRef.current ??
          (touchDragStart
            ? {
                x: touchDragStart.x,
                y: touchDragStart.y,
                coordinateSystem: touchDragStart.coordinateSystem,
              }
            : null));

      const currentInteraction = interactionRef.current;
      if (releaseTarget && currentInteraction.isReady) {
        if (streamType === 'desktop' && !registeredDeviceId) {
          cancelPendingMouseDrag();
          void currentInteraction.mouseDrag({ ...releaseTarget, clickType: 'left', reliable: true });
        } else {
          flushPendingMouseDragReliably();
        }
        void currentInteraction.mouseUp({
          x: releaseTarget.x,
          y: releaseTarget.y,
          clickType: 'left',
          coordinateSystem: releaseTarget.coordinateSystem,
        });
      }
      remoteButtonDownPointRef.current = null;
      pointerMouseButtonDownRef.current = false;
      if (touchDragStartRef.current) {
        touchDragStartRef.current.active = false;
      }
      if (typeof clientX === 'number' && typeof clientY === 'number') {
        updateLocalCursorOverlay(clientX, clientY, {
          visible: true,
          pressed: false,
        });
      }
      return true;
    },
    [
      cancelPendingMouseDrag,
      convertToVideoCoordinates,
      flushPendingMouseDragReliably,
      registeredDeviceId,
      resolveInteractionPoints,
      streamType,
      updateLocalCursorOverlay,
    ]
  );

  const handlePointerUp = useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      recordNativeInputStage('pointer-up', { interactive: isInteractive, ready: interaction.isReady, touch: event.pointerType === 'touch' });
      if (event.pointerType === 'touch') {
        const activeGesture = activeTouchGestureRef.current;
        const wasSuppressingRemoteTouch = suppressRemoteTouchPointerUntilReleaseRef.current;
        releaseTrackedTouchPointer(event.pointerId);
        const cleanupTouchPointer = () => {
          pointerDragStartRef.current = null;
          pointerDragStartClientRef.current = null;
          pointerMouseButtonDownRef.current = false;
          pointerDragLastTargetRef.current = null;
          pointerDragMovedRef.current = false;
          if (pointerCaptureRef.current === event.pointerId) {
            pointerCaptureRef.current = null;
            event.currentTarget.releasePointerCapture?.(event.pointerId);
          }
        };
        if (wasSuppressingRemoteTouch || activeGesture?.kind === 'two-finger') {
          suppressNextSyntheticClick();
          cleanupTouchPointer();
          if (activeTouchPointerIdsRef.current.size === 0) {
            resetTrackedTouchSequence();
          }
          preventDefaultIfAllowed(event);
          event.stopPropagation();
          return;
        }
        if (touchDragHoldTimerRef.current != null) {
          window.clearTimeout(touchDragHoldTimerRef.current);
          touchDragHoldTimerRef.current = null;
        }
        const coords = convertToVideoCoordinates(event.clientX, event.clientY);
        const { target, coordinateSystem } = resolveInteractionPoints(coords);
        const activeTouchDrag = touchDragStartRef.current;
        const dragEnd = target ? { ...target, coordinateSystem } : pointerDragLastTargetRef.current;
        if (touchDragAtomicFallbackRef.current && activeTouchDrag?.active && dragEnd) {
          touchDragAtomicFallbackRef.current = false;
          suppressNextSyntheticClick();
          void interaction.drag({
            fromX: activeTouchDrag.x,
            fromY: activeTouchDrag.y,
            toX: dragEnd.x,
            toY: dragEnd.y,
            coordinateSystem: dragEnd.coordinateSystem,
          });
          activeTouchGestureRef.current = null;
          touchDragStartRef.current = null;
          cleanupTouchPointer();
          updateLocalCursorOverlay(event.clientX, event.clientY, {
            visible: true,
            pressed: false,
            source: 'touch',
          });
          preventDefaultIfAllowed(event);
          return;
        }
        if (activeTouchDrag?.active || pointerMouseButtonDownRef.current) {
          suppressNextSyntheticClick();
          releaseActiveTouchMouseButton(event.clientX, event.clientY);
          activeTouchGestureRef.current = null;
          touchDragStartRef.current = null;
          cleanupTouchPointer();
          preventDefaultIfAllowed(event);
          return;
        }
        const clientStart = pointerDragStartClientRef.current;
        const clientMoved =
          clientStart?.pointerId === event.pointerId
            ? Math.hypot(event.clientX - clientStart.x, event.clientY - clientStart.y) >
              TOUCH_DRAG_THRESHOLD_PX
            : false;
        const shouldSendTouchClick =
          isInteractive &&
          interaction.isReady &&
          target &&
          !clientMoved &&
          !pointerDragMovedRef.current &&
          (activeGesture == null || (activeGesture.kind === 'tap' && !activeGesture.moved));
        recordNativeInputStage('touch-tap', { accepted: Boolean(shouldSendTouchClick), target: Boolean(target), moved: Boolean(clientMoved || pointerDragMovedRef.current) });
        if (shouldSendTouchClick && target) {
          const clickType = getTouchClickType();
          suppressNextSyntheticClick();
          updateLocalCursorOverlay(event.clientX, event.clientY, {
            visible: true,
            pressed: true,
            pulse: true,
            source: 'touch',
          });
          if (releaseCursorPressTimerRef.current != null) {
            window.clearTimeout(releaseCursorPressTimerRef.current);
          }
          releaseCursorPressTimerRef.current = window.setTimeout(() => {
            setLocalCursorOverlay(prev => (prev.pressed ? { ...prev, pressed: false } : prev));
          }, 120);
          void interaction.click({
            x: target.x,
            y: target.y,
            clickType,
            reason: clickType === 'right' ? 'User trackpad right tap' : 'User touch tap',
            coordinateSystem,
          });
          preventDefaultIfAllowed(event);
        }
        activeTouchGestureRef.current = null;
        touchDragStartRef.current = null;
        pointerDragStartRef.current = null;
        cleanupTouchPointer();
        return;
      }
      const coords = convertToVideoCoordinates(event.clientX, event.clientY);
      const { target, coordinateSystem } = resolveInteractionPoints(coords);
      let dragStart = pointerDragStartRef.current;
      const clientStart = pointerDragStartClientRef.current;
      const mouseStart = mouseDragStartRef.current;
      const clientMoved =
        clientStart && (clientStart.pointerId === event.pointerId || event.pointerType === 'mouse')
          ? Math.hypot(event.clientX - clientStart.x, event.clientY - clientStart.y) > 3
          : mouseStart && event.pointerType === 'mouse'
            ? Math.hypot(event.clientX - mouseStart.x, event.clientY - mouseStart.y) > 3
            : false;
      if (!dragStart && mouseStart && event.pointerType === 'mouse') {
        const startCoords = convertToVideoCoordinates(mouseStart.x, mouseStart.y);
        const { target: startTarget, coordinateSystem: startCoordinateSystem } =
          resolveInteractionPoints(startCoords);
        dragStart =
          startTarget != null
            ? {
                x: startTarget.x,
                y: startTarget.y,
                coordinateSystem: startCoordinateSystem,
              }
            : null;
      }
      logInputDebug('pointerUp.evaluate', {
        pointerId: event.pointerId,
        pointerType: event.pointerType,
        button: event.button,
        clientMoved,
        movedRef: pointerDragMovedRef.current,
        hasDragStart: Boolean(dragStart),
        hasTarget: Boolean(target),
        hasClientStart: Boolean(clientStart),
        hasMouseStart: Boolean(mouseStart),
        ready: interaction.isReady,
      });
      const skipPointerActionForMouse = event.pointerType === 'mouse';
      // A press that never moved is a click: let go where it was pressed.
      const usedStreamingMouseButton = event.button === 0 &&
        pointerCaptureRef.current === event.pointerId &&
        releaseActiveRemoteMouseButton('pointerup', event.clientX, event.clientY,
          pointerDragMovedRef.current || !pressReleaseDesktopPointer);
      if (!usedStreamingMouseButton && !dragStart && clientStart?.pointerId === event.pointerId) {
        const startCoords = convertToVideoCoordinates(clientStart.x, clientStart.y);
        const { target: startTarget, coordinateSystem: startCoordinateSystem } =
          resolveInteractionPoints(startCoords);
        dragStart =
          startTarget != null
            ? {
                x: startTarget.x,
                y: startTarget.y,
                coordinateSystem: startCoordinateSystem,
              }
            : pointerDragLastTargetRef.current;
      }
      if (
        !usedStreamingMouseButton &&
        !skipPointerActionForMouse &&
        isInteractive &&
        interaction.isReady &&
        dragStart &&
        (pointerDragMovedRef.current || clientMoved) &&
        target
      ) {
        logInputDebug('pointerUp.drag', {
          fromX: dragStart.x,
          fromY: dragStart.y,
          toX: target.x,
          toY: target.y,
          coordinateSystem,
        });
        suppressNextSyntheticClick();
        void interaction.drag({
          fromX: dragStart.x,
          fromY: dragStart.y,
          toX: target.x,
          toY: target.y,
          coordinateSystem,
        });
      } else if (
        !usedStreamingMouseButton &&
        !skipPointerActionForMouse &&
        clientStart?.pointerId === event.pointerId &&
        isInteractive &&
        interaction.isReady &&
        target &&
        !pointerDragMovedRef.current &&
        event.button === 0
      ) {
        suppressNextSyntheticClick();
        void interaction.click({
          x: target.x,
          y: target.y,
          clickType: 'left',
          reason: 'User click',
          coordinateSystem,
        });
      }
      pointerDragStartRef.current = null;
      pointerDragStartClientRef.current = null;
      pointerMouseButtonDownRef.current = false;
      pointerDragLastTargetRef.current = null;
      pointerDragMovedRef.current = false;
      if (!skipPointerActionForMouse || usedStreamingMouseButton) {
        mouseDragStartRef.current = null;
        mouseFallbackButtonDownRef.current = false;
      }
      if (pointerCaptureRef.current === event.pointerId) {
        pointerCaptureRef.current = null;
        event.currentTarget.releasePointerCapture?.(event.pointerId);
      }
      const video = webRtcVideoRef.current;
      const stillInside = video
        ? (() => {
            const rect = getMediaContentRect(video);
            if (!rect) {
              return false;
            }
            return (
              event.clientX >= rect.left &&
              event.clientX <= rect.right &&
              event.clientY >= rect.top &&
              event.clientY <= rect.bottom
            );
          })()
        : false;
      updateLocalCursorOverlay(event.clientX, event.clientY, {
        visible: stillInside,
        pressed: false,
        source: 'mouse',
      });
      if (releaseCursorPressTimerRef.current != null) {
        window.clearTimeout(releaseCursorPressTimerRef.current);
      }
      releaseCursorPressTimerRef.current = window.setTimeout(() => {
        setLocalCursorOverlay(prev => (prev.pressed ? { ...prev, pressed: false } : prev));
      }, 120);
      updateHoverFocus(stillInside);
    },
    [
      convertToVideoCoordinates,
      getTouchClickType,
      pressReleaseDesktopPointer,
      interaction,
      isInteractive,
      releaseActiveRemoteMouseButton,
      releaseActiveTouchMouseButton,
      releaseTrackedTouchPointer,
      resetTrackedTouchSequence,
      resolveInteractionPoints,
      suppressNextSyntheticClick,
      updateLocalCursorOverlay,
      updateHoverFocus,
      getMediaContentRect,
      webRtcVideoRef,
    ]
  );

  const handlePointerCancel = useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      if (event.pointerType === 'touch') {
        // Cancellation is cleanup, never a gesture commit. Converting a cancelled touch into an
        // atomic drag creates a ghost action during rotation, capture loss, and pinch takeover.
        touchDragAtomicFallbackRef.current = false;
        releaseTrackedTouchPointer(event.pointerId);
        if (activeTouchPointerIdsRef.current.size === 0) {
          resetTrackedTouchSequence();
        }
      }
      cancelPendingMouseDrag();
      releaseActiveRemoteMouseButton('pointer cancel', event.clientX, event.clientY);
      mouseDragStartRef.current = null;
      activeTouchGestureRef.current = null;
      clearPendingTouchTap();
      pointerCaptureRef.current = null;
      updateHoverFocus(false);
      hideLocalCursorOverlay();
      event.currentTarget.releasePointerCapture?.(event.pointerId);
      preventDefaultIfAllowed(event);
    },
    [
      cancelPendingMouseDrag,
      clearPendingTouchTap,
      hideLocalCursorOverlay,
      releaseActiveRemoteMouseButton,
      releaseTrackedTouchPointer,
      resetTrackedTouchSequence,
      updateHoverFocus,
    ]
  );

  const handleLostPointerCapture = useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      const ownsCapture = pointerCaptureRef.current === event.pointerId;
      const hasLatchedPointer =
        pointerMouseButtonDownRef.current ||
        mouseFallbackButtonDownRef.current ||
        touchDragStartRef.current?.active === true;
      // Normal pointerup clears pointerCaptureRef before intentionally releasing capture. Ignore
      // that follow-on event; only unexpected capture loss needs recovery.
      if (!ownsCapture && !hasLatchedPointer) {
        return;
      }
      cancelPendingMouseDrag();
      touchDragAtomicFallbackRef.current = false;
      releaseActiveRemoteMouseButton('lost pointer capture', event.clientX, event.clientY);
      mouseDragStartRef.current = null;
      if (event.pointerType === 'touch') {
        releaseTrackedTouchPointer(event.pointerId);
        if (activeTouchPointerIdsRef.current.size === 0) {
          resetTrackedTouchSequence();
        }
      }
      pointerCaptureRef.current = null;
      activeTouchGestureRef.current = null;
      clearPendingTouchTap();
    },
    [
      cancelPendingMouseDrag,
      clearPendingTouchTap,
      releaseActiveRemoteMouseButton,
      releaseTrackedTouchPointer,
      resetTrackedTouchSequence,
    ]
  );

  const flushPendingPointerMove = useCallback(() => {
    pendingMoveTimeoutRef.current = null;
    const pending = pendingMoveEventRef.current;
    pendingMoveEventRef.current = null;
    if (!pending || !isInteractive || !interaction.isReady) {
      return;
    }
    if (shouldSuppressHoverAfterRecentKeyboard(lastKeyboardInputForwardedAtRef.current)) {
      return;
    }
    lastPointerMoveSentAtRef.current =
      typeof performance !== 'undefined' ? performance.now() : Date.now();
    void interaction.move({
      x: pending.x,
      y: pending.y,
      coordinateSystem: pending.coordinateSystem,
    });
  }, [interaction, isInteractive]);

  const handlePointerMove = useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      if (!isInteractive) {
        return;
      }
      lastPointerActivityRef.current = Date.now();
      if (event.pointerType === 'mouse') {
        lastNativeMousePointerMoveAtRef.current = Date.now();
      }
      if (event.pointerType === 'touch') {
        if (suppressRemoteTouchPointerUntilReleaseRef.current) {
          preventDefaultIfAllowed(event);
          return;
        }
        const clientStart = pointerDragStartClientRef.current;
        if (clientStart?.pointerId !== event.pointerId) {
          return;
        }
        preventDefaultIfAllowed(event);
        updateHoverFocus(true);
        const coords = convertToVideoCoordinates(event.clientX, event.clientY);
        const { target, coordinateSystem } = resolveInteractionPoints(coords);
        if (!target) {
          return;
        }
        pointerDragLastTargetRef.current = {
          x: target.x,
          y: target.y,
          coordinateSystem,
        };
        const deltaX = event.clientX - clientStart.x;
        const deltaY = event.clientY - clientStart.y;
        const movedEnough = Math.hypot(deltaX, deltaY) > TOUCH_DRAG_THRESHOLD_PX;
        if (movedEnough) {
          pointerDragMovedRef.current = true;
          if (touchDragHoldTimerRef.current != null) {
            window.clearTimeout(touchDragHoldTimerRef.current);
            touchDragHoldTimerRef.current = null;
          }
        }
        if (movedEnough && interaction.isReady) {
          const touchDragStart = touchDragStartRef.current;
          if (touchDragStart && !touchDragStart.active) {
            touchDragStart.active = true;
            if (atomicPointer) {
              touchDragAtomicFallbackRef.current = true;
              return;
            }
            pointerMouseButtonDownRef.current = true;
            pointerDragLastTargetRef.current = {
              x: touchDragStart.x,
              y: touchDragStart.y,
              coordinateSystem: touchDragStart.coordinateSystem,
            };
            remoteButtonDownPointRef.current = {
              x: touchDragStart.x,
              y: touchDragStart.y,
              coordinateSystem: touchDragStart.coordinateSystem,
            };
            void interaction.mouseDown({
              x: touchDragStart.x,
              y: touchDragStart.y,
              clickType: 'left',
              coordinateSystem: touchDragStart.coordinateSystem,
            });
          }
          if (!atomicPointer) {
            queueMouseDrag({
              x: target.x,
              y: target.y,
              clickType: 'left',
              coordinateSystem,
            });
          }
        }
        updateLocalCursorOverlay(event.clientX, event.clientY, {
          visible: true,
          pressed: pointerMouseButtonDownRef.current || touchDragAtomicFallbackRef.current,
          source: 'touch',
        });
        return;
      }
      if (event.buttons !== 0 && pointerCaptureRef.current !== event.pointerId) return;
      updateHoverFocus(true);
      const coords = convertToVideoCoordinates(event.clientX, event.clientY);
      const { target, screen, coordinateSystem } = resolveInteractionPoints(coords);
      if (!target) {
        if (registeredNativeDevice) {
          hideLocalCursorOverlay();
        }
        const clientStart = pointerDragStartClientRef.current;
        if (clientStart?.pointerId === event.pointerId && (event.buttons & 1) !== 0) {
          const deltaX = event.clientX - clientStart.x;
          const deltaY = event.clientY - clientStart.y;
          if (Math.hypot(deltaX, deltaY) > 3) {
            pointerDragMovedRef.current = true;
            logInputDebug('pointerMove.noTargetDragThreshold', {
              pointerId: event.pointerId,
              pointerType: event.pointerType,
              clientX: event.clientX,
              clientY: event.clientY,
              deltaX,
              deltaY,
            });
          }
        }
        return;
      }
      pointerDragLastTargetRef.current = {
        x: target.x,
        y: target.y,
        coordinateSystem,
      };
      updateLocalCursorOverlay(event.clientX, event.clientY, {
        visible: true,
        pressed: nativeDesktopCursor || registeredNativeDevice ? (event.buttons & 1) !== 0 : undefined,
      });
      if ((event.buttons & 1) === 0 && pointerCaptureRef.current != null) {
        releaseActiveRemoteMouseButton('pointer move after missed release');
        pointerCaptureRef.current = null;
        pointerDragStartRef.current = null;
        pointerDragStartClientRef.current = null;
        mouseDragStartRef.current = null;
        pointerDragMovedRef.current = false;
      }
      if (pointerCaptureRef.current === event.pointerId && pointerDragStartRef.current && (event.buttons & 1) !== 0) {
        const clientStart = pointerDragStartClientRef.current;
        const deltaX =
          clientStart?.pointerId === event.pointerId
            ? event.clientX - clientStart.x
            : target.x - pointerDragStartRef.current.x;
        const deltaY =
          clientStart?.pointerId === event.pointerId
            ? event.clientY - clientStart.y
            : target.y - pointerDragStartRef.current.y;
        if (Math.hypot(deltaX, deltaY) > 3) {
          pointerDragMovedRef.current = true;
          logInputDebug('pointerMove.dragThreshold', {
            pointerId: event.pointerId,
            pointerType: event.pointerType,
            clientX: event.clientX,
            clientY: event.clientY,
            deltaX,
            deltaY,
          });
        }
        if (
          !atomicPointer &&
          pointerDragMovedRef.current &&
          !pointerMouseButtonDownRef.current &&
          !mouseFallbackButtonDownRef.current &&
          interaction.isReady
        ) {
          const start = pointerDragStartRef.current;
          lastDesktopPrimaryClickRef.current = null;
          pointerMouseButtonDownRef.current = true;
          remoteButtonDownPointRef.current = { ...start };
          void interaction.mouseDown({
            x: start.x,
            y: start.y,
            clickType: 'left',
            coordinateSystem: start.coordinateSystem,
          });
        }
        if (
          (pointerMouseButtonDownRef.current || mouseFallbackButtonDownRef.current) &&
          interaction.isReady
        ) {
          queueMouseDrag({
            x: target.x,
            y: target.y,
            clickType: 'left',
            coordinateSystem,
          });
          return;
        }
        return;
      }
      if (!interaction.isReady) {
        return;
      }
      pendingMoveEventRef.current = {
        x: target.x,
        y: target.y,
        coordinateSystem,
        screenX: screen?.x ?? target.x,
        screenY: screen?.y ?? target.y,
      };
      const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
      const elapsedMs = now - lastPointerMoveSentAtRef.current;
      if (elapsedMs >= POINTER_MOVE_THROTTLE_MS && pendingMoveTimeoutRef.current == null) {
        flushPendingPointerMove();
        return;
      }
      if (pendingMoveTimeoutRef.current != null) {
        return;
      }
      pendingMoveTimeoutRef.current = window.setTimeout(
        flushPendingPointerMove,
        Math.max(0, POINTER_MOVE_THROTTLE_MS - elapsedMs)
      );
    },
    [
      atomicPointer,
      convertToVideoCoordinates,
      flushPendingPointerMove,
      hideLocalCursorOverlay,
      interaction,
      isInteractive,
      nativeDesktopCursor,
      queueMouseDrag,
      registeredNativeDevice,
      releaseActiveRemoteMouseButton,
      resolveInteractionPoints,
      updateLocalCursorOverlay,
      updateHoverFocus,
    ]
  );

  const handleDoubleClick = useCallback(
    (event: MouseEvent<HTMLDivElement>) => {
      if (!isInteractive || !interaction.isReady) {
        return;
      }
      preventDefaultIfAllowed(event);
      event.stopPropagation();
      suppressNextSyntheticClick();
      if (streamType === 'desktop' || suppressNextDoubleClickRef.current) {
        suppressNextDoubleClickRef.current = false;
        return;
      }
      lastDesktopPrimaryClickRef.current = null;
      triggerInteractionClick(event.clientX, event.clientY, 'double', 'User double-click');
    },
    [interaction.isReady, isInteractive, streamType, suppressNextSyntheticClick, triggerInteractionClick]
  );

  const handleContextMenu = useCallback(
    (event: MouseEvent<HTMLDivElement>) => {
      if (!isInteractive || !interaction.isReady) {
        return;
      }
      preventDefaultIfAllowed(event);
      releaseActiveRemoteMouseButton(
        'context menu before right-click',
        event.clientX,
        event.clientY
      );
      triggerInteractionClick(event.clientX, event.clientY, 'right', 'User right-click');
    },
    [interaction.isReady, isInteractive, releaseActiveRemoteMouseButton, triggerInteractionClick]
  );

  const handleWheel = useCallback(
    (event: WheelEvent<HTMLDivElement>) => {
      if (!isInteractive || !interaction.isReady) {
        return;
      }

      preventDefaultIfAllowed(event);
      event.stopPropagation();
      if (event.ctrlKey || event.metaKey) {
        const zoomFactor = event.deltaY > 0 ? 0.92 : 1.08;
        const fromZoom = zoomRef.current;
        const fromPan = panOffsetRef.current;
        const nextZoom = clampViewerZoom(fromZoom * zoomFactor);
        const pointer = { x: event.clientX, y: event.clientY };
        const nextPan = anchoredPanOffset(pointer, pointer, fromZoom, fromPan, nextZoom);
        updateZoom(nextZoom);
        if (nextPan) setClampedPanOffset(nextPan, nextZoom);
        return;
      }

      const coords = convertToVideoCoordinates(event.clientX, event.clientY);
      const { target, screen, coordinateSystem } = resolveInteractionPoints(coords);
      const scrollOrigin =
        coordinateSystem === 'viewport' ||
        coordinateSystem === 'window' ||
        coordinateSystem === 'display'
          ? target
          : screen;

      const nextScroll = {
        deltaX: event.deltaX,
        deltaY: event.deltaY,
        x: scrollOrigin?.x,
        y: scrollOrigin?.y,
        coordinateSystem,
      };
      void interactionRef.current.scroll(nextScroll);
    },
    [
      anchoredPanOffset,
      convertToVideoCoordinates,
      interaction.isReady,
      isInteractive,
      resolveInteractionPoints,
      setClampedPanOffset,
      updateZoom,
    ]
  );

  const handleTouchStart = useCallback(
    (event: TouchEvent<HTMLDivElement>) => {
      if (!isInteractive || !interaction.isReady) {
        return;
      }

      interactiveContainerRef.current?.focus();

      if (event.touches.length >= 2) {
        suppressRemoteTouchPointerUntilReleaseRef.current = true;
        touchDragAtomicFallbackRef.current = false;
        cancelPendingMouseDrag();
        suppressNextSyntheticClick();
      }

      if (shouldDeferSingleTouchToPointerPath(event.touches.length)) {
        const firstTouch = event.touches[0];
        const activeTouchDrag = touchDragStartRef.current;
        if (firstTouch && activeTouchDrag?.active && pointerMouseButtonDownRef.current) {
          const coords = convertToVideoCoordinates(firstTouch.clientX, firstTouch.clientY);
          const { target, coordinateSystem } = resolveInteractionPoints(coords);
          if (target) {
            updateLocalCursorOverlay(firstTouch.clientX, firstTouch.clientY, {
              visible: true,
              pressed: true,
            });
            pointerDragMovedRef.current = true;
            pointerDragLastTargetRef.current = {
              x: target.x,
              y: target.y,
              coordinateSystem,
            };
            queueMouseDrag({
              x: target.x,
              y: target.y,
              clickType: 'left',
              coordinateSystem,
            });
          }
        }
        preventDefaultIfAllowed(event);
        return;
      }

      if (event.touches.length >= 4) {
        clearPendingTouchTap();
        if (touchDragHoldTimerRef.current != null) {
          window.clearTimeout(touchDragHoldTimerRef.current);
          touchDragHoldTimerRef.current = null;
        }
        releaseActiveRemoteMouseButton('four-finger gesture start');
        touchDragStartRef.current = null;
        const centroid = getTouchListCentroid(event.touches);
        if (!centroid) {
          return;
        }
        activeTouchGestureRef.current = {
          kind: 'four-finger',
          initialSpread: getTouchListSpread(event.touches, centroid),
          initialCentroidX: centroid.x,
          initialCentroidY: centroid.y,
          triggered: false,
        };
        preventDefaultIfAllowed(event);
        return;
      }

      if (event.touches.length >= 2) {
        clearPendingTouchTap();
        if (touchDragHoldTimerRef.current != null) {
          window.clearTimeout(touchDragHoldTimerRef.current);
          touchDragHoldTimerRef.current = null;
        }
        releaseActiveRemoteMouseButton('two-finger gesture start');
        touchDragStartRef.current = null;
        const [firstTouch, secondTouch] = Array.from(event.touches);
        if (!firstTouch || !secondTouch) {
          return;
        }
        const centroid = getTouchCentroid(firstTouch, secondTouch);
        activeTouchGestureRef.current = {
          kind: 'two-finger',
          initialDistance: getTouchDistance(firstTouch, secondTouch),
          initialPanX: panOffsetRef.current.x,
          initialPanY: panOffsetRef.current.y,
          initialZoom: zoomRef.current,
          initialCentroidX: centroid.x,
          initialCentroidY: centroid.y,
          lastCentroidX: centroid.x,
          lastCentroidY: centroid.y,
          mode: 'pending',
        };
        preventDefaultIfAllowed(event);
        return;
      }

      const firstTouch = event.touches[0];
      if (!firstTouch) {
        return;
      }
      activeTouchGestureRef.current = {
        kind: 'tap',
        startX: firstTouch.clientX,
        startY: firstTouch.clientY,
        moved: false,
      };
      clearPendingTouchTap();
      if (trackpadTouchStartTimerRef.current != null) {
        window.clearTimeout(trackpadTouchStartTimerRef.current);
      }
      if (touchDragHoldTimerRef.current != null) {
        window.clearTimeout(touchDragHoldTimerRef.current);
        touchDragHoldTimerRef.current = null;
      }
      touchDragStartRef.current = null;
      const coords = convertToVideoCoordinates(firstTouch.clientX, firstTouch.clientY);
      const { target, coordinateSystem } = resolveInteractionPoints(coords);
      if (target) {
        touchDragStartRef.current = {
          x: target.x,
          y: target.y,
          coordinateSystem,
          clientX: firstTouch.clientX,
          clientY: firstTouch.clientY,
          active: false,
        };
        if (!atomicPointer) touchDragHoldTimerRef.current = window.setTimeout(() => {
          touchDragHoldTimerRef.current = null;
          const dragStart = touchDragStartRef.current;
          const currentInteraction = interactionRef.current;
          if (!dragStart || dragStart.active || !currentInteraction.isReady) {
            return;
          }
          dragStart.active = true;
          activeTouchGestureRef.current = {
            kind: 'tap',
            startX: dragStart.clientX,
            startY: dragStart.clientY,
            moved: true,
          };
          updateLocalCursorOverlay(dragStart.clientX, dragStart.clientY, {
            visible: true,
            pressed: true,
            source: 'touch',
          });
          void currentInteraction.mouseDown({
            x: dragStart.x,
            y: dragStart.y,
            clickType: 'left',
            coordinateSystem: dragStart.coordinateSystem,
          });
        }, TOUCH_HOLD_DRAG_DELAY_MS);
      }
      updateLocalCursorOverlay(firstTouch.clientX, firstTouch.clientY, {
        visible: true,
        pressed: false,
        source: 'touch',
      });
      preventDefaultIfAllowed(event);
    },
    [
      atomicPointer,
      cancelPendingMouseDrag,
      clearPendingTouchTap,
      convertToVideoCoordinates,
      interaction.isReady,
      interactiveContainerRef,
      isInteractive,
      releaseActiveRemoteMouseButton,
      resolveInteractionPoints,
      shouldDeferSingleTouchToPointerPath,
      suppressNextSyntheticClick,
      updateLocalCursorOverlay,
    ]
  );

  const handleTouchMove = useCallback(
    (event: TouchEvent<HTMLDivElement>) => {
      if (!isInteractive || !interaction.isReady) {
        return;
      }

      if (shouldDeferSingleTouchToPointerPath(event.touches.length)) {
        const firstTouch = event.touches[0];
        const pendingTouchDrag = touchDragStartRef.current;
        if (firstTouch && pendingTouchDrag && !pointerDragMovedRef.current) {
          const movementFromDragStart = Math.hypot(
            firstTouch.clientX - pendingTouchDrag.clientX,
            firstTouch.clientY - pendingTouchDrag.clientY
          );
          if (movementFromDragStart > TOUCH_DRAG_THRESHOLD_PX) {
            if (touchDragHoldTimerRef.current != null) {
              window.clearTimeout(touchDragHoldTimerRef.current);
              touchDragHoldTimerRef.current = null;
            }
            const coords = convertToVideoCoordinates(firstTouch.clientX, firstTouch.clientY);
            const { target, coordinateSystem } = resolveInteractionPoints(coords);
            if (target) {
              pointerDragMovedRef.current = true;
              pointerDragLastTargetRef.current = {
                x: target.x,
                y: target.y,
                coordinateSystem,
              };
              if (!pendingTouchDrag.active) {
                pendingTouchDrag.active = true;
                touchDragAtomicFallbackRef.current = true;
              }
              activeTouchGestureRef.current = {
                kind: 'tap',
                startX: firstTouch.clientX,
                startY: firstTouch.clientY,
                moved: true,
              };
              updateLocalCursorOverlay(firstTouch.clientX, firstTouch.clientY, {
                visible: true,
                pressed: true,
                source: 'touch',
              });
            }
          }
        }
        preventDefaultIfAllowed(event);
        return;
      }

      const activeGesture = activeTouchGestureRef.current;
      if (!activeGesture) {
        return;
      }

      preventDefaultIfAllowed(event);

      if (activeGesture.kind === 'two-finger') {
        if (event.touches.length < 2) {
          return;
        }
        const [firstTouch, secondTouch] = Array.from(event.touches);
        if (!firstTouch || !secondTouch) {
          return;
        }
        const nextDistance = getTouchDistance(firstTouch, secondTouch);
        const centroid = getTouchCentroid(firstTouch, secondTouch);
        const centroidDeltaX = centroid.x - activeGesture.initialCentroidX;
        const centroidDeltaY = centroid.y - activeGesture.initialCentroidY;
        const centroidMovement = Math.hypot(centroidDeltaX, centroidDeltaY);
        let nextMode = activeGesture.mode;
        if (nextMode === 'pending') {
          if (
            Math.abs(nextDistance - activeGesture.initialDistance) >=
            TWO_FINGER_PINCH_DISTANCE_THRESHOLD_PX
          ) {
            nextMode = 'pinch';
          } else if (centroidMovement >= TWO_FINGER_SCROLL_THRESHOLD_PX) {
            nextMode = 'pan';
          }
        }
        if (nextMode === 'pinch') {
          if (nextDistance > 0 && activeGesture.initialDistance > 0) {
            const nextZoom = clampViewerZoom(
              activeGesture.initialZoom * (nextDistance / activeGesture.initialDistance)
            );
            updateZoom(nextZoom);
            // Keep the content under the starting finger midpoint under the current midpoint.
            setClampedPanOffset(
              anchoredPanOffset(
                { x: activeGesture.initialCentroidX, y: activeGesture.initialCentroidY },
                centroid,
                activeGesture.initialZoom,
                { x: activeGesture.initialPanX, y: activeGesture.initialPanY },
                nextZoom
              ) ?? {
                x: activeGesture.initialPanX + centroidDeltaX,
                y: activeGesture.initialPanY + centroidDeltaY,
              },
              nextZoom
            );
          }
        } else if (nextMode === 'pan') {
          setClampedPanOffset({
            x: activeGesture.initialPanX + centroidDeltaX,
            y: activeGesture.initialPanY + centroidDeltaY,
          });
        }
        activeTouchGestureRef.current = {
          ...activeGesture,
          lastCentroidX: centroid.x,
          lastCentroidY: centroid.y,
          mode: nextMode,
        };
        preventDefaultIfAllowed(event);
        return;
      }

      if (activeGesture.kind === 'four-finger') {
        if (event.touches.length < 4 || activeGesture.triggered) {
          return;
        }
        const centroid = getTouchListCentroid(event.touches);
        if (!centroid) {
          return;
        }
        const spreadDelta =
          getTouchListSpread(event.touches, centroid) - activeGesture.initialSpread;
        const deltaX = centroid.x - activeGesture.initialCentroidX;
        const deltaY = centroid.y - activeGesture.initialCentroidY;
        const absDeltaX = Math.abs(deltaX);
        const absDeltaY = Math.abs(deltaY);
        if (spreadDelta >= FOUR_FINGER_SPREAD_THRESHOLD_PX) {
          const coords = convertToVideoCoordinates(centroid.x, centroid.y);
          const { target, screen, coordinateSystem } = resolveInteractionPoints(coords);
          const gestureOrigin =
            coordinateSystem === 'viewport' ||
            coordinateSystem === 'window' ||
            coordinateSystem === 'display'
              ? target
              : screen;
          if (gestureOrigin) {
            void interaction.gesture({
              gestureType: 'show_desktop',
              x: gestureOrigin.x,
              y: gestureOrigin.y,
              coordinateSystem,
            });
          } else {
            void interaction.gesture({ gestureType: 'show_desktop' });
          }
          activeTouchGestureRef.current = {
            ...activeGesture,
            triggered: true,
          };
        } else if (Math.max(absDeltaX, absDeltaY) >= FOUR_FINGER_SWIPE_THRESHOLD_PX) {
          const horizontal = absDeltaX >= absDeltaY;
          void interaction.key({
            key: horizontal ? (deltaX < 0 ? 'right' : 'left') : deltaY < 0 ? 'up' : 'down',
            reason: 'User four-finger swipe from live stream',
            modifiers: { control: true },
          });
          activeTouchGestureRef.current = {
            ...activeGesture,
            triggered: true,
          };
        }
        preventDefaultIfAllowed(event);
        return;
      }

      if (activeGesture.kind !== 'tap') {
        return;
      }
      const firstTouch = event.touches[0];
      if (!firstTouch) {
        return;
      }
      const pendingTouchDrag = touchDragStartRef.current;
      if (pendingTouchDrag?.active) {
        const coords = convertToVideoCoordinates(firstTouch.clientX, firstTouch.clientY);
        const { target, coordinateSystem } = resolveInteractionPoints(coords);
        if (target) {
          updateLocalCursorOverlay(firstTouch.clientX, firstTouch.clientY, {
            visible: true,
            pressed: true,
            source: 'touch',
          });
          queueMouseDrag({
            x: target.x,
            y: target.y,
            clickType: 'left',
            coordinateSystem,
          });
        }
        activeTouchGestureRef.current = {
          kind: 'tap',
          startX: firstTouch.clientX,
          startY: firstTouch.clientY,
          moved: true,
        };
        preventDefaultIfAllowed(event);
        return;
      }
      if (pendingTouchDrag && !pendingTouchDrag.active) {
        const movementFromDragStart = Math.hypot(
          firstTouch.clientX - pendingTouchDrag.clientX,
          firstTouch.clientY - pendingTouchDrag.clientY
        );
        if (movementFromDragStart > TOUCH_DRAG_THRESHOLD_PX) {
          if (touchDragHoldTimerRef.current != null) {
            window.clearTimeout(touchDragHoldTimerRef.current);
            touchDragHoldTimerRef.current = null;
          }
          const coords = convertToVideoCoordinates(firstTouch.clientX, firstTouch.clientY);
          const { target, coordinateSystem } = resolveInteractionPoints(coords);
          if (target) {
            pendingTouchDrag.active = true;
            updateLocalCursorOverlay(firstTouch.clientX, firstTouch.clientY, {
              visible: true,
              pressed: true,
              source: 'touch',
            });
            if (atomicPointer) {
              touchDragAtomicFallbackRef.current = true;
              pointerDragLastTargetRef.current = { x: target.x, y: target.y, coordinateSystem };
            } else {
              void interaction.mouseDown({
                x: pendingTouchDrag.x,
                y: pendingTouchDrag.y,
                clickType: 'left',
                coordinateSystem: pendingTouchDrag.coordinateSystem,
              });
              queueMouseDrag({ x: target.x, y: target.y, clickType: 'left', coordinateSystem });
            }
            activeTouchGestureRef.current = {
              kind: 'tap',
              startX: firstTouch.clientX,
              startY: firstTouch.clientY,
              moved: true,
            };
            preventDefaultIfAllowed(event);
            return;
          }
          touchDragStartRef.current = null;
        }
      }
      const movement = Math.hypot(
        firstTouch.clientX - activeGesture.startX,
        firstTouch.clientY - activeGesture.startY
      );
      const deltaX = firstTouch.clientX - activeGesture.startX;
      const deltaY = firstTouch.clientY - activeGesture.startY;
      if (movement >= TOUCH_DRAG_THRESHOLD_PX) {
        moveTrackpadCursor(deltaX, deltaY);
        activeTouchGestureRef.current = {
          kind: 'tap',
          startX: firstTouch.clientX,
          startY: firstTouch.clientY,
          moved: true,
        };
        preventDefaultIfAllowed(event);
        return;
      }
    },
    [
      anchoredPanOffset,
      atomicPointer,
      convertToVideoCoordinates,
      interaction,
      isInteractive,
      moveTrackpadCursor,
      queueMouseDrag,
      resolveInteractionPoints,
      setClampedPanOffset,
      shouldDeferSingleTouchToPointerPath,
      updateLocalCursorOverlay,
      updateZoom,
    ]
  );

  useEffect(() => {
    const container = interactiveContainerRef.current;
    if (!container || !isInteractive) {
      return;
    }

    const preventPageZoom = (event: globalThis.TouchEvent) => {
      // React delegates touch events through a passive document listener. Cancel the browser
      // gesture here, on the explicitly non-passive stream listener, before React runs the remote
      // input state machine. The synthetic handler sees defaultPrevented and does not attempt an
      // illegal passive-listener preventDefault.
      preventDefaultIfAllowed(event);
    };
    const preventGestureZoomStart = (event: Event) => {
      const gestureEvent = event as Event & { clientX?: number; clientY?: number };
      suppressRemoteTouchPointerUntilReleaseRef.current = true;
      releaseActiveRemoteMouseButton('native gesture start');
      nativePinchGestureRef.current = {
        initialZoom: zoomRef.current,
        initialPanX: panOffsetRef.current.x,
        initialPanY: panOffsetRef.current.y,
        initialClientX: Number.isFinite(gestureEvent.clientX) ? Number(gestureEvent.clientX) : null,
        initialClientY: Number.isFinite(gestureEvent.clientY) ? Number(gestureEvent.clientY) : null,
      };
      preventDefaultIfAllowed(event);
    };
    const preventGestureZoomChange = (event: Event) => {
      const gestureEvent = event as Event & {
        clientX?: number;
        clientY?: number;
        scale?: number;
      };
      const gestureStart = nativePinchGestureRef.current;
      const scale = Number(gestureEvent.scale);
      if (gestureStart && Number.isFinite(scale) && scale > 0) {
        const nextZoom = clampViewerZoom(gestureStart.initialZoom * scale);
        updateZoom(nextZoom);
        const clientX = Number(gestureEvent.clientX);
        const clientY = Number(gestureEvent.clientY);
        const anchoredPan =
          gestureStart.initialClientX != null && gestureStart.initialClientY != null
            ? anchoredPanOffset(
                { x: gestureStart.initialClientX, y: gestureStart.initialClientY },
                {
                  x: Number.isFinite(clientX) ? clientX : gestureStart.initialClientX,
                  y: Number.isFinite(clientY) ? clientY : gestureStart.initialClientY,
                },
                gestureStart.initialZoom,
                { x: gestureStart.initialPanX, y: gestureStart.initialPanY },
                nextZoom
              )
            : null;
        setClampedPanOffset(
          anchoredPan ?? {
            x:
              gestureStart.initialPanX +
              (gestureStart.initialClientX != null && Number.isFinite(clientX)
                ? clientX - gestureStart.initialClientX
                : 0),
            y:
              gestureStart.initialPanY +
              (gestureStart.initialClientY != null && Number.isFinite(clientY)
                ? clientY - gestureStart.initialClientY
                : 0),
          },
          nextZoom
        );
      }
      preventDefaultIfAllowed(event);
    };
    const preventGestureZoomEnd = (event: Event) => {
      // Safari ends its native gesture as soon as the second finger lifts, but
      // continues sending pointer events for the surviving finger. Keep the
      // whole sequence local; handleTouchEnd clears this only after every touch
      // has been released.
      nativePinchGestureRef.current = null;
      preventDefaultIfAllowed(event);
    };

    container.addEventListener('touchstart', preventPageZoom, {
      capture: true,
      passive: false,
    });
    container.addEventListener('touchmove', preventPageZoom, {
      capture: true,
      passive: false,
    });
    container.addEventListener('gesturestart', preventGestureZoomStart, {
      capture: true,
      passive: false,
    });
    container.addEventListener('gesturechange', preventGestureZoomChange, {
      capture: true,
      passive: false,
    });
    container.addEventListener('gestureend', preventGestureZoomEnd, {
      capture: true,
      passive: false,
    });

    return () => {
      container.removeEventListener('touchstart', preventPageZoom, { capture: true });
      container.removeEventListener('touchmove', preventPageZoom, { capture: true });
      container.removeEventListener('gesturestart', preventGestureZoomStart, { capture: true });
      container.removeEventListener('gesturechange', preventGestureZoomChange, { capture: true });
      container.removeEventListener('gestureend', preventGestureZoomEnd, { capture: true });
    };
  }, [anchoredPanOffset, isInteractive, releaseActiveRemoteMouseButton, setClampedPanOffset, updateZoom]);

  // View-only zoom and pan. Without input control every remote handler above is detached, so a
  // viewer could not zoom at all. These listeners only move the local media transform; they never
  // touch the interaction transport. At fit-to-screen, plain wheel and one-finger touches are left
  // to the page so vertical scrolling around the stream keeps working.
  // The player can mount its container after this hook's first commit, so track the node itself
  // instead of reading the ref once.
  const [viewOnlyContainer, setViewOnlyContainer] = useState<HTMLDivElement | null>(null);
  useEffect(() => {
    const node = interactiveContainerRef.current;
    setViewOnlyContainer(previous => (previous === node ? previous : node));
  });
  useEffect(() => {
    const container = viewOnlyContainer;
    if (!container || isInteractive || isPreview) {
      return;
    }

    type Point = { x: number; y: number };
    let pinch: { distance: number; mid: Point; zoom: number; pan: Point } | null = null;
    let touchDrag: { start: Point; pan: Point } | null = null;
    let mouseDrag: { pointerId: number; start: Point; pan: Point } | null = null;
    let nativeGesture: { zoom: number; pan: Point; anchor: Point | null } | null = null;

    const startsOnControl = (target: EventTarget | null): boolean =>
      target instanceof Element && Boolean(target.closest('button, a, input, textarea, select'));
    const currentPan = (): Point => ({ ...panOffsetRef.current });

    const rebaseTouches = (event: globalThis.TouchEvent) => {
      const [first, second] = [event.touches[0], event.touches[1]];
      if (first && second) {
        pinch = {
          distance: Math.hypot(second.clientX - first.clientX, second.clientY - first.clientY),
          mid: { x: (first.clientX + second.clientX) / 2, y: (first.clientY + second.clientY) / 2 },
          zoom: zoomRef.current,
          pan: currentPan(),
        };
        touchDrag = null;
        preventDefaultIfAllowed(event);
        return;
      }
      pinch = null;
      touchDrag =
        first && zoomRef.current > 1 && !startsOnControl(event.target)
          ? { start: { x: first.clientX, y: first.clientY }, pan: currentPan() }
          : null;
    };
    const handleTouchMove = (event: globalThis.TouchEvent) => {
      const [first, second] = [event.touches[0], event.touches[1]];
      if (pinch && first && second) {
        preventDefaultIfAllowed(event);
        const distance = Math.hypot(second.clientX - first.clientX, second.clientY - first.clientY);
        const mid = { x: (first.clientX + second.clientX) / 2, y: (first.clientY + second.clientY) / 2 };
        const nextZoom =
          pinch.distance > 0 ? clampViewerZoom(pinch.zoom * (distance / pinch.distance)) : pinch.zoom;
        updateZoom(nextZoom);
        setClampedPanOffset(
          anchoredPanOffset(pinch.mid, mid, pinch.zoom, pinch.pan, nextZoom) ?? {
            x: pinch.pan.x + mid.x - pinch.mid.x,
            y: pinch.pan.y + mid.y - pinch.mid.y,
          },
          nextZoom
        );
        return;
      }
      if (touchDrag && first) {
        preventDefaultIfAllowed(event);
        setClampedPanOffset({
          x: touchDrag.pan.x + first.clientX - touchDrag.start.x,
          y: touchDrag.pan.y + first.clientY - touchDrag.start.y,
        });
      }
    };

    const handleWheel = (event: globalThis.WheelEvent) => {
      if (event.ctrlKey || event.metaKey) {
        // Trackpad pinch arrives as ctrl+wheel; cmd/ctrl+wheel is the mouse zoom gesture.
        preventDefaultIfAllowed(event);
        const fromZoom = zoomRef.current;
        const nextZoom = clampViewerZoom(fromZoom * (event.deltaY > 0 ? 0.92 : 1.08));
        const pointer = { x: event.clientX, y: event.clientY };
        const nextPan = anchoredPanOffset(pointer, pointer, fromZoom, currentPan(), nextZoom);
        updateZoom(nextZoom);
        if (nextPan) setClampedPanOffset(nextPan, nextZoom);
        return;
      }
      if (zoomRef.current <= 1) {
        return;
      }
      preventDefaultIfAllowed(event);
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? container.clientHeight : 1;
      // A plain mouse wheel has no horizontal axis; shift turns it into one.
      const horizontal = event.shiftKey && event.deltaX === 0 ? event.deltaY : event.deltaX;
      const vertical = event.shiftKey && event.deltaX === 0 ? 0 : event.deltaY;
      const pan = panOffsetRef.current;
      setClampedPanOffset({ x: pan.x - horizontal * unit, y: pan.y - vertical * unit });
    };

    const handlePointerDown = (event: globalThis.PointerEvent) => {
      if (
        event.pointerType !== 'mouse' ||
        event.button !== 0 ||
        zoomRef.current <= 1 ||
        startsOnControl(event.target)
      ) {
        return;
      }
      mouseDrag = {
        pointerId: event.pointerId,
        start: { x: event.clientX, y: event.clientY },
        pan: currentPan(),
      };
      try {
        container.setPointerCapture(event.pointerId);
      } catch {
        // Capture is best effort; the drag still tracks while the pointer stays inside.
      }
      preventDefaultIfAllowed(event);
    };
    const handlePointerMove = (event: globalThis.PointerEvent) => {
      if (!mouseDrag || event.pointerId !== mouseDrag.pointerId) {
        return;
      }
      setClampedPanOffset({
        x: mouseDrag.pan.x + event.clientX - mouseDrag.start.x,
        y: mouseDrag.pan.y + event.clientY - mouseDrag.start.y,
      });
    };
    const handlePointerEnd = (event: globalThis.PointerEvent) => {
      if (mouseDrag && event.pointerId === mouseDrag.pointerId) {
        mouseDrag = null;
      }
    };

    // Safari reports trackpad pinch through gesture events instead of ctrl+wheel. On touch devices
    // the touch handlers above already own the pinch, so only cancel the page zoom there.
    const handleGestureStart = (event: Event) => {
      const gestureEvent = event as Event & { clientX?: number; clientY?: number };
      preventDefaultIfAllowed(event);
      const x = Number(gestureEvent.clientX);
      const y = Number(gestureEvent.clientY);
      nativeGesture = pinch
        ? null
        : {
            zoom: zoomRef.current,
            pan: currentPan(),
            anchor: Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null,
          };
    };
    const handleGestureChange = (event: Event) => {
      preventDefaultIfAllowed(event);
      const scale = Number((event as Event & { scale?: number }).scale);
      if (!nativeGesture || pinch || !Number.isFinite(scale) || scale <= 0) {
        return;
      }
      const nextZoom = clampViewerZoom(nativeGesture.zoom * scale);
      const nextPan = nativeGesture.anchor
        ? anchoredPanOffset(
            nativeGesture.anchor,
            nativeGesture.anchor,
            nativeGesture.zoom,
            nativeGesture.pan,
            nextZoom
          )
        : null;
      updateZoom(nextZoom);
      if (nextPan) setClampedPanOffset(nextPan, nextZoom);
    };
    const handleGestureEnd = (event: Event) => {
      preventDefaultIfAllowed(event);
      nativeGesture = null;
    };

    const active = { passive: false } as const;
    container.addEventListener('wheel', handleWheel, active);
    container.addEventListener('touchstart', rebaseTouches, active);
    container.addEventListener('touchmove', handleTouchMove, active);
    container.addEventListener('touchend', rebaseTouches, active);
    container.addEventListener('touchcancel', rebaseTouches, active);
    container.addEventListener('pointerdown', handlePointerDown, active);
    container.addEventListener('pointermove', handlePointerMove);
    container.addEventListener('pointerup', handlePointerEnd);
    container.addEventListener('pointercancel', handlePointerEnd);
    container.addEventListener('gesturestart', handleGestureStart, active);
    container.addEventListener('gesturechange', handleGestureChange, active);
    container.addEventListener('gestureend', handleGestureEnd, active);
    return () => {
      container.removeEventListener('wheel', handleWheel);
      container.removeEventListener('touchstart', rebaseTouches);
      container.removeEventListener('touchmove', handleTouchMove);
      container.removeEventListener('touchend', rebaseTouches);
      container.removeEventListener('touchcancel', rebaseTouches);
      container.removeEventListener('pointerdown', handlePointerDown);
      container.removeEventListener('pointermove', handlePointerMove);
      container.removeEventListener('pointerup', handlePointerEnd);
      container.removeEventListener('pointercancel', handlePointerEnd);
      container.removeEventListener('gesturestart', handleGestureStart);
      container.removeEventListener('gesturechange', handleGestureChange);
      container.removeEventListener('gestureend', handleGestureEnd);
    };
  }, [anchoredPanOffset, isInteractive, isPreview, setClampedPanOffset, updateZoom, viewOnlyContainer]);

  const handleTouchEnd = useCallback(
    (event: TouchEvent<HTMLDivElement>) => {
      recordNativeInputStage('touch-end', { interactive: isInteractive, ready: interaction.isReady });
      if (!isInteractive || !interaction.isReady) {
        if (event.touches.length === 0) {
          resetTrackedTouchSequence();
        } else {
          activeTouchGestureRef.current = null;
        }
        return;
      }

      if (trackpadTouchStartTimerRef.current != null) {
        window.clearTimeout(trackpadTouchStartTimerRef.current);
        trackpadTouchStartTimerRef.current = null;
      }
      if (touchDragHoldTimerRef.current != null) {
        window.clearTimeout(touchDragHoldTimerRef.current);
        touchDragHoldTimerRef.current = null;
      }

      if (suppressRemoteTouchPointerUntilReleaseRef.current) {
        suppressNextSyntheticClick();
        releaseActiveRemoteMouseButton('multi-touch gesture end');
        if (event.touches.length === 0) {
          resetTrackedTouchSequence();
        }
        if (event.touches.length < 2) {
          activeTouchGestureRef.current = null;
        }
        touchDragStartRef.current = null;
        preventDefaultIfAllowed(event);
        return;
      }

      // Safari can deliver touchend without the matching pointerup. A normal
      // final touch must still retire every pointer ID so the next tap cannot
      // be mistaken for a second finger.
      if (event.touches.length === 0) {
        activeTouchPointerIdsRef.current.clear();
      }

      const touch = event.changedTouches[0] ?? event.touches[0];
      const atomicDragStart = touchDragStartRef.current;
      const release = touch && touchDragAtomicFallbackRef.current
        ? resolveInteractionPoints(convertToVideoCoordinates(touch.clientX, touch.clientY))
        : null;
      const atomicDragEnd = release?.target
        ? { ...release.target, coordinateSystem: release.coordinateSystem }
        : pointerDragLastTargetRef.current;
      if (touch && touchDragAtomicFallbackRef.current && atomicDragStart?.active && atomicDragEnd) {
        touchDragAtomicFallbackRef.current = false;
        suppressNextSyntheticClick();
        void interaction.drag({
          fromX: atomicDragStart.x,
          fromY: atomicDragStart.y,
          toX: atomicDragEnd.x,
          toY: atomicDragEnd.y,
          coordinateSystem: atomicDragEnd.coordinateSystem,
        });
        pointerDragStartRef.current = null;
        pointerDragStartClientRef.current = null;
        pointerDragLastTargetRef.current = null;
        pointerDragMovedRef.current = false;
        pointerCaptureRef.current = null;
        touchDragStartRef.current = null;
        activeTouchGestureRef.current = null;
        resetTrackedTouchSequence();
        updateLocalCursorOverlay(touch.clientX, touch.clientY, {
          visible: true,
          pressed: false,
          source: 'touch',
        });
        preventDefaultIfAllowed(event);
        return;
      }
      if (touch && (touchDragStartRef.current?.active || pointerMouseButtonDownRef.current)) {
        releaseActiveTouchMouseButton(touch.clientX, touch.clientY);
        activeTouchGestureRef.current = null;
        touchDragStartRef.current = null;
        preventDefaultIfAllowed(event);
        return;
      }

      // Mobile Safari can omit pointerup while still delivering the final touchend. Leaving the
      // pointer capture and drag origin alive makes the next independent tap look like the end of
      // the previous drag, which selects text instead of clicking the new target. When touchend is
      // the only terminal event, commit the stationary tap once and retire every pointer-owned ref.
      const deferredPointerId = pointerCaptureRef.current;
      if (event.touches.length === 0 && deferredPointerId != null) {
        const clientStart = pointerDragStartClientRef.current;
        const moved =
          pointerDragMovedRef.current ||
          (touch && clientStart?.pointerId === deferredPointerId
            ? Math.hypot(touch.clientX - clientStart.x, touch.clientY - clientStart.y) >
              TOUCH_DRAG_THRESHOLD_PX
            : false);
        if (touch && !moved) {
          const coords = convertToVideoCoordinates(touch.clientX, touch.clientY);
          const { target, coordinateSystem } = resolveInteractionPoints(coords);
          if (target) {
            const clickType = getTouchClickType();
            suppressNextSyntheticClick();
            void interaction.click({
              x: target.x,
              y: target.y,
              clickType,
              reason:
                clickType === 'right'
                  ? 'User trackpad right tap fallback'
                  : 'User touch tap fallback',
              coordinateSystem,
            });
          }
        }
        pointerCaptureRef.current = null;
        pointerDragStartRef.current = null;
        pointerDragStartClientRef.current = null;
        pointerDragLastTargetRef.current = null;
        pointerDragMovedRef.current = false;
        pointerMouseButtonDownRef.current = false;
        touchDragStartRef.current = null;
        activeTouchGestureRef.current = null;
        event.currentTarget.releasePointerCapture?.(deferredPointerId);
        resetTrackedTouchSequence();
        if (touch) {
          updateLocalCursorOverlay(touch.clientX, touch.clientY, {
            visible: true,
            pressed: false,
            source: 'touch',
          });
        }
        preventDefaultIfAllowed(event);
        return;
      }

      if (shouldDeferSingleTouchToPointerPath(event.touches.length)) {
        preventDefaultIfAllowed(event);
        return;
      }

      const activeGesture = activeTouchGestureRef.current;
      if (!activeGesture) {
        return;
      }

      if (event.touches.length >= 2) {
        const [firstTouch, secondTouch] = Array.from(event.touches);
        if (!firstTouch || !secondTouch) {
          return;
        }
        const centroid = getTouchCentroid(firstTouch, secondTouch);
        activeTouchGestureRef.current = {
          kind: 'two-finger',
          initialDistance: getTouchDistance(firstTouch, secondTouch),
          initialPanX: panOffsetRef.current.x,
          initialPanY: panOffsetRef.current.y,
          initialZoom: zoomRef.current,
          initialCentroidX: centroid.x,
          initialCentroidY: centroid.y,
          lastCentroidX: centroid.x,
          lastCentroidY: centroid.y,
          mode: 'pending',
        };
        return;
      }

      if (activeGesture.kind === 'two-finger') {
        activeTouchGestureRef.current = null;
        preventDefaultIfAllowed(event);
        return;
      }

      if (activeGesture.kind === 'tap') {
        if (!activeGesture.moved) {
          const tapClientX = touch?.clientX ?? activeGesture.startX;
          const tapClientY = touch?.clientY ?? activeGesture.startY;
          const coords = convertToVideoCoordinates(tapClientX, tapClientY);
          const { target, coordinateSystem } = resolveInteractionPoints(coords);
          const clickType = getTouchClickType();
          updateLocalCursorOverlay(tapClientX, tapClientY, {
            visible: true,
            pressed: true,
            pulse: true,
            source: 'touch',
          });
          if (releaseCursorPressTimerRef.current != null) {
            window.clearTimeout(releaseCursorPressTimerRef.current);
          }
          releaseCursorPressTimerRef.current = window.setTimeout(() => {
            setLocalCursorOverlay(prev => (prev.pressed ? { ...prev, pressed: false } : prev));
          }, 120);
          if (target) {
            suppressNextSyntheticClick();
            void interaction.click({
              x: target.x,
              y: target.y,
              clickType,
              reason: clickType === 'right' ? 'User trackpad right tap' : 'User trackpad tap',
              coordinateSystem,
            });
          }
        }
        activeTouchGestureRef.current = null;
        touchDragStartRef.current = null;
        preventDefaultIfAllowed(event);
        return;
      }

      activeTouchGestureRef.current = null;
      touchDragStartRef.current = null;
      preventDefaultIfAllowed(event);
    },
    [
      convertToVideoCoordinates,
      getTouchClickType,
      interaction,
      isInteractive,
      releaseActiveRemoteMouseButton,
      releaseActiveTouchMouseButton,
      resetTrackedTouchSequence,
      resolveInteractionPoints,
      shouldDeferSingleTouchToPointerPath,
      suppressNextSyntheticClick,
      updateLocalCursorOverlay,
    ]
  );

  const handleTouchCancel = useCallback(
    (event?: TouchEvent<HTMLDivElement>) => {
      const touch = event?.changedTouches[0] ?? event?.touches[0];
      // touchcancel is a lifecycle interruption, not touchend. Never synthesize a drag from it.
      cancelPendingMouseDrag();
      touchDragAtomicFallbackRef.current = false;
      resetTrackedTouchSequence();
      releaseActiveRemoteMouseButton('touch cancel', touch?.clientX, touch?.clientY);
      if (event && shouldDeferSingleTouchToPointerPath(event.touches.length)) {
        preventDefaultIfAllowed(event);
      }
      if (trackpadTouchStartTimerRef.current != null) {
        window.clearTimeout(trackpadTouchStartTimerRef.current);
        trackpadTouchStartTimerRef.current = null;
      }
      if (touchDragHoldTimerRef.current != null) {
        window.clearTimeout(touchDragHoldTimerRef.current);
        touchDragHoldTimerRef.current = null;
      }
      clearPendingTouchTap();
      activeTouchGestureRef.current = null;
      touchDragStartRef.current = null;
      pointerMouseButtonDownRef.current = false;
    },
    [
      cancelPendingMouseDrag,
      clearPendingTouchTap,
      releaseActiveRemoteMouseButton,
      resetTrackedTouchSequence,
      shouldDeferSingleTouchToPointerPath,
    ]
  );

  useEffect(() => {
    const container = interactiveContainerRef.current;
    if (!container || !isInteractive || isPreview || (!nativeMobileInput && !detectMobileEmbed())) {
      return;
    }
    let width = container.clientWidth;
    let height = container.clientHeight;
    const updateGeometry = () => {
      const nextWidth = container.clientWidth;
      const nextHeight = container.clientHeight;
      if (width === nextWidth && height === nextHeight) return;
      width = nextWidth;
      height = nextHeight;

      // A fold, rotation or keyboard resize invalidates gesture start coordinates.
      // Retire the old press at its last remote point, then wait for fingers to lift.
      const touchPointers = new Set(activeTouchPointerIdsRef.current);
      const hadTouch = touchPointers.size > 0 || activeTouchGestureRef.current !== null;
      const hadPress = hadTouch || pointerMouseButtonDownRef.current || mouseFallbackButtonDownRef.current;
      handleTouchCancel();
      activeTouchPointerIdsRef.current = touchPointers;
      suppressRemoteTouchPointerUntilReleaseRef.current = hadTouch;
      pointerDragStartRef.current = null;
      pointerDragStartClientRef.current = null;
      pointerDragLastTargetRef.current = null;
      mouseDragStartRef.current = null;
      pointerDragMovedRef.current = false;
      if (hadPress) suppressNextSyntheticClick();
      if (trackpadRafRef.current !== null) {
        window.cancelAnimationFrame(trackpadRafRef.current);
        trackpadRafRef.current = null;
      }
      pendingTrackpadDeltaRef.current = { x: 0, y: 0 };
      if (pendingMoveTimeoutRef.current !== null) {
        window.clearTimeout(pendingMoveTimeoutRef.current);
        pendingMoveTimeoutRef.current = null;
      }
      pendingMoveEventRef.current = null;
      setClampedPanOffset(panOffsetRef.current);
    };
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(updateGeometry);
    observer?.observe(container);
    window.addEventListener('resize', updateGeometry);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', updateGeometry);
    };
  }, [handleTouchCancel, isInteractive, isPreview, nativeMobileInput, setClampedPanOffset, suppressNextSyntheticClick]);

  useEffect(() => {
    if (!isInteractive) {
      return undefined;
    }

    const isEventInsideInteractiveContainer = (event: Event): boolean => {
      const container = interactiveContainerRef.current;
      return Boolean(container && event.target instanceof Node && container.contains(event.target));
    };

    const releaseForWindowEvent = (reason: string) => {
      releaseActiveRemoteMouseButton(reason);
      resetTrackedTouchSequence();
      pointerCaptureRef.current = null;
      fnProxyActiveRef.current = false;
    };

    const handleWindowMouseUp = (event: globalThis.MouseEvent) => {
      if (event.button !== 0 || isEventInsideInteractiveContainer(event)) return;
      releaseActiveRemoteMouseButton('window mouseup', event.clientX, event.clientY);
      mouseDragStartRef.current = null;
    };
    const handleWindowPointerUp = (event: globalThis.PointerEvent) => {
      if (isEventInsideInteractiveContainer(event)) {
        return;
      }
      releaseActiveRemoteMouseButton('window pointerup', event.clientX, event.clientY);
      if (event.pointerType === 'touch') {
        releaseTrackedTouchPointer(event.pointerId);
        if (activeTouchPointerIdsRef.current.size === 0) {
          resetTrackedTouchSequence();
        }
      }
    };
    const handleWindowPointerCancel = (event: globalThis.PointerEvent) => {
      releaseActiveRemoteMouseButton('window pointercancel', event.clientX, event.clientY);
      if (event.pointerType === 'touch' && !isEventInsideInteractiveContainer(event)) {
        releaseTrackedTouchPointer(event.pointerId);
        if (activeTouchPointerIdsRef.current.size === 0) {
          resetTrackedTouchSequence();
        }
      }
      pointerCaptureRef.current = null;
    };
    const handleBlur = () => releaseForWindowEvent('window blur');
    const handleVisibilityChange = () => {
      if (document.visibilityState !== 'visible') {
        releaseForWindowEvent('document hidden');
      }
    };

    window.addEventListener('mouseup', handleWindowMouseUp, true);
    window.addEventListener('pointerup', handleWindowPointerUp, true);
    window.addEventListener('pointercancel', handleWindowPointerCancel, true);
    window.addEventListener('blur', handleBlur);
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      window.removeEventListener('mouseup', handleWindowMouseUp, true);
      window.removeEventListener('pointerup', handleWindowPointerUp, true);
      window.removeEventListener('pointercancel', handleWindowPointerCancel, true);
      window.removeEventListener('blur', handleBlur);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      releaseForWindowEvent('stream input cleanup');
    };
  }, [
    isInteractive,
    releaseActiveRemoteMouseButton,
    releaseTrackedTouchPointer,
    resetTrackedTouchSequence,
  ]);

  useEffect(() => {
    return () => {
      pointerDragStartRef.current = null;
      pointerDragStartClientRef.current = null;
      pointerDragLastTargetRef.current = null;
      mouseDragStartRef.current = null;
      mouseFallbackButtonDownRef.current = false;
      pointerDragMovedRef.current = false;
      releaseActiveRemoteMouseButton('stream interaction unmount');
      activeTouchPointerIdsRef.current.clear();
      suppressRemoteTouchPointerUntilReleaseRef.current = false;
      nativePinchGestureRef.current = null;
      activeTouchGestureRef.current = null;
      if (pendingMoveTimeoutRef.current != null) {
        window.clearTimeout(pendingMoveTimeoutRef.current);
      }
      if (touchDragHoldTimerRef.current != null) {
        window.clearTimeout(touchDragHoldTimerRef.current);
      }
      clearPendingKeyboardType();
      clearPendingTouchTap();
      touchDragStartRef.current = null;
    };
    // This cleanup must be unmount-only. Running it on ordinary re-renders clears
    // active drag state between mousemove and mouseup, which turns drags into clicks.
  }, [cancelPendingMouseDrag, clearPendingKeyboardType]);

  const hasStreamInputFocus = useCallback(() => {
    if (hasExplicitRemoteKeyboardOwnership()) {
      return true;
    }
    const container = interactiveContainerRef.current;
    const streamHasDomFocus =
      typeof document !== 'undefined' &&
      container != null &&
      (document.activeElement === container || container.contains(document.activeElement));
    const hover = hoverFocusedRef.current;
    const capture = pointerCaptureRef.current != null;
    const now = Date.now();
    const recent = now - lastPointerActivityRef.current < 4000;
    const recentKeyboard =
      now - lastKeyboardInputForwardedAtRef.current < KEYBOARD_INPUT_FOCUS_LEASE_MS;
    if (isLocalEditableElementFocused(keyboardCaptureInputRef.current)) {
      return false;
    }
    return hover || capture || streamHasDomFocus || recent || recentKeyboard;
  }, [hasExplicitRemoteKeyboardOwnership]);

  const syncBrowserClipboardToRemote = useCallback(async (): Promise<void> => {
    if (
      !interaction.isReady ||
      typeof navigator === 'undefined' ||
      !navigator.clipboard?.readText
    ) {
      return;
    }
    try {
      const text = await navigator.clipboard.readText();
      await interaction.clipboard({
        text,
        sensitive: true,
      });
    } catch (error) {
      console.warn('[WebRTCLiveStreamInteractions] Failed to sync browser clipboard to remote', {
        error,
      });
    }
  }, [interaction]);

  const dispatchLocalClipboardPaste = useCallback(
    (
      keyPayload: {
        key: string;
        reason: string;
        modifiers?: {
          shift?: boolean;
          control?: boolean;
          option?: boolean;
          command?: boolean;
        };
      },
      clipboardText?: string
    ) => {
      flushPendingKeyboardType();
      enqueueKeyboardActionDispatch(async () => {
        if (!supportsInput('clipboard') && supportsInput('type')) {
          const text = clipboardText ?? await navigator.clipboard?.readText().catch(() => '');
          if (text) await interaction.type({ text, sensitive: true });
          return;
        }
        if (clipboardText !== undefined) {
          await interaction.clipboard({
            text: clipboardText,
            sensitive: true,
          });
        } else {
          await syncBrowserClipboardToRemote();
        }
        await interaction.key(keyPayload);
      });
    },
    [
      enqueueKeyboardActionDispatch,
      flushPendingKeyboardType,
      interaction,
      supportsInput,
      syncBrowserClipboardToRemote,
    ]
  );

  const scheduleLocalClipboardPasteFallback = useCallback(
    (keyPayload: NonNullable<typeof pendingClipboardPasteKeyPayloadRef.current>) => {
      if (pendingClipboardPasteFallbackTimerRef.current != null) {
        window.clearTimeout(pendingClipboardPasteFallbackTimerRef.current);
      }
      pendingClipboardPasteKeyPayloadRef.current = keyPayload;
      // A native paste event exposes clipboardData without the permission and focus restrictions
      // of navigator.clipboard. Give Chromium enough time to deliver that event before invoking
      // the async Clipboard API fallback. A zero-delay timer can win that race, causing both paths
      // to forward the same paste and briefly surfacing browser clipboard UI at the hidden input.
      pendingClipboardPasteFallbackTimerRef.current = window.setTimeout(() => {
        pendingClipboardPasteFallbackTimerRef.current = null;
        const pendingKeyPayload = pendingClipboardPasteKeyPayloadRef.current;
        pendingClipboardPasteKeyPayloadRef.current = null;
        if (pendingKeyPayload) {
          dispatchLocalClipboardPaste(pendingKeyPayload);
        }
      }, NATIVE_PASTE_EVENT_GRACE_MS);
    },
    [dispatchLocalClipboardPaste]
  );

  const readRemoteClipboardText = useCallback(async (): Promise<string> => {
    if (!sessionId || !employeeId) {
      return '';
    }
    const response = await runtimeAPI.requestEndpoint(
      RuntimeApiEndpoint.GET_REMOTE_DESKTOP_WEB_RTC_CLIPBOARD,
      {
        input: {
          sessionId,
        },
        query: {
          employeeId,
          ...(deviceId ? { deviceId } : {}),
        },
        transport: deviceId ? 'http' : undefined,
      }
    );
    return response &&
      typeof response === 'object' &&
      typeof (response as { text?: unknown }).text === 'string'
      ? (response as { text: string }).text
      : '';
  }, [deviceId, employeeId, sessionId]);

  const readRemoteClipboardTextAfterCopy = useCallback(
    async (sentinel: string): Promise<string> => {
      const startedAt = Date.now();
      await delay(REMOTE_CLIPBOARD_COPY_INITIAL_DELAY_MS);
      while (Date.now() - startedAt < REMOTE_CLIPBOARD_COPY_TIMEOUT_MS) {
        const text = await readRemoteClipboardText();
        if (text !== sentinel) {
          return text;
        }
        await delay(REMOTE_CLIPBOARD_COPY_POLL_INTERVAL_MS);
      }
      throw new Error('Remote clipboard did not change after copy shortcut');
    },
    [readRemoteClipboardText]
  );

  const writeRemoteClipboardPromiseToBrowser = useCallback(async (textPromise: Promise<string>) => {
    if (typeof navigator === 'undefined' || !navigator.clipboard) {
      return;
    }
    const rejectEmptyText = async (): Promise<Blob> => {
      const text = await textPromise;
      if (text.length === 0) {
        throw new Error('Remote clipboard is empty after copy shortcut');
      }
      return new Blob([text], { type: 'text/plain' });
    };
    try {
      if (typeof ClipboardItem !== 'undefined' && typeof navigator.clipboard.write === 'function') {
        await navigator.clipboard.write([
          new ClipboardItem({
            'text/plain': rejectEmptyText(),
          }),
        ]);
        return;
      }
      if (typeof navigator.clipboard.writeText === 'function') {
        const text = await textPromise;
        if (text.length > 0) {
          await navigator.clipboard.writeText(text);
        }
      }
    } catch (error) {
      console.warn('[WebRTCLiveStreamInteractions] Failed to sync remote clipboard to browser', {
        error,
      });
    }
  }, []);

  const copyRemoteSelectionToBrowserClipboard = useCallback(
    async (keyPayload: {
      key: string;
      reason: string;
      modifiers?: {
        shift?: boolean;
        control?: boolean;
        option?: boolean;
        command?: boolean;
      };
    }): Promise<void> => {
      const sentinel = `__aglit_remote_copy_${Date.now().toString(36)}_${Math.random()
        .toString(36)
        .slice(2)}__`;
      const textPromise = (async () => {
        // Remember the remote clipboard so a copy with nothing selected does not
        // leave the sentinel behind for the next remote paste.
        const previousText = await readRemoteClipboardText().catch(() => null);
        await interaction.clipboard({ text: sentinel, sensitive: true });
        await interaction.key(keyPayload);
        try {
          return await readRemoteClipboardTextAfterCopy(sentinel);
        } catch (error) {
          if (previousText !== null) {
            await interaction.clipboard({ text: previousText, sensitive: true }).catch(() => undefined);
          }
          throw error;
        }
      })();
      await writeRemoteClipboardPromiseToBrowser(textPromise);
    },
    [interaction, readRemoteClipboardText, readRemoteClipboardTextAfterCopy, writeRemoteClipboardPromiseToBrowser]
  );

  const processKeyboardEvent = useCallback(
    (
      event: ReactKeyboardEvent<HTMLElement> | globalThis.KeyboardEvent,
      options?: {
        allowGlobalFnProxy?: boolean;
        allowGlobalKeyboard?: boolean;
        allowNativeCapture?: boolean;
      }
    ) => {
      if (!isInteractive || !interaction.isReady) {
        return;
      }
      // A DOM selection outside this stream belongs to the local page, even if a
      // previous stream click still owns the keyboard lease. Let the browser emit
      // its native copy event so the chat timeline can copy the selected text.
      if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === 'c') {
        const selection = window.getSelection();
        const container = interactiveContainerRef.current;
        if (
          selection &&
          !selection.isCollapsed &&
          selection.toString() &&
          selection.anchorNode &&
          selection.focusNode &&
          !container?.contains(selection.anchorNode) &&
          !container?.contains(selection.focusNode)
        ) {
          return;
        }
      }
      const hasExplicitOwnership = hasExplicitRemoteKeyboardOwnership();
      if (event.defaultPrevented && !hasExplicitOwnership && !options?.allowNativeCapture) {
        return;
      }
      const nativeEvent = 'nativeEvent' in event ? event.nativeEvent : event;
      if (processedKeyboardEventsRef.current.has(nativeEvent)) {
        return;
      }
      processedKeyboardEventsRef.current.add(nativeEvent);
      const container = interactiveContainerRef.current;
      const allowGlobalFnProxy = options?.allowGlobalFnProxy === true;
      const isFnProxyEvent = isFnProxyKeyboardEvent(event);
      if (isFnProxyEvent) {
        fnProxyActiveRef.current = true;
        return;
      }
      if (fnProxyActiveRef.current && !allowGlobalFnProxy) {
        return;
      }
      const allowGlobalKeyboard = options?.allowGlobalKeyboard === true;
      const isRemoteKeyboardCaptureTarget = event.target === keyboardCaptureInputRef.current;
      const isRemoteKeyboardCaptureFocused =
        document.activeElement === keyboardCaptureInputRef.current;
      // The stream deliberately focuses this hidden textarea after a click. Its focus is
      // sufficient ownership for physical special keys and modified chords; do not require the
      // independently-derived stream identity to be ready before accepting those keydowns.
      const allowNativeCapture =
        options?.allowNativeCapture === true || isRemoteKeyboardCaptureTarget;
      if (
        container &&
        event.target !== container &&
        !allowNativeCapture &&
        !allowGlobalFnProxy &&
        !allowGlobalKeyboard
      ) {
        return;
      }
      const editableTarget = isEditableKeyboardTarget(event.target);
      const editableFocused = isLocalEditableElementFocused(keyboardCaptureInputRef.current);
      // Local editors always own their text. A prior click on the remote stream may leave
      // explicit remote keyboard ownership active, but that must not mirror characters from
      // the type panel (or any other local input) key-by-key before the panel sends the exact
      // composed value through interaction.type().
      if (
        (editableTarget || editableFocused) &&
        !allowGlobalFnProxy &&
        !allowNativeCapture &&
        !isRemoteKeyboardCaptureTarget &&
        !isRemoteKeyboardCaptureFocused
      ) {
        return;
      }
      const wantsKeyboard = allowNativeCapture || hasStreamInputFocus();
      const mappedSpecialKey = mapSpecialKeyFromKeyboardEvent(event.key);
      const isUnmodifiedSpace =
        mappedSpecialKey === 'space' && !event.metaKey && !event.ctrlKey && !event.altKey;
      const isUnmodifiedPrintable =
        !mappedSpecialKey &&
        event.key.length === 1 &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey;
      const nativeKeyboardEvent = 'nativeEvent' in event ? event.nativeEvent : event;
      const isComposing =
        ('isComposing' in event && event.isComposing === true) ||
        ('isComposing' in nativeKeyboardEvent && nativeKeyboardEvent.isComposing === true) ||
        ('keyCode' in nativeKeyboardEvent && nativeKeyboardEvent.keyCode === 229);
      const requiresTextInputEvent =
        isComposing ||
        event.key === 'Dead' ||
        event.key === 'Process' ||
        event.key === 'Unidentified';
      // Ordinary hardware keys have one authoritative, cancelable keydown. Dispatching that
      // event and preventing its DOM default gives us exact-once remote text even when Chromium,
      // native automation, or a focus transition never produces a later `input` event. IME/dead
      // keys deliberately remain on the composition/input path because only that event contains
      // the committed text. Mobile virtual keyboards commonly emit input without keydown and are
      // handled by handleKeyboardCaptureInput below.
      if (
        (isRemoteKeyboardCaptureTarget || allowNativeCapture) &&
        (isUnmodifiedPrintable || isUnmodifiedSpace) &&
        requiresTextInputEvent
      ) {
        return;
      }
      const lowerKey = event.key.toLowerCase();
      const isRemoteClipboardShortcut =
        !event.altKey &&
        (lowerKey === 'c' || lowerKey === 'v') &&
        (remoteDesktopPlatform === 'mac'
          ? event.metaKey
          : remoteDesktopPlatform === 'windows' || remoteDesktopPlatform === 'linux'
            ? event.metaKey || event.ctrlKey
            : event.metaKey || event.ctrlKey);
      const isPasteShortcut = isRemoteClipboardShortcut && lowerKey === 'v';
      const isCopyShortcut = isRemoteClipboardShortcut && lowerKey === 'c';
      const buildRemoteModifiers = () =>
        isRemoteClipboardShortcut
          ? remoteDesktopPlatform === 'mac'
            ? {
                shift: event.shiftKey || undefined,
                control: undefined,
                option: undefined,
                command: true,
              }
            : remoteDesktopPlatform === 'windows' || remoteDesktopPlatform === 'linux'
              ? {
                  shift: event.shiftKey || undefined,
                  control: true,
                  option: undefined,
                  command: undefined,
                }
              : {
                  shift: event.shiftKey || undefined,
                  control: event.ctrlKey || undefined,
                  option: event.altKey || undefined,
                  command: event.metaKey || undefined,
                }
          : {
              shift: event.shiftKey || undefined,
              control: event.ctrlKey || undefined,
              option: event.altKey || undefined,
              command: event.metaKey || undefined,
            };
      // For modified shortcuts (Cmd/Ctrl + letter like C/V for clipboard ops), be
      // extra permissive: if we have an interactive container at all, forward the
      // chord even if hover/focus detection is momentarily off.
      const isModifiedShortcut =
        (event.metaKey || event.ctrlKey || event.altKey) &&
        (event.key.length === 1 || mappedSpecialKey != null);
      // Editing keys like Backspace/Delete should also be lenient (common in remote
      // desktop after a click to focus a field; user may not have recent pointer
      // hover if they've moved the mouse away or are purely keyboard editing).
      const isEditingKey = event.key === 'Backspace' || event.key === 'Delete';
      const pageHasNoFocusedInput =
        typeof document !== 'undefined' &&
        (document.activeElement == null ||
          document.activeElement === document.body ||
          document.activeElement === document.documentElement);
      if (
        !wantsKeyboard &&
        !pageHasNoFocusedInput &&
        !(isModifiedShortcut && interactiveContainerRef.current != null) &&
        !allowGlobalFnProxy &&
        !isEditingKey
      ) {
        return;
      }
      // Preventing the paste keydown suppresses Chromium's native paste event. Let that event
      // fire so clipboardData can be read reliably even when navigator.clipboard is denied.
      if (!isPasteShortcut) {
        preventDefaultIfAllowed(event);
      }
      event.stopPropagation();
      if (
        'stopImmediatePropagation' in event &&
        typeof event.stopImmediatePropagation === 'function'
      ) {
        event.stopImmediatePropagation();
      }

      // Keep the hidden capture focused after a physical Ctrl chord (SIGINT, etc.).
      // Do not steal focus from the stream container for Command+C clipboard chords.
      if (
        event.ctrlKey &&
        !event.metaKey &&
        document.activeElement !== keyboardCaptureInputRef.current &&
        document.activeElement !== typeInputRef.current &&
        !isEditableKeyboardTarget(event.target)
      ) {
        focusKeyboardCapture();
      } else if (
        interactiveContainerRef.current &&
        document.activeElement !== interactiveContainerRef.current &&
        document.activeElement !== keyboardCaptureInputRef.current &&
        !isEditableKeyboardTarget(event.target)
      ) {
        interactiveContainerRef.current.focus();
      }
      lastKeyboardInputForwardedAtRef.current = Date.now();

      if (mappedSpecialKey && platformModifierKeys.has(mappedSpecialKey)) {
        if (mappedSpecialKey === 'fn') {
          preventDefaultIfAllowed(event);
        }
        return;
      }

      if (isUnmodifiedSpace) {
        preventDefaultIfAllowed(event);
        queueKeyboardType(' ');
      } else if (mappedSpecialKey) {
        preventDefaultIfAllowed(event);
        flushPendingKeyboardType();
        if (
          mappedSpecialKey === 'backspace' &&
          !event.shiftKey &&
          !event.ctrlKey &&
          !event.altKey &&
          !event.metaKey
        ) {
          enqueueKeyboardBackspaceDispatch();
        } else {
          enqueueKeyboardActionDispatch(() =>
            interaction.key({
              key: mappedSpecialKey,
              reason: 'User key press',
              modifiers: buildRemoteModifiers(),
            })
          );
        }
      } else if (event.key.length === 1 && (event.metaKey || event.ctrlKey || event.altKey)) {
        if (!isPasteShortcut) {
          preventDefaultIfAllowed(event);
        }
        flushPendingKeyboardType();
        const keyPayload = {
          key: event.key,
          reason: 'User modified key press',
          modifiers: buildRemoteModifiers(),
        };
        if (isPasteShortcut) {
          scheduleLocalClipboardPasteFallback(keyPayload);
        } else if (isCopyShortcut) {
          enqueueKeyboardActionDispatch(async () => {
            await copyRemoteSelectionToBrowserClipboard(keyPayload);
          });
        } else {
          enqueueKeyboardActionDispatch(() => interaction.key(keyPayload));
        }
      } else if (event.key.length === 1) {
        preventDefaultIfAllowed(event);
        queueKeyboardType(event.key);
      } else if (event.key === 'Enter') {
        preventDefaultIfAllowed(event);
        flushPendingKeyboardType();
        enqueueKeyboardActionDispatch(() =>
          interaction.key({
            key: 'enter',
            reason: 'User Enter key press',
            modifiers: {
              shift: event.shiftKey || undefined,
              control: event.ctrlKey || undefined,
              option: event.altKey || undefined,
              command: event.metaKey || undefined,
            },
          })
        );
      } else if (event.key === 'Tab') {
        preventDefaultIfAllowed(event);
        flushPendingKeyboardType();
        enqueueKeyboardActionDispatch(() =>
          interaction.key({
            key: 'tab',
            reason: 'User Tab key press',
            modifiers: {
              shift: event.shiftKey || undefined,
              control: event.ctrlKey || undefined,
              option: event.altKey || undefined,
              command: event.metaKey || undefined,
            },
          })
        );
      } else if (event.key === 'Backspace') {
        preventDefaultIfAllowed(event);
        flushPendingKeyboardType();
        enqueueKeyboardActionDispatch(() =>
          interaction.key({
            key: 'backspace',
            reason: 'User Backspace key press',
            modifiers: {
              shift: event.shiftKey || undefined,
              control: event.ctrlKey || undefined,
              option: event.altKey || undefined,
              command: event.metaKey || undefined,
            },
          })
        );
      } else if (event.key === 'Delete') {
        preventDefaultIfAllowed(event);
        flushPendingKeyboardType();
        enqueueKeyboardActionDispatch(() =>
          interaction.key({
            key: 'delete',
            reason: 'User Delete key press',
            modifiers: {
              shift: event.shiftKey || undefined,
              control: event.ctrlKey || undefined,
              option: event.altKey || undefined,
              command: event.metaKey || undefined,
            },
          })
        );
      }
    },
    [
      flushPendingKeyboardType,
      enqueueKeyboardActionDispatch,
      enqueueKeyboardBackspaceDispatch,
      focusKeyboardCapture,
      hasExplicitRemoteKeyboardOwnership,
      hasStreamInputFocus,
      interaction,
      isInteractive,
      platformModifierKeys,
      queueKeyboardType,
      copyRemoteSelectionToBrowserClipboard,
      remoteDesktopPlatform,
      scheduleLocalClipboardPasteFallback,
      syncBrowserClipboardToRemote,
    ]
  );

  const handleKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
      processKeyboardEvent(event);
    },
    [processKeyboardEvent]
  );

  const handleNativeKeyboardKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLElement>) => {
      const mappedSpecialKey = mapSpecialKeyFromKeyboardEvent(event.key);
      // A physical Ctrl chord is always remote input. In particular, Ctrl+C on a Mac
      // terminal must remain SIGINT and must never enter the browser clipboard-copy path.
      if (event.ctrlKey && !event.metaKey && (event.key.length === 1 || mappedSpecialKey)) {
        const nativeEvent = 'nativeEvent' in event ? event.nativeEvent : event;
        processedKeyboardEventsRef.current.add(nativeEvent);
        preventDefaultIfAllowed(event);
        event.stopPropagation();
        flushPendingKeyboardType();
        lastKeyboardInputForwardedAtRef.current = Date.now();
        if (
          event.target === keyboardCaptureInputRef.current ||
          (!isEditableKeyboardTarget(event.target) &&
            document.activeElement !== typeInputRef.current)
        ) {
          focusKeyboardCapture();
        }
        enqueueKeyboardActionDispatch(() =>
          interaction.key({
            key: mappedSpecialKey ?? event.key,
            reason: 'User physical control chord from native keyboard capture',
            modifiers: {
              shift: event.shiftKey || undefined,
              control: true,
              option: event.altKey || undefined,
            },
          })
        );
        return;
      }
      processKeyboardEvent(event, {
        allowGlobalKeyboard: true,
        allowNativeCapture: true,
      });
    },
    [
      enqueueKeyboardActionDispatch,
      flushPendingKeyboardType,
      focusKeyboardCapture,
      interaction,
      processKeyboardEvent,
    ]
  );

  useEffect(() => {
    if (!isInteractive) {
      fnProxyActiveRef.current = false;
      // Keep the keyboard seat across Take control / exclusive-input flips.
      // Clearing it here forced another click after swapping employees.
      return undefined;
    }

    const handleWindowKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.target instanceof Element && event.target.closest('[data-stream-viewers]')) return;
      // An open local menu or dialog (model picker, selectors) owns Escape unless the
      // stream itself holds keyboard focus. Hover or a recent stream click must not send
      // that Escape to the remote computer and leave the menu open.
      if (event.key === 'Escape' && hasOpenEscapeLayer()) {
        const active = document.activeElement;
        const container = interactiveContainerRef.current;
        if (active !== keyboardCaptureInputRef.current && !(container && active && container.contains(active))) return;
      }
      if (!hasExplicitRemoteKeyboardOwnership() && !hasStreamInputFocus()) {
        return;
      }
      if (isFnProxyKeyboardEvent(event)) {
        if (!hasStreamInputFocus()) {
          return;
        }
        fnProxyActiveRef.current = true;
        return;
      }
      if (!fnProxyActiveRef.current) {
        if (!hasStreamInputFocus()) {
          return;
        }
        processKeyboardEvent(event, { allowGlobalKeyboard: true });
        return;
      }
      processKeyboardEvent(event, { allowGlobalFnProxy: true, allowGlobalKeyboard: true });
    };

    const handleWindowKeyUp = (event: globalThis.KeyboardEvent) => {
      if (isFnProxyKeyboardEvent(event)) {
        fnProxyActiveRef.current = false;
      }
    };
    const handleWindowPaste = (event: globalThis.ClipboardEvent) => {
      const isRemoteKeyboardCaptureTarget = event.target === keyboardCaptureInputRef.current;
      const isRemoteKeyboardCaptureFocused =
        document.activeElement === keyboardCaptureInputRef.current;
      if (
        (!isRemoteKeyboardCaptureTarget &&
          !isRemoteKeyboardCaptureFocused &&
          isLocalEditableElementFocused(keyboardCaptureInputRef.current)) ||
        (!hasExplicitRemoteKeyboardOwnership() && !hasStreamInputFocus())
      ) {
        return;
      }
      const clipboardText = event.clipboardData?.getData('text/plain');
      if (clipboardText == null) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      if (pendingClipboardPasteFallbackTimerRef.current != null) {
        window.clearTimeout(pendingClipboardPasteFallbackTimerRef.current);
        pendingClipboardPasteFallbackTimerRef.current = null;
      }
      const keyPayload = pendingClipboardPasteKeyPayloadRef.current ?? {
        key: 'v',
        reason: 'User native paste event from live stream',
        modifiers:
          remoteDesktopPlatform === 'mac'
            ? { command: true }
            : remoteDesktopPlatform === 'windows' || remoteDesktopPlatform === 'linux'
              ? { control: true }
              : { command: true },
      };
      pendingClipboardPasteKeyPayloadRef.current = null;
      dispatchLocalClipboardPaste(keyPayload, clipboardText);
    };
    const handleWindowPointerDown = (event: globalThis.PointerEvent) => {
      const container = interactiveContainerRef.current;
      if (!container || !(event.target instanceof Node) || !container.contains(event.target)) {
        remoteKeyboardOwnershipTargetRef.current = null;
      }
    };

    const handleWindowBlur = () => {
      fnProxyActiveRef.current = false;
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState !== 'visible') {
        fnProxyActiveRef.current = false;
      }
    };

    window.addEventListener('keydown', handleWindowKeyDown, true);
    window.addEventListener('keyup', handleWindowKeyUp, true);
    window.addEventListener('paste', handleWindowPaste, true);
    window.addEventListener('pointerdown', handleWindowPointerDown, true);
    window.addEventListener('blur', handleWindowBlur);
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      window.removeEventListener('keydown', handleWindowKeyDown, true);
      window.removeEventListener('keyup', handleWindowKeyUp, true);
      window.removeEventListener('paste', handleWindowPaste, true);
      window.removeEventListener('pointerdown', handleWindowPointerDown, true);
      window.removeEventListener('blur', handleWindowBlur);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      fnProxyActiveRef.current = false;
      // Keep the keyboard seat when exclusive input flips isInteractive. Clearing
      // it here made typing die after swapping employees until another click.
      if (pendingClipboardPasteFallbackTimerRef.current != null) {
        window.clearTimeout(pendingClipboardPasteFallbackTimerRef.current);
        pendingClipboardPasteFallbackTimerRef.current = null;
      }
      pendingClipboardPasteKeyPayloadRef.current = null;
    };
  }, [
    dispatchLocalClipboardPaste,
    hasExplicitRemoteKeyboardOwnership,
    hasStreamInputFocus,
    isInteractive,
    processKeyboardEvent,
    remoteDesktopPlatform,
  ]);

  const handlePasswordSubmit = useCallback(async (text: string) => {
    if (!isInteractive || !interaction.isReady || !text || text.length > 4096) {
      throw new Error('Reconnect the desktop before filling a password.');
    }
    await interaction.type({ text, sensitive: true, directOnly: true });
  }, [interaction, isInteractive]);

  const handleTypeSubmit = useCallback(() => {
    // Native mobile automation and some IME/secure-input paths can update the DOM value
    // without React committing the controlled-input state before the user taps Send.
    // Read the focused editor at the submission boundary so the entire visible value is
    // dispatched once instead of sending stale/empty state or replaying character events.
    const value = typeInputRef.current?.value || typeInput;
    if (!value || !interaction.isReady) {
      return;
    }
    if (pendingModifier) {
      if (value.length === 1) {
        void interaction.key({
          key: value,
          reason: 'User type from live stream key panel',
          modifiers: {
            command: pendingModifier === 'command' || undefined,
            option: pendingModifier === 'option' || pendingModifier === 'alt' || undefined,
            control: pendingModifier === 'control' || undefined,
            shift: pendingModifier === 'shift' || undefined,
          },
        });
      } else {
        void interaction.type({
          text: value,
          reason: `User type from live stream key panel (${pendingModifier})`,
        });
      }
      setTypeInput('');
      setPendingModifier(null);
      window.setTimeout(() => {
        typeInputRef.current?.focus();
      }, 0);
      return;
    }
    void interaction.type({
      text: value,
      reason: 'User type from live stream key panel',
    });
    setTypeInput('');
    window.setTimeout(() => {
      typeInputRef.current?.focus();
    }, 0);
  }, [interaction, pendingModifier, typeInput]);

  const handleKeyboardCaptureInput = useCallback(
    (text: string) => {
      if (!text || !interaction.isReady) return;
      // Mobile virtual keyboards usually emit input events instead of printable keydowns.
      // Use the hardware keyboard's dispatch lane to keep text and editing keys ordered.
      queueKeyboardType(text);
    },
    [interaction.isReady, queueKeyboardType]
  );

  const handleReturnKeySubmit = useCallback(() => {
    if (!interaction.isReady) {
      return;
    }

    void interaction.key({
      key: 'enter',
      reason: 'User return key from live stream key panel',
      modifiers: {
        command: pendingModifier === 'command' || undefined,
        option: pendingModifier === 'option' || pendingModifier === 'alt' || undefined,
        control: pendingModifier === 'control' || undefined,
        shift: pendingModifier === 'shift' || undefined,
      },
    });
    setPendingModifier(null);
    window.setTimeout(() => {
      typeInputRef.current?.focus();
    }, 0);
  }, [interaction, pendingModifier]);

  const buildPlatformClipboardModifiers = useCallback(
    (shortcut: 'copy' | 'paste') => {
      if (remoteDesktopPlatform === 'mac') {
        return { command: true };
      }
      if (remoteDesktopPlatform === 'windows' || remoteDesktopPlatform === 'linux') {
        return { control: true };
      }
      return shortcut === 'copy' ? { command: true } : { control: true };
    },
    [remoteDesktopPlatform]
  );

  const handleRemoteCopyShortcut = useCallback(() => {
    if (!interaction.isReady) {
      return;
    }
    void (async () => {
      await copyRemoteSelectionToBrowserClipboard({
        key: 'c',
        reason: 'User copy shortcut from live stream key panel',
        modifiers: buildPlatformClipboardModifiers('copy'),
      });
    })();
  }, [buildPlatformClipboardModifiers, copyRemoteSelectionToBrowserClipboard, interaction.isReady]);

  const handleRemoteControlCopyShortcut = useCallback(() => {
    if (!interaction.isReady) {
      return;
    }
    void interaction.key({
      key: 'c',
      reason: 'User Ctrl+C shortcut from live stream key panel',
      modifiers: { control: true },
    });
  }, [interaction]);

  const handleRemotePasteShortcut = useCallback(() => {
    if (!interaction.isReady) {
      return;
    }
    void (async () => {
      await syncBrowserClipboardToRemote();
      await interaction.key({
        key: 'v',
        reason: 'User paste shortcut from live stream key panel',
        modifiers: buildPlatformClipboardModifiers('paste'),
      });
    })();
  }, [buildPlatformClipboardModifiers, interaction, syncBrowserClipboardToRemote]);

  const handleDeviceButton = useCallback(
    (event: Extract<DeviceControlEvent,{type:'key'}>) => {
      if (!interaction.isReady || (event.keyEvent && event.keyEvent !== 'press')) return;
      flushPendingKeyboardType();
      setPendingModifier(null);
      void interaction.key({ key:event.key, repeat:event.repeat, reason: 'User device action',
        modifiers:event.modifiers ?? {} });
    },
    [flushPendingKeyboardType, interaction]
  );

  const handleFixedKey = useCallback(
    (key: string) => {
      if (!interaction.isReady) {
        return;
      }
      if (['command', 'control', 'option', 'alt', 'shift', 'fn'].includes(key)) {
        setPendingModifier(current => (current === key ? null : key));
        return;
      }
      if (key === 'backspace' && !pendingModifier) {
        flushPendingKeyboardType();
        enqueueKeyboardBackspaceDispatch();
        return;
      }
      void interaction.key({
        key,
        reason: 'User fixed key from live stream key panel',
        modifiers: {
          command: pendingModifier === 'command' || undefined,
          option: pendingModifier === 'option' || pendingModifier === 'alt' || undefined,
          control: pendingModifier === 'control' || undefined,
          shift: pendingModifier === 'shift' || undefined,
        },
      });
      setPendingModifier(null);
    },
    [enqueueKeyboardBackspaceDispatch, flushPendingKeyboardType, interaction, pendingModifier]
  );

  // Support dropping local files onto the live stream viewer.
  // - Forwards over webrtc so remote writes the file and feeds it to the focused
  //   app/terminal (e.g. path appears in terminal, or file is placed for DnD into GUI app).
  // - Caller with attachmentSessionId should also register the File(s) as pending
  //   chat attachments ("treated as an attachment").
  const handleFileDrop = useCallback(
    async (files: File[], clientX: number, clientY: number) => {
      if (!supportsInput('fileDrop') || !isInteractive || !interaction.isReady || files.length === 0) {
        return;
      }
      const coords = convertToVideoCoordinates(clientX, clientY);
      const { target, coordinateSystem } = resolveInteractionPoints(coords);
      if (!target) {
        return;
      }

      // Small files retain legacy complete-file input. Large files use a
      // versioned HTTP-only event, rejected by old hosts before any write.
      const chunkBytes = FILE_DROP_CHUNK_BYTES;
      const toBase64 = (bytes: Uint8Array): string => {
        let binary = '';
        for (let offset = 0; offset < bytes.length; offset += 0x8000) {
          binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
        }
        return btoa(binary);
      };

      for (const f of files) {
        if (f.size > FILE_DROP_MAX_BYTES) {
          showInputError('File transfers are limited to 16 MiB. Choose a smaller file.');
          console.warn('[WebRtcLiveStreamInteractions] Dropped file is too large to send', {
            name: f.name,
            size: f.size,
            maxBytes: FILE_DROP_MAX_BYTES,
          });
          continue;
        }
        try {
          const chunkCount = Math.max(1, Math.ceil(f.size / chunkBytes));
          const versioned = f.size > FILE_DROP_LEGACY_MAX_BYTES;
          const transferId = crypto.randomUUID();
          for (let chunkIndex = 0; chunkIndex < chunkCount; chunkIndex += 1) {
            const slice = f.slice(chunkIndex * chunkBytes, (chunkIndex + 1) * chunkBytes);
            const dataBase64 = toBase64(new Uint8Array(await slice.arrayBuffer()));
            await interaction.fileDrop({
              name: f.name,
              mimeType: f.type || undefined,
              size: f.size,
              dataBase64,
              ...(versioned ? { transferId, chunkIndex, chunkCount } : {}),
              x: target.x,
              y: target.y,
              coordinateSystem,
              reason: 'User dropped file onto WebRTC live stream',
            });
          }
        } catch (err) {
          showInputError('File transfer was not confirmed. Update the remote device if needed; check its transfer folder before retrying.');
          console.warn('[WebRtcLiveStreamInteractions] Versioned file transfer was not confirmed');
        }
      }
    },
    [convertToVideoCoordinates, interaction, isInteractive, resolveInteractionPoints, supportsInput, showInputError]
  );

  const handleSearchShortcut = useCallback(() => {
    if (!interaction.isReady) {
      return;
    }
    if (remoteDesktopPlatform === 'mac') {
      void interaction.key({
        key: 'space',
        reason: 'User Finder search shortcut from live stream toolbar',
        modifiers: { command: true },
      });
      return;
    }
    if (remoteDesktopPlatform === 'windows') {
      void interaction.key({
        key: 's',
        reason: 'User Windows search shortcut from live stream toolbar',
        modifiers: { command: true },
      });
      return;
    }
    void interaction.key({
      key: 'command',
      reason: 'User Linux app search shortcut from live stream toolbar',
    });
  }, [interaction, remoteDesktopPlatform]);

  const handlePlatformShortcut = useCallback(
    (shortcut: 'secure-attention') => {
      if (!interaction.isReady) {
        return;
      }
      if (shortcut === 'secure-attention' && remoteDesktopPlatform === 'windows') {
        void interaction.key({
          key: 'delete',
          reason: 'User secure attention shortcut from live stream toolbar',
          modifiers: {
            control: true,
            option: true,
          },
        });
      }
    },
    [interaction, remoteDesktopPlatform]
  );

  return {
    handlePasswordSubmit,
    notifyDeviceInputWarning,
    handleClick,
    handleContextMenu,
    handleDoubleClick,
    handleFileDrop,
    handleFixedKey,
    handleDeviceButton,
    handleKeyboardCaptureInput,
    handleKeyDown,
    handleNativeKeyboardKeyDown,
    handleMouseDown,
    handleMouseMove,
    handleMouseUp,
    handlePointerDown,
    handlePointerEnter,
    handlePointerLeave,
    handleLostPointerCapture,
    handlePointerMove,
    handlePointerCancel,
    handlePointerUp,
    handlePlatformShortcut,
    handleRemoteControlCopyShortcut,
    handleRemoteCopyShortcut,
    handleRemotePasteShortcut,
    handleReturnKeySubmit,
    handleSearchShortcut,
    handleTouchCancel,
    handleTouchEnd,
    handleTouchMove,
    handleTouchStart,
    handleTypeSubmit,
    handleVideoLoadedMetadata,
    handleWheel,
    interactiveContainerRef,
    keyboardCaptureInputRef,
    isInteractive: mode === 'interact' && !isPreview,
    keyPanelRows,
    localCursorOverlay,
    modifierPanelRows,
    pendingModifier,
    pointerMode,
    panOffset,
    setPointerMode,
    setShowTypePanel,
    setTypeInput,
    showTypePanel,
    typeInput,
    typeInputRef,
    zoom,
  };
};
