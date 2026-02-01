/**
 * Window Management Module
 *
 * Platform-agnostic window enumeration, identity, and capture services.
 * Uses platform-specific implementations on macOS, Windows, and Linux.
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
  preloadWindowEnumeration,
} from './window-management-service';

export { JxaWindowManagementService } from './jxa-window-management-service';
export { MacWindowManagementService } from './mac-window-management-service';
export { Win32WindowManagementService } from './win32-window-management-service';
export { LinuxWindowManagementService } from './linux-window-management-service';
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
} from './mac-window-management-service';
