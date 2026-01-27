/**
 * Factory for creating platform-specific browser scripting backends.
 *
 * macOS: AppleScript backend (Chrome, Safari, Firefox, Edge)
 * Windows: CDP backend (Chrome, Edge) — loaded lazily
 * Linux: Not yet supported (falls back to Playwright)
 */

import type { IBrowserScriptingBackend } from '../browser-scripting-backend';

export function createBrowserScriptingBackend(): IBrowserScriptingBackend | null {
  switch (process.platform) {
    case 'darwin': {
      // Lazy require to avoid loading AppleScript module on non-macOS platforms
      const { MacOSBrowserScriptingBackend } = require('./macos-browser-scripting-backend');
      return new MacOSBrowserScriptingBackend();
    }
    case 'win32': {
      // Lazy require to avoid loading CDP module on non-Windows platforms
      try {
        const {
          WindowsCDPBrowserScriptingBackend,
        } = require('./windows-cdp-browser-scripting-backend');
        return new WindowsCDPBrowserScriptingBackend();
      } catch {
        console.warn(
          '\u26a0\ufe0f [BrowserScripting] Windows CDP backend not available, native browser automation disabled'
        );
        return null;
      }
    }
    case 'linux':
      // Linux native browser scripting not yet implemented
      return null;
    default:
      return null;
  }
}
