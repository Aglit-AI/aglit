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
export { DesktopCapturerService } from './desktop-capturer-service';
export { WindowSelectionService } from './window-selection-service';
