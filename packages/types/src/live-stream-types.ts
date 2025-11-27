/**
 * Live Stream Types
 *
 * Stream metadata types are discriminated by stream type.
 * Titles/labels are derived dynamically based on stream type:
 * - terminal: "Terminal #N" (ordinal by creation time)
 * - browser: "Browser #N" (ordinal by creation time)
 * - desktop: "Desktop #N" (from displayId in metadata or streamId)
 * - app: "AppName: WindowTitle" (from appName + windowTitle in metadata)
 * - file: filename from filePath in metadata
 */

// ============================================================================
// Stream Types
// ============================================================================

export type LiveStreamType =
  | 'terminal'
  | 'browser'
  | 'desktop'
  | 'app'
  | 'file'
  | 'image'
  | 'video';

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
export interface StreamActionEntry {
  type: string;
  timestamp: number;
  description?: string;
  reason?: string;
  coordinates?: StreamAnnotationClick;
  toolId?: string | null;
  executionId?: string | null;
}

/**
 * Common annotation fields shared across visual stream types (browser, desktop, app)
 */
export interface StreamAnnotationFields {
  /** Brief status message describing current action */
  statusMessage?: string;
  /** Most recent action performed */
  lastAction?: StreamActionEntry;
  /** History of recent actions (max 100) */
  actionHistory?: StreamActionEntry[];
  /** Tool reason from x_aglit_ai_tool_reason param */
  toolReason?: string;
  /** Element annotation with bounding box */
  annotation?: StreamAnnotationLabel;
}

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
export interface BrowserStreamMetadata extends StreamAnnotationFields {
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
export interface DesktopStreamMetadata extends StreamAnnotationFields {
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
 * Label derived as: "AppName: WindowTitle" or just "AppName" if same
 */
export interface AppStreamMetadata extends StreamAnnotationFields {
  /** Index signature for compatibility with Record<string, unknown> */
  [key: string]: unknown;
  /** Application name - used to derive label */
  appName?: string;
  /** Window title - combined with appName for label */
  windowTitle?: string;
  /** Bundle identifier */
  bundleId?: string;
  appBundleId?: string;
  /** Process ID */
  pid?: number;
  /** Window number/index */
  windowNumber?: number;
  windowIndex?: number;
  /** Stream mode indicator */
  streamMode?: 'app';
  streamKind?: 'app';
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

// ============================================================================
// Live Stream Media Types
// ============================================================================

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

// ============================================================================
// Live Stream Event
// ============================================================================

/**
 * Live stream event emitted from backend to frontend.
 *
 * Note: streamName, title, and label fields have been removed.
 * The frontend derives display labels from:
 * - streamType + metadata for type-specific labels
 * - streamId for fallback/ordinal-based labels
 */
export interface LiveStreamEvent {
  /** Stream type (terminal, browser, desktop, app, file, image, video) */
  type: LiveStreamType | string;
  /** Unique stream identifier */
  streamId: string;
  /** Raw frame data (for terminal: text chunk, for visual: base64 image) */
  frame?: string;
  /** Structured media content */
  media?: LiveStreamMedia | null;
  /** Stream status */
  status?: 'running' | 'ended' | 'error';
  /** Event timestamp */
  timestamp: number;
  /** Stream-specific metadata (type depends on stream type) */
  metadata?: StreamMetadata | null;
  /** Optional stream creation timestamp (ms since epoch) */
  createdAt?: number;
  /** Optional stream update timestamp (ms since epoch) */
  updatedAt?: number;
}

export interface LiveStreamEventEnvelope {
  sessionId: string;
  agentId: string;
  event: LiveStreamEvent;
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
  | 'append';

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
// Label Derivation Utilities (for reference - implemented in consumers)
// ============================================================================

/**
 * How labels are derived by stream type:
 *
 * Terminal:
 *   - "Terminal #N" where N is ordinal based on creation time
 *
 * Browser:
 *   - "Browser #N" where N is ordinal based on creation time
 *
 * Desktop:
 *   - metadata.desktopStreamLabel if set
 *   - "Desktop #N" from metadata.displayId/display/screenId
 *   - "Desktop #N" from streamId pattern (e.g., "desktop-1")
 *   - "Desktop" as fallback
 *
 * App:
 *   - "AppName: WindowTitle" if both exist and differ
 *   - "AppName" or "WindowTitle" if only one exists
 *   - metadata.bundleId as fallback
 *   - "App" as final fallback
 *
 * File:
 *   - Filename extracted from metadata.filePath
 *   - "File" as fallback
 */
