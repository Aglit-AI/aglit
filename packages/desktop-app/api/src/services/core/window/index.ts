/**
 * Window Management Module
 *
 * Platform-agnostic window enumeration, identity, and capture services.
 * Uses JXA (JavaScript for Automation) on macOS.
 */

// Interface and shared types
export * from './window-management-interface';

// Services
export {
  WindowManagementService,
  enumerateWindows,
  getWindowById,
  getWindowIdentity,
  listRunningApplications,
  getAppIconBase64,
  preloadAppIcons,
  getCachedAppIcon,
  clearAppIconCache,
} from './window-management-service';

export { JxaWindowManagementService } from './jxa-window-management-service';
export { WindowRecordingService } from './window-recording-service';
export { WindowSelectionService } from './window-selection-service';

// Tool category icons (re-exported from @aglit-ai/types for centralized icon management)
export {
  TOOL_ICON_BROWSER,
  TOOL_ICON_TERMINAL,
  TOOL_ICON_DESKTOP,
  TOOL_ICON_FILE,
  TOOL_ICON_APP,
  TOOL_ICON_SYSTEM,
  TOOL_ICON_IMAGE,
  TOOL_ICON_DEBUGGER,
  TOOL_ICON_ASSET,
  TOOL_ICON_CODE_DEBUGGER,
  TOOL_CATEGORY_ICONS,
  deriveToolIcon,
  resolveToolIcon,
} from './jxa-window-management-service';
