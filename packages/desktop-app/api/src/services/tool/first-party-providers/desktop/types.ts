import { CallToolResult } from '@aglit-ai/types';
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
  autoExecute: boolean;
  inputSchema: {
    type: 'object';
    properties: Record<string, any>;
    required?: string[];
  };
  validateArgs?: (args: any) => void;
  execute(args: any, context?: ToolExecutionContext): Promise<CallToolResult>;
}

/**
 * Recording state for active screen recordings
 */
export interface RecordingState {
  sessionId: string;
  pid: number;
  startTime: number;
  outputPath: string;
  display?: number;
}

/**
 * Display information
 */
export interface DisplayInfo {
  id: number;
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
 * Click types supported
 */
export type ClickType = 'left' | 'right' | 'double';

export type MenuBarTarget = 'app' | 'system' | number;

export interface MenuSelectionRequest {
  bundleId?: string;
  processName?: string;
  menuPath: string[];
  menuBar?: MenuBarTarget;
  focusWindowId?: number;
  exactMatch?: boolean;
  includeHidden?: boolean;
  timeoutMs?: number;
}

export interface MenuStructureRequest {
  bundleId?: string;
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
 * Desktop window metadata derived from active-win
 */
export interface DesktopWindow {
  id: number;
  title: string;
  bundleId: string;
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

/**
 * Desktop execution context
 */
export interface DesktopExecutionContext {
  sessionId?: string;
  agentId?: string;
  workingDirectory?: string;
}
