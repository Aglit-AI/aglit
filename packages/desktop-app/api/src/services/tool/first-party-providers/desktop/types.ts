import type { ChildProcess } from 'child_process';
import { CallToolResult, ExtendedJSONSchema } from '@aglit-ai/types';
import { ToolExecutionContext } from '../../tool-provider-types';

/**
 * Desktop tool interface - extends base tool with desktop-specific properties
 */
export interface DesktopTool {
  id: string;
  name: string;
  displayName?: string;
  description: string;
  shortDescription?: string;
  categories: string[];
  providerId: string;
  requiredApp?: string;
  desktopAppleBundleId?: string;
  isReadOnly: boolean | string[];
  aliases?: string[];
  inputSchema: ExtendedJSONSchema;
  outputSchema?: ExtendedJSONSchema;
  validateArgs?: (args: any) => void;
  execute(args: any, context?: ToolExecutionContext): Promise<CallToolResult>;
}

/**
 * Recording state for active screen recordings
 */
export interface RecordingState {
  sessionId: string;
  employeeId?: string;
  pid: number;
  startTime: number;
  outputPath: string;
  display?: number;
  audio?: {
    captureMicrophoneAudio: boolean;
    captureSpeakerAudio: boolean;
    audioDeviceId?: number;
    audioEnabled: boolean;
    audioFallbackReason?: string;
  };
  process?: ChildProcess;
}

/**
 * Desktop session record for persistent history tracking
 */
export interface DesktopSessionRecord {
  sessionId: string;
  employeeId: string;
  startTime: string;
  endTime?: string;
  duration?: number;
  appName?: string;
  appId?: string;
  recordingPath?: string; // Session asset URI
  thumbnailPath?: string; // Session asset URI
  status: 'active' | 'ended' | 'failed';
  display?: number;
}

/**
 * Display information
 */
export interface DisplayInfo {
  id: string;
  resolution: string;
  primary: boolean;
  bounds: {
    x: number;
    y: number;
    width: number;
    height: number;
  };
}

/**
 * Mouse click types supported by all platforms
 */
export type ClickType = 'left' | 'right' | 'double';

/**
 * Extended click actions available to tools (includes gesture support)
 */
export type ClickActionType = ClickType | 'touchpad_expand';

export type MenuBarTarget = 'app' | 'system' | 'help' | 'apple' | 'services' | 'window' | number;

export interface MenuSelectionRequest {
  appId?: string;
  processName?: string;
  menuPath: string[];
  menuBar?: MenuBarTarget;
  focusWindowId?: number;
  exactMatch?: boolean;
  includeHidden?: boolean;
  timeoutMs?: number;
}

export interface MenuStructureRequest {
  appId?: string;
  processName?: string;
  menuBar?: MenuBarTarget;
  maxDepth?: number;
  includeDisabled?: boolean;
  includeHidden?: boolean;
  timeoutMs?: number;
}

export interface MenuItemNode {
  title: string;
  enabled?: boolean;
  visible?: boolean;
  shortcut?: string;
  path: string[];
  metadata?: Record<string, unknown>;
  children?: MenuItemNode[];
}

/**
 * Screenshot format options
 */
export type ScreenshotFormat = 'png' | 'jpg' | 'pdf';

/**
 * Region for partial screenshot
 */
export interface ScreenshotRegion {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Desktop window metadata derived from OS-specific enumeration helpers
 */
export interface DesktopWindow {
  id: number;
  numericId?: number;
  title: string;
  appId: string;
  ownerName: string;
  ownerPath?: string;
  ownerProcessId?: number;
  bounds: {
    x: number;
    y: number;
    width: number;
    height: number;
  };
  isFrontmost: boolean;
  memoryUsage?: number;
  platform?: string;
  /** Z-order index from CGWindowListCopyWindowInfo (0 = frontmost, higher = further back) */
  zOrderIndex?: number;
}

/**
 * Coordinate validation result
 */
export interface CoordinateValidation {
  valid: boolean;
  reason?: string;
  suggestedBounds?: {
    minX: number;
    minY: number;
    maxX: number;
    maxY: number;
  };
}

export interface RunningApplicationInfo {
  name: string;
  appId?: string;
  frontmost: boolean;
  hidden?: boolean;
}

export interface DesktopApplicationLaunchOptions {
  appId?: string | null;
  appName?: string | null;
  waitForLaunch?: boolean;
  activate?: boolean;
  timeoutMs?: number;
}

export interface DesktopApplicationLaunchResult {
  success: boolean;
  message?: string;
  appId?: string;
  appName?: string;
  alreadyRunning?: boolean;
  launchConfirmed?: boolean;
  frontmost?: boolean | null;
  timedOut?: boolean;
  error?: string;
}

export interface AccessibilityTreeRequest {
  /** Internal system-prompt inspection: verify the Apple process and exact CG window, without foreground fallback. */
  systemPrompt?: boolean;
  exactWindow?: boolean;
  processId?: number;
  windowBounds?: { x: number; y: number; width: number; height: number };
  appId: string;
  processName?: string;
  windowId?: number;
  maxDepth?: number;
  includeAttributes?: boolean;
}

export interface AccessibilityTreeNode {
  role?: string | null;
  subrole?: string | null;
  title?: string | null;
  description?: string | null;
  help?: string | null;
  identifier?: string | null;
  value?: string | null;
  enabled?: boolean | null;
  frame?: {
    x: number;
    y: number;
    width: number;
    height: number;
  } | null;
  children?: AccessibilityTreeNode[];
}

export interface SemanticDesktopTarget {
  role: string;
  label: string;
  action: 'click' | 'type' | 'toggle' | 'select' | 'adjust';
  enabled: boolean;
  bounds: { x: number; y: number; width: number; height: number };
  center: { x: number; y: number };
  identifier?: string;
  value?: string;
}

export interface SystemPromptReadiness {
  frontmostProcessMatches: boolean;
  focusedWindowMatches: boolean | null;
  secureFieldSystemFocused: boolean | null;
  secureFieldWindowMatches: boolean | null;
  secureFieldHasValue: boolean | null;
}

export interface AccessibilityTreeResponse {
  systemPromptReadiness?: SystemPromptReadiness;
  systemPromptWindowState?: 'locked' | 'unlocked';
  systemPromptReadinessDiagnostic?: 'native-focus-binding' | 'native-focus-unavailable';
  systemPromptObservationDiagnostic?: 'permission'|'script-syntax'|'bridge-type'|'native-binding'|'timeout'|'native-target-unavailable'|'native-observation-unavailable';
  localAccount?: { username: string; fullName: string };
  success: boolean;
  appId?: string;
  windowId?: number;
  tree?: AccessibilityTreeNode | null;
  message?: string;
  error?: string;
}

/**
 * Desktop execution context
 */
export interface DesktopExecutionContext {
  sessionId?: string;
  employeeId?: string;
  workingDirectory?: string;
}
