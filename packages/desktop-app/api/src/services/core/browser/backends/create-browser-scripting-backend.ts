/**
 * Factory for creating platform-specific browser scripting backends.
 *
 * macOS: AppleScript backend (Chrome, Safari, Firefox, Edge)
 * Windows: Chrome Extension (TBA - native scripting disabled for now)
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
    case 'win32':
      // Windows will use Chrome extension for browser automation
      // Native scripting backend disabled for now
      return null;
    case 'linux':
      // Linux native browser scripting not yet implemented
      return null;
    default:
      return null;
  }
}
