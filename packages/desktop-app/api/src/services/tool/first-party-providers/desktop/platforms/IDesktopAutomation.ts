import {
  DesktopWindow,
  DisplayInfo,
  ClickType,
  MenuSelectionRequest,
  MenuStructureRequest,
  MenuItemNode,
  DesktopApplicationLaunchOptions,
  DesktopApplicationLaunchResult,
  RunningApplicationInfo,
  AccessibilityTreeRequest,
  AccessibilityTreeResponse,
} from '../types';

/**
 * Cross-platform desktop automation interface
 * Platform-specific implementations handle the actual automation
 */
export interface IDesktopAutomation {
  /**
   * Optional hook to pre-initialize automation backends before first use.
   */
  prewarm?(): Promise<void>;
  /**
   * Click at specific screen coordinates
   */
  click(x: number, y: number, clickType: ClickType, holdMs?: number): Promise<void>;

  /**
   * Send a single key event to the active desktop target.
   * Used to build higher-level key actions such as hold/release/chords.
   */
  keyEvent(key: string, direction: 'down' | 'up', modifiers?: KeyModifierState): Promise<void>;

  /**
   * Type text with optional delay between characters
   */
  type(text: string, delay?: number): Promise<void>;

  /**
   * Move cursor to specific coordinates
   */
  moveCursor(x: number, y: number): Promise<void>;

  /**
   * Press or release the primary mouse button at specific screen coordinates.
   * Used by live remote-control streams so drags follow the user's pointer
   * instead of replaying only after pointer release.
   */
  mouseDown?(x: number, y: number, clickType?: ClickType): Promise<void>;
  mouseDrag?(x: number, y: number, clickType?: ClickType): Promise<void>;
  mouseUp?(x: number, y: number, clickType?: ClickType): Promise<void>;

  /**
   * Scroll in a direction
   */
  scroll(amount: number, direction: 'up' | 'down' | 'left' | 'right'): Promise<void>;

  /**
   * Optional: trigger touchpad expand/smart zoom gesture at coordinates
   */
  touchpadExpand?(x: number, y: number): Promise<void>;

  /**
   * Drag from one point to another
   */
  drag(fromX: number, fromY: number, toX: number, toY: number): Promise<void>;

  /**
   * Get all open windows, optionally filtered by app identifier
   */
  getWindows(appIdentifier?: string): Promise<DesktopWindow[]>;

  /**
   * Optional: resolve a Windows hwnd that `list` already returned, even when
   * process-window enumeration no longer matches that handle.
   */
  inspectWindowHandle?(windowId: number): Promise<DesktopWindow | null>;

  /**
   * Focus a specific window
   */
  focusWindow(
    windowId: number,
    appIdentifier: string,
    processName?: string,
    processId?: number
  ): Promise<boolean>;

  /**
   * Set window bounds (position and size)
   */
  setWindowBounds(
    windowId: number,
    appId: string,
    bounds: { x: number; y: number; width: number; height: number },
    windowHint?: DesktopWindow
  ): Promise<boolean>;

  /**
   * Get information about all connected displays
   */
  getDisplays(): Promise<DisplayInfo[]>;

  /**
   * Get current cursor position
   */
  getCursorPosition(): Promise<{ x: number; y: number }>;

  /**
   * Optional: get the active system cursor shape for remote cursor overlays.
   */
  getCursorShape?(): Promise<
    | 'default'
    | 'pointer'
    | 'text'
    | 'crosshair'
    | 'grab'
    | 'grabbing'
    | 'move'
    | 'not-allowed'
    | 'ew-resize'
    | 'ns-resize'
    | 'nesw-resize'
    | 'nwse-resize'
  >;

  /**
   * Check if the automation backend is available on this platform
   */
  isAvailable(): Promise<boolean>;

  /**
   * Get detailed availability status including permission state
   * Optional - falls back to isAvailable() if not implemented
   */
  getAvailabilityStatus?(): Promise<{
    available: boolean;
    reason?:
      | 'permission_denied'
      | 'permission_unknown'
      | 'not_implemented'
      | 'platform_unsupported';
    message?: string;
  }>;

  /**
   * Request permissions and wait for them to be granted
   * Returns true if permissions are granted within the timeout
   * Optional - only implemented on platforms that support permission requests
   */
  requestAndWaitForPermissions?(options?: {
    timeoutMs?: number;
    pollIntervalMs?: number;
  }): Promise<boolean>;

  /**
   * Select a menu item using accessibility-driven interaction
   */
  selectMenuItem(request: MenuSelectionRequest): Promise<boolean>;

  /**
   * Retrieve menu structure metadata for grounding
   */
  getMenuStructure(request: MenuStructureRequest): Promise<MenuItemNode[]>;

  /**
   * Get the name of the automation method being used
   */
  getAutomationMethod(): string;

  /**
   * Get platform-specific app identifier from a window
   * macOS: bundle ID, Windows: process name, Linux: WM_CLASS
   */
  getAppIdentifierFromWindow(window: DesktopWindow): string;

  /**
   * Optional: open or focus an application using the platform automation backend
   */
  openApplication?(
    options: DesktopApplicationLaunchOptions
  ): Promise<DesktopApplicationLaunchResult | null>;

  /**
   * Optional: request the automation backend to close an application gracefully
   * @param appId - The bundle ID of the application to close
   * @param force - If true, force quit the application (SIGKILL) if graceful quit fails
   */
  closeApplication?(appId: string, force?: boolean): Promise<void>;

  /**
   * Optional: close a specific window within an application
   * @param appId - The bundle ID of the application
   * @param windowId - The window ID to close
   */
  closeWindow?(appId: string, windowId: number | string): Promise<void>;

  /**
   * Optional: list applications via native automation (preferred over AppleScript)
   */
  listRunningApplications?(): Promise<RunningApplicationInfo[]>;

  /**
   * Optional: retrieve an accessibility tree for the given application/window
   */
  getAccessibilityTree?(
    request: AccessibilityTreeRequest
  ): Promise<AccessibilityTreeResponse | null>;

  // -------------------------------------------------------------------------
  // Background Input Methods (non-disruptive, no window focus required)
  // -------------------------------------------------------------------------

  /**
   * Optional: Type text into an exact application window by PID and window number.
   * Does NOT bring the application to the foreground.
   *
   * @param pid - Process ID of the target application
   * @param text - Text to type
   * @param options - Typing and exact-window targeting options
   */
  prepareSystemPromptInput?(): Promise<void>;

  typeToProcess?(
    pid: number,
    text: string,
    options?: { charDelayMs?: number; pressEnter?: boolean; windowNumber?: number; sensitive?: boolean }
  ): Promise<{ success: boolean; error?: string }>;

  /**
   * Optional: Replace the complete value of the exact focused editable element
   * in one process window and verify the resulting value before returning.
   */
  replaceTextInProcess?(
    pid: number,
    text: string,
    options: { windowNumber: number; pressEnter?: boolean }
  ): Promise<{ success: boolean; error?: string }>;

  /** Optional: Resolve, focus, replace, and verify a browser address field in one exact window. */
  replaceBrowserAddressInProcess?(
    pid: number,
    text: string,
    options: { windowNumber: number; pressEnter?: boolean }
  ): Promise<{ success: boolean; error?: string }>;

  /**
   * Optional: Click at coordinates in a background application by PID.
   * Does NOT bring the application to the foreground.
   *
   * @param pid - Process ID of the target application
   * @param x - X coordinate (screen position)
   * @param y - Y coordinate (screen position)
   * @param clickType - Type of click ('left', 'right', 'double')
   */
  clickInProcess?(
    pid: number,
    x: number,
    y: number,
    clickType?: ClickType,
    options?: { windowNumber?: number }
  ): Promise<{ success: boolean; error?: string }>;

  /**
   * Optional: Scroll within a background application by PID.
   * Does NOT bring the application to the foreground.
   *
   * @param pid - Process ID of the target application
   * @param amount - Scroll distance in pixels
   * @param direction - Scroll direction ('up', 'down', 'left', 'right')
   */
  scrollInProcess?(
    pid: number,
    amount: number,
    direction: 'up' | 'down' | 'left' | 'right'
  ): Promise<{ success: boolean; error?: string }>;

  /** Move a process-scoped pointer without changing the global cursor or foreground app. */
  moveCursorInProcess?(
    pid: number,
    x: number,
    y: number
  ): Promise<{ success: boolean; error?: string }>;

  /**
   * Optional: Send a key press to an exact background application window.
   * Does NOT bring the application to the foreground.
   *
   * @param pid - Process ID of the target application
   * @param keyCode - macOS virtual key code
   * @param options - Modifier flags and exact window number
   */
  sendKeyToProcess?(
    pid: number,
    keyCode: number,
    options?: ProcessKeyOptions
  ): Promise<{ success: boolean; error?: string }>;

  /**
   * Optional: Get the PID for a running application by bundle ID.
   *
   * @param bundleId - The bundle identifier (e.g., 'com.apple.Terminal')
   */
  getPidByBundleId?(appId: string): Promise<number | null>;

  // -------------------------------------------------------------------------
  // URL / Browser Opening
  // -------------------------------------------------------------------------

  /**
   * Optional: open a URL in the default system browser or a specified browser.
   * macOS: `open`, Windows: `start`, Linux: `xdg-open`
   *
   * @param url - The URL to open
   * @param options - Optional: specify a browser or open in background
   */
  openUrl?(
    url: string,
    options?: {
      /** Platform-specific browser identifier (bundle ID on macOS, exe name on Windows) */
      browserAppId?: string;
      /** Open without bringing the browser to the foreground */
      background?: boolean;
    }
  ): Promise<{ success: boolean; error?: string }>;
}

export interface KeyModifierState {
  shift?: boolean;
  control?: boolean;
  option?: boolean;
  command?: boolean;
}

export interface ProcessKeyOptions extends KeyModifierState {
  windowNumber?: number;
}

/**
 * Platform-specific automation method types
 */
export type AutomationMethod =
  | 'applescript'
  | 'macos_input_helper'
  | 'autohotkey'
  | 'win32'
  | 'xdotool'
  | 'ydotool'
  | 'wmctrl';
