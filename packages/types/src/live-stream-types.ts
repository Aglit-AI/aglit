import type { CallToolResult } from './api';

/**
 * Live Stream Types
 *
 * All streams use a unified app/window model:
 * - appId: unique app identifier (appId for native apps, or well-known IDs)
 * - appName: human-readable app name
 * - windowId: unique window identifier within the app
 * - tabId/tabName: optional browser tab identity
 * - windowName: human-readable window name/title
 *
 * Well-known appIds:
 * - "terminal": terminal/shell (windowId = terminalSessionId, windowName = shell/cwd)
 * - "chat": chat transcript stream (windowId = sessionId, windowName = user ask)
 * - "file": file editor (windowId = filePath, windowName = filename)
 * - "desktop": full screen capture (windowId = displayId, windowName = "Display #N")
 * - Any appId: native macOS app (windowId = windowId, windowName = window title)
 *
 * Display title is derived as: "AppName: WindowName" (or just AppName if same)
 */

// ============================================================================
// Well-Known App IDs
// ============================================================================

/**
 * Well-known app IDs for system-level streams.
 * Note: Browsers are NOT special - they use their actual bundle IDs
 * (e.g., com.google.Chrome) and are treated as regular apps.
 */
export const WELL_KNOWN_APP_IDS = {
  TERMINAL: 'terminal',
  CHAT: 'chat',
  FILE: 'file',
  DESKTOP: 'desktop',
  MUSIC: 'music',
} as const;

// ============================================================================
// Window Identity Types (shared between window management and live streams)
// ============================================================================

/**
 * Window identity - the unified app/window model used across the system.
 * This type is shared between:
 * - Window management service (backend, platform-specific enumeration)
 * - Live stream events (frontend/backend, display and routing)
 * - Desktop capture targets (backend, screen capture)
 */
export interface WindowIdentity {
  /**
   * Unique app identifier.
   * - For native macOS apps: bundle ID (e.g., "com.apple.finder")
   * - Well-known IDs: "terminal", "file", "desktop"
   */
  appId: string;

  /**
   * Human-readable app name (e.g.,  "Terminal", "Finder", "Blender")
   */
  appName: string;

  /**
   * Unique window identifier within the app.
   * - For native apps: CGWindowNumber as string (e.g., "window:1234:0")
   * - For browser: windowId
   * - For terminal: terminalSessionId
   * - For file: filePath
   * - For desktop: displayId (as string)
   */
  windowId: string;

  /**
   * Optional browser tab identifier when available.
   * Primarily used for extension-backed browser streams where a tab can move between windows.
   */
  tabId?: string;

  /**
   * Optional browser tab title/name when available.
   * Kept separate from windowName so tab-level identity does not overwrite native window titles.
   */
  tabName?: string;

  /**
   * Current page URL for browser-backed streams.
   * Used to match configured website streams to hydrated stream records.
   */
  url?: string;

  /**
   * Current tab URL for browser-backed streams.
   * Kept separate from `url` for callers that distinguish page and tab identity.
   */
  tabUrl?: string;

  /**
   * Human-readable window name/title.
   * - For native apps: window title
   * - For browser: page title or URL
   * - For terminal: shell name or current directory
   * - For file: filename
   * - For desktop: "Display #N"
   */
  windowName: string;

  /**
   * App icon as a base64 data URL (e.g., "data:image/png;base64,...")
   */
  appIcon?: string | null;

  /**
   * Optional host OS platform for full desktop streams.
   * Examples: "darwin", "win32", "linux"
   */
  desktopPlatform?: string | null;
}

/**
 * Extended window identity with bounds information.
 * Used for desktop capture and window positioning.
 */
export interface WindowIdentityWithBounds extends WindowIdentity {
  /** Window bounds/geometry */
  bounds?: {
    x: number;
    y: number;
    width: number;
    height: number;
  };
  /** Whether this window belongs to the frontmost application */
  isFrontmost?: boolean;
  /** Process ID */
  pid?: number;
  /** CGWindowNumber on macOS */
  windowNumber?: number;
}

export type WellKnownAppId = (typeof WELL_KNOWN_APP_IDS)[keyof typeof WELL_KNOWN_APP_IDS];

const WELL_KNOWN_APP_ID_SET = new Set<string>(Object.values(WELL_KNOWN_APP_IDS));

/**
 * Minimal window identity information produced by capture/automation services.
 * Live stream controller hydrates missing app/window names before broadcasting.
 */
export type WindowIdentitySeed = Omit<WindowIdentity, 'appName' | 'windowName'> & {
  appName?: string;
  windowName?: string;
  desktopPlatform?: string | null;
};

/** Check if appId is a well-known system type */
export const isWellKnownAppId = (appId: string): appId is WellKnownAppId =>
  WELL_KNOWN_APP_ID_SET.has(appId);

/** Check if appId is a native app (bundle ID, not a well-known type) */
export const isNativeAppId = (appId: string): boolean => !WELL_KNOWN_APP_ID_SET.has(appId);

// ============================================================================
// Stream Types (deprecated - use appId instead)
// ============================================================================

/** @deprecated Use appId-based discrimination instead */
export type LiveStreamType =
  | 'terminal'
  | 'browser'
  | 'desktop'
  | 'app'
  | 'file'
  | 'image'
  | 'video';

/**
 * Derive legacy stream type from appId for backwards compatibility.
 * Note: Browsers are apps - they use bundle IDs and return 'app' type.
 */
export const getStreamTypeFromAppId = (appId: string): LiveStreamType => {
  switch (appId) {
    case WELL_KNOWN_APP_IDS.TERMINAL:
    case WELL_KNOWN_APP_IDS.CHAT:
      return 'terminal';
    case WELL_KNOWN_APP_IDS.FILE:
    case WELL_KNOWN_APP_IDS.MUSIC:
      return 'file';
    case WELL_KNOWN_APP_IDS.DESKTOP:
      return 'desktop';
    default:
      return 'app'; // Any bundle ID (including browsers) is an app
  }
};

/**
 * Internal managed stream types recognized by live stream controllers.
 * These map directly to the underlying capture surface (browser, desktop, etc.)
 */
export type ManagedStreamType = 'browser' | 'desktop' | 'app' | 'terminal' | 'file';

/**
 * Derive display title from appName and windowName/tabName.
 * Returns "AppName: Name" or just one if they're the same or one is missing.
 */
export const deriveStreamTitle = (
  appName?: string | null,
  windowName?: string | null,
  tabName?: string | null
): string => {
  const app = appName?.trim() || null;
  const tab = tabName?.trim() || null;
  const window = windowName?.trim() || null;
  const detail = tab || window;

  if (!app && !detail) {
    return 'Stream';
  }

  if (!detail || app?.toLowerCase() === detail?.toLowerCase()) {
    return app || 'Stream';
  }

  if (!app) {
    return detail;
  }

  // Avoid "Finder: Finder - Documents" - if windowName starts with appName, just use windowName
  if (detail.toLowerCase().startsWith(app.toLowerCase())) {
    return detail;
  }

  return `${app}: ${detail}`;
};

/**
 * Get default app name for well-known app IDs.
 * For bundle IDs (including browsers), extracts name from the ID.
 */
export const getDefaultAppName = (appId: string): string => {
  switch (appId) {
    case WELL_KNOWN_APP_IDS.TERMINAL:
      return 'Terminal';
    case WELL_KNOWN_APP_IDS.FILE:
      return 'File';
    case WELL_KNOWN_APP_IDS.MUSIC:
      return 'Music';
    case WELL_KNOWN_APP_IDS.DESKTOP:
      return 'Desktop';
    default:
      // For bundle IDs, extract app name from the ID
      // e.g., "com.google.Chrome" -> "Chrome", "com.apple.Safari" -> "Safari"
      const parts = appId.split('.');
      const lastPart = parts[parts.length - 1];
      return lastPart ? lastPart.charAt(0).toUpperCase() + lastPart.slice(1) : 'App';
  }
};

// ============================================================================
// Tool Action Annotation Types
// ============================================================================

/**
 * Click coordinates for rendering click visualization overlay.
 * x/y are screen-relative coordinates, windowCoordinates are window-relative.
 */
export interface StreamAnnotationClick {
  x: number;
  y: number;
  windowCoordinates?: { x: number; y: number };
  windowBounds?: { x: number; y: number; width: number; height: number };
}

/**
 * Corner point for bounding box annotations
 */
export interface BoundingBoxCorner {
  x: number;
  y: number;
}

/**
 * Normalized bounding box with four corners (coordinates 0-1)
 * Used for annotating regions on images/screenshots
 */
export interface StreamAnnotationBoundingBox {
  topLeft: BoundingBoxCorner;
  topRight: BoundingBoxCorner;
  bottomRight: BoundingBoxCorner;
  bottomLeft: BoundingBoxCorner;
}

/**
 * Annotation label metadata for element annotations
 */
export interface StreamAnnotationLabel {
  /** Bounding box in normalized coordinates (0-1) */
  normalizedBoundingBox?: StreamAnnotationBoundingBox;
  /** Bounding box in pixel coordinates */
  boundingBox?: StreamAnnotationBoundingBox;
  /** Label text for the annotation */
  label?: string;
  /** Alternative text content */
  text?: string;
  /** Unique identifier for this annotation */
  annotationId?: string;
}

/**
 * Represents a single tool action for annotation history
 */
export type StreamActionEntry = {
  type: string;
  timestamp: number;
  description?: string;
  /** Human-readable description of the action */
  toolReason?: string;
  coordinates?: StreamAnnotationClick;
  toolId?: string | null;
  executionId?: string | null;
};

/**
 * Base annotation fields shared across all stream types.
 */
export type BaseAnnotationFields = {
  /** Human-readable description of the tool action (e.g., "Open Blender", "Click submit") */
  toolReason: string;
  /** Timestamp (ms since epoch) of the last tool use that annotated this stream */
  lastToolUseTime?: number;
  /** Brief status message describing current action */
  statusMessage?: string;
  /** Most recent action performed */
  lastAction?: StreamActionEntry;
  /** History of recent actions (max 100) */
  actionHistory?: StreamActionEntry[];
  /** Element annotation with bounding box */
  annotation?: StreamAnnotationLabel;
};

/**
 * Browser stream annotation fields
 */
export type BrowserAnnotationFields = BaseAnnotationFields & {
  type: 'browser';
  /** Browser context/profile ID */
  windowId?: string;
  /** Browser tab ID when available */
  tabId?: string;
  /** Browser tab title when available */
  tabName?: string;
  /** Current page URL */
  url?: string;
  /** Page title */
  pageTitle?: string;
};

/**
 * App stream annotation fields
 */
export type AppAnnotationFields = BaseAnnotationFields & {
  type: 'app';
  /** Application identifier (bundle ID for native apps) */
  appId?: string;
  /** Application name */
  appName?: string;
  /** Window identifier */
  windowId?: string;
  /** Window title */
  windowTitle?: string;
  /** @deprecated Use appId instead */
};

/**
 * Desktop stream annotation fields
 */
export type DesktopAnnotationFields = BaseAnnotationFields & {
  type: 'desktop';
  /** Display identifier */
  displayId?: number | string;
};

/**
 * Terminal stream annotation fields
 */
export type TerminalAnnotationFields = BaseAnnotationFields & {
  type: 'terminal';
  /** Terminal session ID */
  terminalSessionId?: string;
};

/**
 * File stream annotation fields
 */
export type FileAnnotationFields = BaseAnnotationFields & {
  type: 'file';
  /** File path */
  filePath?: string;
  /** File name */
  fileName?: string;
};

/**
 * Discriminated union for stream annotation metadata.
 * Use the `type` field to narrow to specific stream types.
 */
export type StreamAnnotationFields =
  | BrowserAnnotationFields
  | AppAnnotationFields
  | DesktopAnnotationFields
  | TerminalAnnotationFields
  | FileAnnotationFields;

// ============================================================================
// Stream-Specific Metadata Types
// ============================================================================

/**
 * Metadata for terminal streams.
 * Label derived as: "Terminal #N" (ordinal by creation time)
 * Terminal session ID for PTY connection is in event.streamId
 */
export interface TerminalStreamMetadata {
  /** Index signature for compatibility with Record<string, unknown> */
  [key: string]: unknown;
  /** Sequence number for ordering chunks */
  terminalSequence?: number;
  /** Path to terminal backlog file */
  terminalBacklogPath?: string;
  /** Terminal snapshot text */
  terminalSnapshot?: string;
  /** Raw frame data (base64 encoded) */
  rawFrame?: string;
  rawFrameEncoding?: 'base64';
}

/**
 * Metadata for browser streams.
 * Label derived as: "Browser #N" (ordinal by creation time)
 */
export interface BrowserStreamMetadata extends Partial<BaseAnnotationFields> {
  /** Index signature for compatibility with Record<string, unknown> */
  [key: string]: unknown;
  /** Current page URL */
  url?: string;
  pageUrl?: string;
  currentUrl?: string;
  /** Page title */
  pageTitle?: string;
  /** Browser context/profile ID */
  contextId?: string;
  /** Page ID within the context */
  pageId?: string;
  /** Whether the page is loading */
  loading?: boolean;
  /** Screenshot/recording paths */
  screenshotPath?: string;
  recordingPath?: string;
  thumbnailPath?: string;
  previewFramePath?: string;
  /** Recording duration */
  recordingDurationMs?: number;
  durationMs?: number;
  /** Page overview data */
  pageOverview?: {
    page?: { url?: string; title?: string };
  };
}

/**
 * Metadata for desktop streams (full screen capture).
 * Label derived as: "Desktop #N" (from displayId or streamId pattern)
 */
export interface DesktopStreamMetadata extends Partial<BaseAnnotationFields> {
  /** Index signature for compatibility with Record<string, unknown> */
  [key: string]: unknown;
  /** Display identifier - used to derive "Desktop #N" label */
  displayId?: number | string;
  display?: number | string;
  screenId?: number | string;
  /** Array of display IDs being captured */
  desktopStreamDisplayIds?: Array<number | string>;
  displayIds?: Array<number | string>;
  /** Screenshot/recording paths */
  screenshotPath?: string;
  recordingPath?: string;
  hostRecordingPath?: string;
  thumbnailPath?: string;
  previewFramePath?: string;
  /** Recording history */
  recordingHistory?: Array<{
    recordingPath?: string;
    thumbnailPath?: string;
    updatedAt?: number;
  }>;
  /** Window bounds */
  windowBounds?: { x: number; y: number; width: number; height: number };
  bounds?: { x: number; y: number; width: number; height: number };
}

/**
 * Metadata for app streams (window-specific capture).
 * Note: Core identity fields (appId, appName, windowId, windowName) are now
 * top-level on the stream event, not in metadata.
 */
export interface AppStreamMetadata extends Partial<BaseAnnotationFields> {
  /** Index signature for compatibility with Record<string, unknown> */
  [key: string]: unknown;
  /** Process ID */
  pid?: number;
  /** Window number/index */
  windowNumber?: number;
  windowIndex?: number;
  /** Screenshot/recording paths */
  screenshotPath?: string;
  recordingPath?: string;
  thumbnailPath?: string;
  previewFramePath?: string;
  /** Window bounds */
  windowBounds?: { x: number; y: number; width: number; height: number };
}

/**
 * Metadata for file streams.
 * Label derived as: filename from filePath
 */
export interface FileStreamMetadata {
  /** Index signature for compatibility with Record<string, unknown> */
  [key: string]: unknown;
  /** File path - used to derive label (shows filename) */
  filePath?: string;
  /** File name */
  fileName?: string;
  /** MIME type */
  mimeType?: string;
  /** File size in bytes */
  fileSize?: number;
  /** Whether to show embedded preview */
  preferPreviewEmbed?: boolean;
  /** Preview URI */
  previewUri?: string;
  /** Session asset URI */
  sessionAssetUri?: string;
  /** Shared path */
  sharedPath?: string;
  /** File history entries */
  fileHistory?: FileStreamHistoryEntry[];
  /** Status message */
  statusMessage?: string;
}

/**
 * Metadata for image streams (screenshots, captured images).
 */
export interface ImageStreamMetadata {
  /** Index signature for compatibility with Record<string, unknown> */
  [key: string]: unknown;
  /** Path to the image file */
  imagePath?: string;
  /** MIME type */
  mimeType?: string;
  /** Image dimensions */
  width?: number;
  height?: number;
  /** Screenshot/capture source */
  source?: 'browser' | 'desktop' | 'app' | 'file';
  /** Session asset URI */
  sessionAssetUri?: string;
}

/**
 * Metadata for video streams (recordings).
 */
export interface VideoStreamMetadata {
  /** Index signature for compatibility with Record<string, unknown> */
  [key: string]: unknown;
  /** Path to the video recording */
  recordingPath?: string;
  /** Path to thumbnail image */
  thumbnailPath?: string;
  /** MIME type */
  mimeType?: string;
  /** Recording duration in milliseconds */
  durationMs?: number;
  /** Video dimensions */
  width?: number;
  height?: number;
  /** Recording source */
  source?: 'browser' | 'desktop' | 'app';
  /** Session asset URI */
  sessionAssetUri?: string;
}

/**
 * Union type for all stream metadata types.
 * The specific type is determined by the stream's type field.
 */
export type StreamMetadata =
  | TerminalStreamMetadata
  | BrowserStreamMetadata
  | DesktopStreamMetadata
  | AppStreamMetadata
  | FileStreamMetadata
  | ImageStreamMetadata
  | VideoStreamMetadata;

// ============================================================================
// Live Stream Frame Types
// ============================================================================

/**
 * Raw frame from CDP screencast or native capture.
 * Used internally for processing before conversion to LiveStreamMedia.
 */
export interface LiveStreamFrame {
  /** Base64-encoded frame data */
  data: string;
  /** Frame format */
  format: 'jpeg' | 'png';
  /** Capture timestamp (milliseconds since epoch) */
  timestamp?: number;
}

/**
 * Visual frame - path to screenshot/video asset for browser/desktop/app streams
 */
export interface VisualFrame {
  type: 'visual';
  /** Path to frame asset (aglit-ai://session/ URI) */
  path: string;
  /** Capture timestamp (ms since epoch) */
  timestamp: number;
  /** Width of the source viewport/capture in CSS pixels */
  viewportWidth?: number;
  /** Height of the source viewport/capture in CSS pixels */
  viewportHeight?: number;
  /** X scroll offset within the page (browser streams) */
  scrollX?: number;
  /** Y scroll offset within the page (browser streams) */
  scrollY?: number;
  /** Device pixel ratio / scale factor used while capturing */
  devicePixelRatio?: number;
  /** Raw width of the captured frame (image pixels) */
  captureWidth?: number;
  /** Raw height of the captured frame (image pixels) */
  captureHeight?: number;
  /** Offset from the top-left corner of the source viewport */
  offsetX?: number;
  /** Offset from the top-left corner of the source viewport */
  offsetY?: number;
  /** Bounds of the originating display/window (desktop/app streams) */
  displayBounds?: { x?: number; y?: number; width: number; height: number };
}

/**
 * Terminal frame - snapshot of full terminal text at a point in time
 * Text content is stored as an asset file and loaded via the path
 */
export interface TerminalFrame {
  type: 'terminal';
  /** Path to terminal text asset (aglit-ai://session/ URI) */
  path: string;
  /** Text format */
  format: 'ansi' | 'plain';
  /** Capture timestamp (ms since epoch) */
  timestamp: number;
}

/**
 * File frame - snapshot of file content after an operation
 */
export interface FileFrame {
  type: 'file';
  /** Operation that produced this snapshot */
  operation: 'create' | 'update' | 'delete' | 'read' | 'replace' | 'insert' | 'append' | 'revert';
  /** Human-readable summary of the change */
  summary: string;
  /** File content before the operation */
  before?: string | null;
  /** File content after the operation */
  after: string;
  /** Diff text showing changes */
  diff?: string | null;
  /** Optional metadata describing the frame (annotations, labels, etc.) */
  metadata?: Record<string, unknown> | null;
  /** Capture timestamp (ms since epoch) */
  timestamp: number;
}

/**
 * Union type for all frame entries in live streams.
 * Use `type` discriminator to narrow to specific frame type.
 */
export type LiveStreamFrameEntry = VisualFrame | TerminalFrame | FileFrame;

/**
 * Subtitle/caption track metadata for video playback in the UI.
 * These are typically session assets (e.g. /session-assets/... or aglit-ai://session/...).
 */
export interface LiveStreamSubtitleTrack {
  /** Path/URL to the subtitle file (prefer WebVTT; SRT is supported via client-side conversion). */
  path: string;
  /** BCP-47 language tag (e.g., "en", "en-US"). */
  language?: string;
  /** User-facing label for the track selector (e.g., "English"). */
  label?: string;
  /** Track kind (defaults to "subtitles"). */
  kind?: 'subtitles' | 'captions';
  /** Whether the track should be enabled by default. */
  default?: boolean;
}

// ============================================================================
// Live Stream Media Types (DEPRECATED - use frames instead)
// ============================================================================

/**
 * @deprecated Use LiveStreamFrameEntry (VisualFrame | TerminalFrame) instead.
 * This type will be removed in a future version.
 */
export type LiveStreamMedia =
  | {
      kind: 'text';
      text?: string | null;
      format?: string; // 'ansi', 'plain', 'markdown', etc.
      metadata?: StreamMetadata | null;
    }
  | {
      kind: 'image' | 'video';
      path?: string | null;
      mimeType?: string | null;
      metadata?: StreamMetadata | null;
    };

/**
 * @deprecated Use LiveStreamFrameEntry instead.
 * Legacy frame entry with just path and timestamp.
 */
export interface LegacyFrameEntry {
  path: string;
  timestamp: number;
}

// ============================================================================
// Tool Annotations
// ============================================================================

/**
 * Base tool annotation - common fields for all tool actions.
 */
export interface BaseToolAnnotation {
  /** Timestamp when the action occurred (ms since epoch) */
  timestamp: number;
  /** Human-readable reason for the action (e.g., "Navigate: https://...", "Click at (100, 200)") */
  toolReason: string;
  /** Action type (e.g., "navigate", "click", "scroll", "type") */
  action: string;
  /** Tool ID that performed the action */
  toolId?: string;
  /** Execution ID for correlation */
  executionId?: string;
}

/**
 * Click annotation - includes click coordinates for overlay rendering.
 */
export interface ClickToolAnnotation extends BaseToolAnnotation {
  action: 'click' | 'double_click' | 'right_click';
  coordinates: { x: number; y: number };
}

export interface AnnotationBoundingBoxCorner {
  x: number;
  y: number;
}

export interface AnnotationBoundingBox {
  topLeft: AnnotationBoundingBoxCorner;
  topRight: AnnotationBoundingBoxCorner;
  bottomRight: AnnotationBoundingBoxCorner;
  bottomLeft: AnnotationBoundingBoxCorner;
}

export interface ImageHighlightingAnnotationRegion {
  id: string;
  label: string;
  color?: string;
  absoluteBoundingBox?: AnnotationBoundingBox;
}

export interface FileSpanTaggingAnnotationSpan {
  id: string;
  label: string;
  color?: string;
  startLine?: number;
  endLine?: number;
  startColumn?: number;
  endColumn?: number;
  snippet?: string;
  displayLines?: string[];
}

export interface ImageHighlightingAnnotation extends BaseToolAnnotation {
  action: 'annotate';
  imageAnnotations?: ImageHighlightingAnnotationRegion[];
}

export interface FileSpanTaggingAnnotation extends BaseToolAnnotation {
  action: 'annotate';
  textSpans?: FileSpanTaggingAnnotationSpan[];
}

// ============================================================================
// Debugger Annotations
// ============================================================================

/**
 * Script info from CDP Debugger.scriptParsed event
 */
export interface DebuggerScriptInfo {
  scriptId: string;
  url: string;
  startLine: number;
  endLine: number;
  hasSourceMap: boolean;
}

/**
 * Breakpoint info for tracking active breakpoints
 */
export interface DebuggerBreakpointInfo {
  breakpointId: string;
  url: string;
  lineNumber: number;
  columnNumber?: number;
  condition?: string;
}

/**
 * Call frame info when paused
 */
export interface DebuggerCallFrame {
  callFrameId: string;
  functionName: string;
  scriptId: string;
  url: string;
  lineNumber: number;
  columnNumber: number;
  scopeChain?: DebuggerScope[];
}

/**
 * Scope info for variable inspection
 */
export interface DebuggerScope {
  type: 'global' | 'local' | 'with' | 'closure' | 'catch' | 'block' | 'script' | 'eval' | 'module';
  name?: string;
  objectId?: string;
}

/**
 * Variable info from scope inspection
 */
export interface DebuggerVariable {
  name: string;
  value: string;
  type: string;
  objectId?: string;
  subproperties?: DebuggerVariable[];
}

/**
 * Current debugger state - attached to stream annotations
 */
export interface DebuggerState {
  /** Whether debugging is enabled for this session */
  debuggingEnabled: boolean;
  /** Whether execution is currently paused */
  isPaused: boolean;
  /** Location where execution is paused */
  pausedAt?: {
    scriptId: string;
    scriptUrl: string;
    lineNumber: number;
    columnNumber: number;
    functionName?: string;
  };
  /** Reason for pause (breakpoint, exception, debugger statement, etc.) */
  pauseReason?: 'breakpoint' | 'exception' | 'debuggerStatement' | 'step' | 'other';
  /** Exception info if paused on exception */
  exception?: {
    text: string;
    objectId?: string;
  };
  /** Active breakpoints */
  breakpoints?: DebuggerBreakpointInfo[];
  /** Call stack when paused */
  callStack?: DebuggerCallFrame[];
  /** Variables in current scope (when paused) */
  scopeVariables?: DebuggerVariable[];
  /** Total number of loaded scripts */
  scriptCount?: number;
}

/**
 * Debugger annotation - for debugger state changes
 */
export interface DebuggerToolAnnotation extends BaseToolAnnotation {
  action:
    | 'debugger_enabled'
    | 'debugger_paused'
    | 'debugger_resumed'
    | 'debugger_breakpoint_set'
    | 'debugger_breakpoint_removed'
    | 'debugger_step'
    | 'debugger_exception';
  /** Current debugger state */
  debugState: DebuggerState;
}

/**
 * Union of all tool annotation types.
 * Use type narrowing on `action` field to access specific properties.
 */
export type ToolAnnotation =
  | ClickToolAnnotation
  | DebuggerToolAnnotation
  | ImageHighlightingAnnotation
  | FileSpanTaggingAnnotation
  | BaseToolAnnotation;

// ============================================================================
// Live Stream Event
// ============================================================================

declare const nativeWindowId: unique symbol;

/** A positive OS window handle, serialized as a canonical decimal string. */
export type NativeWindowId = string & { readonly [nativeWindowId]: true };

export function parseNativeWindowId(value: unknown): NativeWindowId | undefined {
  const id = typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : value;
  if (typeof id !== 'string' || !/^[1-9][0-9]{0,15}$/.test(id) ||
      !Number.isSafeInteger(Number(id))) return undefined;
  return id as NativeWindowId;
}

/** Read older Electron window references at the stream/inventory boundary. */
export function parseNativeWindowReference(value: unknown): NativeWindowId | undefined {
  const legacy = typeof value === 'string' ? /^window[:_]([1-9][0-9]{0,15})(?::0)?$/.exec(value) : null;
  return parseNativeWindowId(legacy?.[1] ?? value);
}

/**
 * Live stream event emitted from backend to frontend.
 *
 * All streams use a unified app/window identity model:
 * - appId + appName identify the application
 * - windowId + windowName identify the specific window
 *
 * Display title is derived as: "AppName: WindowName" (or just AppName if same)
 */
export interface LiveStream {
  /** Last verified target presence; capture completion alone does not close a target. */
  targetAvailability?: 'available' | 'unavailable';
  /** Native image frames use the frame viewer, without legacy video/input routing. */
  captureTransport?: 'native-screenshot-frames';
  /** Unique stream identifier */
  streamId: string;

  /** Backend-resolved assigned screen target; never grants viewer or input access. */
  registeredDeviceId?: string;

  /** Backend-provided human display name. UI should prefer this over derived titles. */
  displayName?: string;

  /** Stable backend-provided stream alias for tracking/reuse. */
  alias?: string;

  // ---- Unified App/Window Identity ----

  /**
   * Unique app identifier.
   * - For native macOS apps: bundle ID (e.g., "com.apple.finder")
   * - Well-known IDs: "terminal", "file", "desktop"
   */
  appId: string;

  /**
   * Human-readable app name (e.g., "Browser", "Terminal", "Finder", "Blender")
   */
  appName: string;

  /**
   * App icon as a base64 data URL (e.g., "data:image/png;base64,...")
   * Used for native macOS apps to display their icon in the stream header.
   */
  appIcon?: string | null;

  /**
   * Optional host OS platform for full desktop streams.
   * Examples: "darwin", "win32", "linux"
   */
  desktopPlatform?: string | null;

  /**
   * Unique window identifier within the app.
   * - For native apps: window ID (number as string)
   * - For browser: windowId
   * - For terminal: terminalSessionId
   * - For file: filePath
   * - For desktop: displayId (as string)
   */
  windowId: string;

  /**
   * Numeric display identifier for full desktop streams.
   * Used by WebRTC input routing to send display-scoped pointer coordinates.
   */
  displayId?: number;

  /**
   * Display bounds for full desktop streams.
   * Used by live WebRTC input routing when no frame-backed metadata is available.
   */
  displayBounds?: { x?: number; y?: number; width: number; height: number };

  /**
   * Optional browser tab identifier when available.
   * For extension-backed browser automation this is the canonical tab identity.
   */
  tabId?: string;

  /**
   * Optional browser tab title/name when available.
   * Kept distinct from windowName so tab identity and native window identity can both be preserved.
   */
  tabName?: string;

  /**
   * Current page URL for browser-backed streams.
   * Used to match configured website streams to hydrated stream records.
   */
  url?: string;

  /**
   * Current tab URL for browser-backed streams.
   * Kept separate from `url` for callers that distinguish page and tab identity.
   */
  tabUrl?: string;

  /**
   * Human-readable window name/title.
   * - For native apps: window title
   * - For browser: page title or URL
   * - For terminal: shell name or current directory
   * - For file: filename
   * - For desktop: "Display #N"
   */
  windowName: string;

  // ---- Timestamps ----

  /** Event timestamp (ms since epoch) */
  timestamp: number;
  /** Stream creation timestamp (ms since epoch) */
  createdAt?: number;
  /** Stream update timestamp (ms since epoch) */
  updatedAt?: number;

  // ---- Content ----

  /**
   * @deprecated Use `frames` array instead.
   * Raw frame data (for terminal: text chunk, for visual: base64 image)
   */
  frame?: string;
  /**
   * @deprecated Use `frames` array instead.
   * Structured media content
   */
  media?: LiveStreamMedia | null;
  /** Sequence of frame entries for playback (VisualFrame | TerminalFrame | FileFrame) */
  frames?: LiveStreamFrameEntry[];
  /**
   * Optional subtitle tracks for video playback.
   * Used by FileLiveStreamWindow / in-app video player to attach <track> elements.
   */
  subtitleTracks?: LiveStreamSubtitleTrack[] | null;

  // ---- Status ----

  /** Stream status */
  status?: 'running' | 'ended' | 'error';

  // ---- Tool Annotations ----

  /**
   * List of tool annotations for this stream.
   * Each annotation represents a tool action (click, navigate, type, etc.)
   * with timestamp for correlation with frames.
   */
  annotations?: ToolAnnotation[];
  /** Timestamp (ms since epoch) of the latest annotation, cached for fast sorting */
  latestAnnotationTimestamp?: number | null;

  // ---- Context (from envelope) ----

  /** Session ID (populated from envelope context) */
  sessionId: string;
  /** Agent ID (populated from envelope context) */
  employeeId: string;

  // ---- Deprecated (for backwards compatibility) ----

  /** @deprecated Use appId instead. Will be removed in future version. */
  type?: LiveStreamType | string;
}

/**
 * Payload accepted when publishing a live stream event.
 * Only streamId is required; all other fields are hydrated by the controller.
 */
export type LiveStreamPublishPayload = Partial<Omit<LiveStream, 'sessionId' | 'employeeId'>> & {
  streamId: string;
  sessionId: string;
  employeeId: string;
};

/**
 * Payload accepted when persisting live stream snapshots.
 * Controller fills missing metadata (app/window identity, timestamps) before storage.
 */
export type LiveStreamSnapshotPayload = Partial<Omit<LiveStream, 'sessionId' | 'employeeId'>> & {
  streamId: string;
  sessionId: string;
  employeeId: string;
};

export interface LiveStreamEventEnvelope {
  sessionId: string;
  employeeId: string;
  event: LiveStream;
}

// ============================================================================
// Live Stream Controller Contracts
// ============================================================================

/**
 * Request payload for annotating a stream with tool metadata.
 */
export interface LiveStreamAnnotationRequest {
  employeeId?: string | null;
  sessionId?: string | null;
  streamId?: string | null;
  streamType: ManagedStreamType;
  toolResult: CallToolResult;
}

/**
 * Request payload for persisting a snapshot of a stream.
 */
export interface LiveStreamSnapshotPersistRequest {
  employeeId?: string | null;
  sessionId?: string | null;
  streamId?: string | null;
  streamType: ManagedStreamType;
  snapshot: LiveStreamSnapshotPayload;
}

/**
 * Interface implemented by services that manage live stream state/broadcasting.
 */
export interface LiveStreamController {
  publishEvent(
    employeeId?: string | null,
    sessionId?: string | null,
    event?: LiveStreamPublishPayload,
    options?: {
      forceFrameBroadcast?: boolean;
    }
  ): Promise<void>;
  persistStreamSnapshot(params: LiveStreamSnapshotPersistRequest): Promise<void>;
  annotateStreamAction(params: LiveStreamAnnotationRequest): Promise<void>;
  getStreamState(employeeId: string, sessionId: string): Record<string, any>;
  setInteractiveMode(employeeId: string, sessionId: string, streamId: string, enabled: boolean): void;
}

// ============================================================================
// File Stream History
// ============================================================================

/**
 * File operation types for file stream history
 */
export type FileStreamOperation =
  | 'create'
  | 'update'
  | 'delete'
  | 'read'
  | 'replace'
  | 'insert'
  | 'append'
  | 'revert';

export interface FileStreamHistoryEntry {
  id: string;
  summary: string;
  operation?: FileStreamOperation | string | null;
  updatedAt: number;
  snapshotText: string;
  snapshotFormat?: string | null;
  beforeSnapshot?: string | null;
  diffText?: string | null;
  diffFormat?: string | null;
  metadata?: Record<string, unknown> | null;
}

// ============================================================================
// Label Derivation
// ============================================================================

/**
 * Stream titles are now derived from top-level appName and windowName fields
 * using the deriveStreamTitle() function exported above.
 *
 * Example titles:
 * - Browser: "Browser: Google Search" or just "Browser"
 * - Terminal: "Terminal: ~/projects" or just "Terminal"
 * - Desktop: "Desktop: Display #1" or just "Desktop"
 * - App: "Finder: Documents" or "Blender: untitled.blend"
 * - File: "File: config.json"
 */
