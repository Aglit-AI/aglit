import type { LiveStream } from '@aglit-ai/types';
import type { ReactNode } from 'react';

// ============================================================================
// Display Variants
// ============================================================================

/** Display variant for the stream window */
export type LiveStreamWindowVariant = 'preview' | 'full';

// ============================================================================
// Interaction Mode
// ============================================================================

/**
 * Interaction mode for live stream windows (internal state).
 * - 'replay': View-only mode showing frame history (default)
 * - 'interact': Interactive mode allowing user input/control
 */
export type LiveStreamInteractionMode = 'replay' | 'interact';

// ============================================================================
// Mode Support by Stream Type
// ============================================================================

/**
 * Mode capabilities by stream type (appId).
 * - terminal: Both replay (view history) and interact (type commands)
 * - browser: Both replay (view history) and interact (scroll, click, type)
 * - desktop: Both replay (view history) and interact (scroll, click, type)
 * - app: Both replay (view history) and interact (scroll, click, type)
 * - file: Replay only (view changes), no interaction
 */
export const STREAM_MODE_CAPABILITIES: Record<string, boolean> = {
  terminal: true,
  chat: false,
  browser: true,
  desktop: true,
  file: false, // File streams don't support interaction
};

/**
 * Check if a stream type supports interact mode.
 * Native apps (bundle IDs) default to supporting interaction.
 */
export function supportsInteractMode(appId: string): boolean {
  if (appId in STREAM_MODE_CAPABILITIES) {
    return STREAM_MODE_CAPABILITIES[appId];
  }
  // Native apps (bundle IDs) support interaction by default
  return true;
}

// ============================================================================
// Base Props (shared across all stream window types)
// ============================================================================

/**
 * Start frame specification for jumping to a specific frame in the timeline.
 * A timestamp (number, ms since epoch) to find the closest frame.
 */
export type StartFrameSpec = number;

/**
 * Base props shared by all LiveStreamWindow components.
 * Individual window components extend this with stream-type-specific props.
 *
 * Note: Interaction mode is managed internally by each window component,
 * not passed as a prop. The mode toggle in the header controls internal state.
 */
export interface LiveStreamWindowBaseProps {
  /** The live stream event containing frames, annotations, and metadata */
  event: LiveStream;
  /** Explicit device scope for remote runtime requests */
  deviceId?: string | null;
  /** Human-readable employee/agent selected for this remote stream */
  employeeName?: string | null;
  /** Disable direct interaction while another modal owns input focus */
  interactionBlocked?: boolean;
  /** Hide the interaction-blocked overlay while still disabling direct input */
  suppressInteractionBlockedNotice?: boolean;
  /** Session ID key to use for pending attachments in chat input */
  attachmentSessionId?: string;
  attachmentStorageKey?: string;
  /** Chat/session ID to use for WebRTC signaling when the stream belongs to a synthetic session */
  signalingSessionId?: string;
  /** Keep frame proof visible without starting WebRTC until a durable signaling session exists */
  deferWebRtc?: boolean;
  /** Shrink preview width to match the rendered content when true */
  fitPreviewToContent?: boolean;
  /** Browser profile ID associated with this stream (if available) */
  browserProfileId?: string;
  /** Whether manual interactions should be hidden from the agent conversation */
  hideUserActionsFromAgent?: boolean;
  /** Display variant - 'preview' for dock/compact view, 'full' for expanded window */
  variant?: LiveStreamWindowVariant;
  /** Allow an explicitly selected compact preview to own the single dedicated WebRTC viewer. */
  allowPreviewWebRtc?: boolean;
  /** Callback when window is closed */
  onClose?: () => void;
  /** Dismiss audit layers after opening the owning device's live stage. */
  onLiveOpened?: () => void;
  /** Whether to show window control buttons */
  showControls?: boolean;
  /** Show the captured action-frame timeline when a replay surface first opens. */
  showAuditFramesByDefault?: boolean;
  /** Tool-scoped saved evidence label and marker; never starts a capture. */
  auditAnnotation?: { timestamp: number; reason?: string; marker: ReactNode };
  /** Hide the nested stream window header when an outer Dialog already owns chrome. */
  hideWindowHeader?: boolean;
  /** Hide device chrome in a room monitor; expanded controls retain their selector. */
  showDeviceSelector?: boolean;
  /** Fixed read-only embeds follow their explicit event, not a remembered peripheral. */
  lockStreamTarget?: boolean;
  /** Additional CSS classes */
  className?: string;
  /**
   * Start frame to display on mount (timestamp in ms since epoch).
   * When provided, finds the closest frame to this timestamp instead of showing latest.
   */
  startFrame?: StartFrameSpec;
  /** Optional callback when the selected replay/live frame changes */
  onChangeStartFrame?: (startFrame: StartFrameSpec | null) => void;
  /** Optional z-index for the container (useful when rendered inside dialogs) */
  zIndex?: number;
  /** Use smaller preview height for mobile/compact layouts */
  compact?: boolean;
  /** Borderless mode - no header/footer, just the content (saves vertical space) */
  borderless?: boolean;
  /** Optional back action for mobile/public remote surfaces */
  onBack?: () => void;
  /** Force the shared stream header to render even for desktop full-screen streams */
  forceWindowChrome?: boolean;
  /** Use a transparent/glass header treatment */
  transparentHeader?: boolean;
  /** Whether to render the standard stream footer */
  showFooter?: boolean;
  /** Disable the player's own tiny-screen rotation when an outer surface frame owns rotation */
  suppressInternalLandscapeRotation?: boolean;
  /** Hide the player's connection-status overlay when the parent page owns loading UI */
  suppressStatusOverlay?: boolean;
  /** Retry the exact selected stream after repairing scoped auth when possible */
  onRetryConnection?: () => void | Promise<void>;
  /** Optional stream switch callback for header controls */
  onOpenStream?: (sessionId: string, streamId: string, source: string) => void;
  /** Optional list of available visual streams for stream switch controls */
  availableVisualStreams?: LiveStream[];
  /** Show the remote surface Chat button; only desktop/terminal surface pages should enable this */
  allowOpenChatButton?: boolean;
  /** Optional chat action callback for remote surface pages */
  onOpenChat?: () => void;
  /** Optional action to focus/start the desktop stream from the stream action rail */
  onOpenComputer?: () => void;
  /** Optional action to focus/start the terminal stream from the stream action rail */
  onOpenTerminal?: () => void;
  /** Optional custom fullscreen toggle for embedded surfaces that cannot use native browser fullscreen */
  onToggleFullscreen?: () => void;
  /** Whether the parent surface currently presents this stream fullscreen */
  isFullscreenOverride?: boolean;
  /** Whether an embedded parent surface wants the stream media to fill its frame */
  fullBleed?: boolean;
  /** Whether to show desktop interaction controls beyond fullscreen/expand */
  showDesktopActionControls?: boolean;
  /** Whether to show the app picker button in desktop interaction controls */
  showAppPickerControl?: boolean;
  /** Device isDemoComputer flag; primary desktop stream shows a prioritized demo warning */
  isDemoComputer?: boolean;
  /** CTA from the demo-device warning banner */
  onAskMillyAboutHiring?: () => void;
}

// ============================================================================
// Terminal-Specific Props
// ============================================================================

/**
 * Props for terminal streams, extending base props with terminal-specific options.
 */
export interface TerminalStreamWindowProps extends LiveStreamWindowBaseProps {
  /** Callback for terminal input (when in interact mode) */
  onInput?: (data: string) => void;
}

// ============================================================================
// Visual Stream Props (Browser, Desktop, App)
// ============================================================================

/**
 * Mouse event data for visual stream interaction.
 */
export interface VisualStreamMouseEvent {
  /** X coordinate relative to the stream viewport */
  x: number;
  /** Y coordinate relative to the stream viewport */
  y: number;
  /** Button pressed (0=left, 1=middle, 2=right) */
  button?: number;
  /** Click type */
  type: 'click' | 'double_click' | 'right_click' | 'mouse_down' | 'mouse_up' | 'mouse_move';
}

/**
 * Scroll event data for visual stream interaction.
 */
export interface VisualStreamScrollEvent {
  /** Horizontal scroll delta */
  deltaX: number;
  /** Vertical scroll delta */
  deltaY: number;
  /** X coordinate of scroll position */
  x: number;
  /** Y coordinate of scroll position */
  y: number;
}

/**
 * Keyboard event data for visual stream interaction.
 */
export interface VisualStreamKeyEvent {
  /** Key pressed */
  key: string;
  /** Key code */
  code?: string;
  /** Modifier keys */
  modifiers?: {
    ctrl?: boolean;
    alt?: boolean;
    shift?: boolean;
    meta?: boolean;
  };
  /** Event type */
  type: 'key_down' | 'key_up' | 'key_press';
}

/**
 * Props for visual streams (browser, desktop, app), extending base props.
 */
export interface VisualStreamWindowProps extends LiveStreamWindowBaseProps {
  /** A video frame decoded for this mounted stream scope. */
  onPreviewFrameReady?: () => void;
  /** Callback for mouse events (when in interact mode) */
  onMouseEvent?: (event: VisualStreamMouseEvent) => void;
  /** Callback for scroll events (when in interact mode) */
  onScrollEvent?: (event: VisualStreamScrollEvent) => void;
  /** Callback for keyboard events (when in interact mode) */
  onKeyEvent?: (event: VisualStreamKeyEvent) => void;
}

// ============================================================================
// File Stream Props
// ============================================================================

/**
 * Props for file streams, extending base props.
 * File streams are replay-only and don't support interaction.
 */
export type FileStreamWindowProps = LiveStreamWindowBaseProps;

// ============================================================================
// Style Constants
// ============================================================================

/** Height of the preview variant container when docked at top (compact) */
export const PREVIEW_HEIGHT = 180;

/** Height of the preview variant container when docked at side (taller) - desktop */
export const PREVIEW_HEIGHT_SIDE = 260;

/** Height of the preview variant container when docked at side (compact mode for mobile) */
export const PREVIEW_HEIGHT_SIDE_COMPACT = 170;

/** Height of the borderless preview (no header/footer, just content) */
export const PREVIEW_HEIGHT_BORDERLESS = 160;

/** Height of the preview header (py-1.5 = 6px * 2 + content) */
export const PREVIEW_HEADER_HEIGHT = 36;

/** Max width for compact, fit-to-content previews (terminal/file) */
export const PREVIEW_MAX_WIDTH_COMPACT = 200;
/** Height for compact, borderless previews (terminal/file) */
export const PREVIEW_COMPACT_HEIGHT = 110;
