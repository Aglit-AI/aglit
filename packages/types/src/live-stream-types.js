'use strict';
Object.defineProperty(exports, '__esModule', { value: true });
exports.getDefaultAppName =
  exports.deriveStreamTitle =
  exports.getStreamTypeFromAppId =
  exports.isNativeAppId =
  exports.isWellKnownAppId =
  exports.WELL_KNOWN_APP_IDS =
    void 0;
/**
 * Live Stream Types
 *
 * All streams use a unified app/window model:
 * - appId: unique app identifier (appId for native apps, or well-known IDs)
 * - appName: human-readable app name
 * - windowId: unique window identifier within the app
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
exports.WELL_KNOWN_APP_IDS = {
  TERMINAL: 'terminal',
  CHAT: 'chat',
  FILE: 'file',
  DESKTOP: 'desktop',
};
const WELL_KNOWN_APP_ID_SET = new Set(Object.values(exports.WELL_KNOWN_APP_IDS));
/** Check if appId is a well-known system type */
const isWellKnownAppId = appId => WELL_KNOWN_APP_ID_SET.has(appId);
exports.isWellKnownAppId = isWellKnownAppId;
/** Check if appId is a native app (bundle ID, not a well-known type) */
const isNativeAppId = appId => !WELL_KNOWN_APP_ID_SET.has(appId);
exports.isNativeAppId = isNativeAppId;
/**
 * Derive legacy stream type from appId for backwards compatibility.
 * Note: Browsers are apps - they use bundle IDs and return 'app' type.
 */
const getStreamTypeFromAppId = appId => {
  switch (appId) {
    case exports.WELL_KNOWN_APP_IDS.TERMINAL:
    case exports.WELL_KNOWN_APP_IDS.CHAT:
      return 'terminal';
    case exports.WELL_KNOWN_APP_IDS.FILE:
      return 'file';
    case exports.WELL_KNOWN_APP_IDS.DESKTOP:
      return 'desktop';
    default:
      return 'app'; // Any bundle ID (including browsers) is an app
  }
};
exports.getStreamTypeFromAppId = getStreamTypeFromAppId;
/**
 * Derive display title from appName and windowName.
 * Returns "AppName: WindowName" or just one if they're the same or one is missing.
 */
const deriveStreamTitle = (appName, windowName) => {
  const app = appName?.trim() || null;
  const window = windowName?.trim() || null;
  if (!app && !window) {
    return 'Stream';
  }
  if (!window || app?.toLowerCase() === window?.toLowerCase()) {
    return app || 'Stream';
  }
  if (!app) {
    return window;
  }
  // Avoid "Finder: Finder - Documents" - if windowName starts with appName, just use windowName
  if (window.toLowerCase().startsWith(app.toLowerCase())) {
    return window;
  }
  return `${app}: ${window}`;
};
exports.deriveStreamTitle = deriveStreamTitle;
/**
 * Get default app name for well-known app IDs.
 * For bundle IDs (including browsers), extracts name from the ID.
 */
const getDefaultAppName = appId => {
  switch (appId) {
    case exports.WELL_KNOWN_APP_IDS.TERMINAL:
      return 'Terminal';
    case exports.WELL_KNOWN_APP_IDS.FILE:
      return 'File';
    case exports.WELL_KNOWN_APP_IDS.DESKTOP:
      return 'Desktop';
    default:
      // For bundle IDs, extract app name from the ID
      // e.g., "com.google.Chrome" -> "Chrome", "com.apple.Safari" -> "Safari"
      const parts = appId.split('.');
      const lastPart = parts[parts.length - 1];
      return lastPart ? lastPart.charAt(0).toUpperCase() + lastPart.slice(1) : 'App';
  }
};
exports.getDefaultAppName = getDefaultAppName;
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
