/**
 * Execution timeouts for desktop operations (in milliseconds)
 * Set to 0 to disable timeouts
 */
export const EXECUTION_TIMEOUTS = {
  SCREENSHOT: 0, // No timeout for screenshot
  START_RECORDING: 0, // No timeout to start recording
  STOP_RECORDING: 0, // No timeout to stop recording
  CLICK: 0, // No timeout for click action
  TYPE: 0, // No timeout for typing
  GET_DISPLAYS: 0, // No timeout to get display info
  GET_CURSOR: 0, // No timeout to get cursor position
};

/**
 * Error messages for desktop operations
 */
export const ERROR_MESSAGES = {
  NOT_MACOS: 'Desktop automation tools are only available on macOS systems',
  PERMISSION_DENIED:
    'Permission denied. Please grant Accessibility permissions in System Preferences > Security & Privacy > Privacy > Accessibility',
  SCREENSHOT_FAILED: 'Failed to capture screenshot',
  RECORDING_FAILED: 'Failed to start screen recording',
  STOP_RECORDING_FAILED: 'Failed to stop screen recording',
  NO_ACTIVE_RECORDING: 'No active recording found for this session',
  INVALID_COORDINATES: 'Invalid coordinates. Coordinates must be within screen bounds',
  INVALID_DISPLAY: 'Invalid display number. Use get_displays to see available displays',
  CLICK_FAILED: 'Failed to perform click action',
  TYPE_FAILED: 'Failed to type text',
  MENU_SELECTION_FAILED: 'Failed to select menu item',
  WINDOW_NOT_FOUND: 'No matching window found for the specified bundleId and windowId',
  WINDOW_FOCUS_FAILED:
    'Unable to focus the requested window. Make sure it is visible and not minimized.',
  WINDOW_CAPTURE_FAILED: 'Failed to capture window screenshots',
  WINDOW_BOUNDS_FAILED:
    'Failed to set window bounds. The window may be minimized or not accessible.',
  CLICLICK_NOT_FOUND:
    'cliclick not found. For better multi-monitor support, install it with: brew install cliclick',
  HAMMERSPOON_NOT_FOUND:
    'Hammerspoon CLI not found. Install Hammerspoon and enable the "hs" command (Hammerspoon → Preferences → General → Command Line).',
  INVALID_TEXT: 'Invalid text input',
};

/**
 * Default paths and filenames
 */
export const DEFAULT_PATHS = {
  SCREENSHOT_PREFIX: 'screenshot',
  RECORDING_PREFIX: 'recording',
  DESKTOP_FOLDER: 'desktop',
  SCREENSHOT_EXTENSION: 'png',
  RECORDING_EXTENSION: 'mov',
};

/**
 * Special key mappings for typing
 */
export const SPECIAL_KEYS: Record<string, string> = {
  '\\n': 'return',
  '\\t': 'tab',
  '\\r': 'return',
  Enter: 'return',
  Tab: 'tab',
  Escape: 'escape',
  Delete: 'delete',
  Backspace: 'delete',
  ArrowUp: 'arrow-up',
  ArrowDown: 'arrow-down',
  ArrowLeft: 'arrow-left',
  ArrowRight: 'arrow-right',
  Home: 'home',
  End: 'end',
  PageUp: 'page-up',
  PageDown: 'page-down',
};

/**
 * Required macOS permissions
 */
export const REQUIRED_PERMISSIONS = {
  ACCESSIBILITY: {
    name: 'Accessibility',
    description: 'Required for clicking and typing on the desktop',
    path: 'System Preferences > Security & Privacy > Privacy > Accessibility',
  },
  SCREEN_RECORDING: {
    name: 'Screen Recording',
    description: 'Required for capturing screenshots and screen recordings',
    path: 'System Preferences > Security & Privacy > Privacy > Screen Recording',
  },
};

/**
 * Tool categories
 */
export const DESKTOP_CATEGORIES = ['Desktop', 'Automation', 'System'];
