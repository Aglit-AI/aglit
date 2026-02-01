/**
 * JXA Window Management Service (legacy alias)
 *
 * Keeps the legacy JXA name for compatibility while delegating to the macOS
 * implementation. Windows and Linux use platform-specific modules.
 */

export type {
  ApplicationWindowInfo,
  EnumeratedWindow,
  RunningApplicationInfo,
  WindowFilter,
  WindowIdentity,
} from './window-management-interface';

export {
  MacWindowManagementService as JxaWindowManagementService,
  enumerateWindows,
  getWindowById,
  getWindowIdentity,
  listRunningApplications,
  preloadWindowEnumeration,
  getAppIconBase64,
  preloadAppIcons,
  getCachedAppIcon,
  clearAppIconCache,
  deriveToolIcon,
  resolveToolIcon,
  TOOL_CATEGORY_ICONS,
  TOOL_ICON_APP,
  TOOL_ICON_ASSET,
  TOOL_ICON_BROWSER,
  TOOL_ICON_CODE_DEBUGGER,
  TOOL_ICON_DEBUGGER,
  TOOL_ICON_DESKTOP,
  TOOL_ICON_FILE,
  TOOL_ICON_IMAGE,
  TOOL_ICON_SYSTEM,
  TOOL_ICON_TERMINAL,
} from './mac-window-management-service';
