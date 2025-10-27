import {
  DesktopWindow,
  DisplayInfo,
  ClickType,
  MenuSelectionRequest,
  MenuStructureRequest,
  MenuItemNode,
} from '../types';

/**
 * Cross-platform desktop automation interface
 * Platform-specific implementations handle the actual automation
 */
export interface IDesktopAutomation {
  /**
   * Click at specific screen coordinates
   */
  click(x: number, y: number, clickType: ClickType): Promise<void>;

  /**
   * Type text with optional delay between characters
   */
  type(text: string, delay?: number): Promise<void>;

  /**
   * Move cursor to specific coordinates
   */
  moveCursor(x: number, y: number): Promise<void>;

  /**
   * Scroll in a direction
   */
  scroll(amount: number, direction: 'up' | 'down' | 'left' | 'right'): Promise<void>;

  /**
   * Drag from one point to another
   */
  drag(fromX: number, fromY: number, toX: number, toY: number): Promise<void>;

  /**
   * Get all open windows, optionally filtered by app identifier
   */
  getWindows(appIdentifier?: string): Promise<DesktopWindow[]>;

  /**
   * Focus a specific window
   */
  focusWindow(windowId: number, appIdentifier: string, processName?: string): Promise<boolean>;

  /**
   * Get information about all connected displays
   */
  getDisplays(): Promise<DisplayInfo[]>;

  /**
   * Get current cursor position
   */
  getCursorPosition(): Promise<{ x: number; y: number }>;

  /**
   * Check if the automation backend is available on this platform
   */
  isAvailable(): Promise<boolean>;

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
}

/**
 * Platform-specific automation method types
 */
export type AutomationMethod =
  | 'hammerspoon'
  | 'cliclick'
  | 'applescript'
  | 'autohotkey'
  | 'win32'
  | 'xdotool'
  | 'ydotool'
  | 'wmctrl';
