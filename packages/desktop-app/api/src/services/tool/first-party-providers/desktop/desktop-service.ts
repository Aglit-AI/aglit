import { injectable } from 'tsyringe';
import * as fs from 'fs';
import * as path from 'path';
import {
  RecordingState,
  DisplayInfo,
  CoordinateValidation,
  DesktopWindow,
  ClickType,
  MenuSelectionRequest,
  MenuStructureRequest,
  MenuItemNode,
  DesktopApplicationLaunchOptions,
  DesktopApplicationLaunchResult,
  RunningApplicationInfo,
  AccessibilityTreeRequest,
  AccessibilityTreeResponse,
} from './types';
import { ERROR_MESSAGES } from './constants';
import { IDesktopAutomation } from './platforms/IDesktopAutomation';
import { MacOSDesktopAutomation } from './platforms/macos/MacOSDesktopAutomation';
import { WindowsDesktopAutomation } from './platforms/windows/WindowsDesktopAutomation';
import { LinuxDesktopAutomation } from './platforms/linux/LinuxDesktopAutomation';

/**
 * Desktop Service - Manages desktop automation state and utilities
 * Uses platform-specific automation implementations via the IDesktopAutomation interface
 */
@injectable()
export class DesktopService {
  private recordings: Map<string, RecordingState> = new Map();
  private automation: IDesktopAutomation;

  constructor() {
    // Factory pattern: create platform-specific automation implementation
    this.automation = this.createPlatformAutomation();
    console.log(
      `🖥️  [DesktopService] Initialized with ${this.automation.getAutomationMethod()} automation`
    );
  }

  /**
   * Factory method to create platform-specific automation implementation
   */
  private createPlatformAutomation(): IDesktopAutomation {
    switch (process.platform) {
      case 'darwin':
        return new MacOSDesktopAutomation();
      case 'win32':
        return new WindowsDesktopAutomation();
      case 'linux':
        return new LinuxDesktopAutomation();
      default:
        throw new Error(
          `Unsupported platform: ${process.platform}. Desktop automation is only available on macOS, Windows, and Linux.`
        );
    }
  }

  private getMacAutomation(): MacOSDesktopAutomation | null {
    return this.automation instanceof MacOSDesktopAutomation ? this.automation : null;
  }

  /**
   * Check if desktop automation is available on this platform
   */
  async isAvailable(): Promise<boolean> {
    return await this.automation.isAvailable();
  }

  /**
   * Get the automation method being used
   */
  getAutomationMethod(): string {
    return this.automation.getAutomationMethod();
  }

  /**
   * @deprecated Use automation.getAutomationMethod() instead
   * Kept for backwards compatibility
   */
  async hasCliclick(): Promise<boolean> {
    return this.automation.getAutomationMethod() === 'cliclick';
  }

  /**
   * @deprecated Use automation.getAutomationMethod() instead
   * Kept for backwards compatibility
   */
  async hasHammerspoon(): Promise<boolean> {
    return this.automation.getAutomationMethod() === 'hammerspoon';
  }

  /**
   * @deprecated Not needed with new architecture
   * Kept for backwards compatibility
   */
  getHammerspoonCommand(): string | null {
    return null;
  }

  /**
   * Get all connected displays information
   */
  async getDisplays(): Promise<DisplayInfo[]> {
    return await this.automation.getDisplays();
  }

  /**
   * Retrieve currently open desktop windows, optionally filtered by app identifier
   */
  async getWindows(appIdentifier?: string): Promise<DesktopWindow[]> {
    return await this.automation.getWindows(appIdentifier);
  }

  /**
   * Find a window by its ID, optionally scoped to a bundle ID
   */
  async getWindowById(windowId: number, bundleId?: string): Promise<DesktopWindow | null> {
    const windows = await this.getWindows(bundleId);
    const match = windows.find(window => window.id === windowId);
    return match ?? null;
  }

  /**
   * Focus a specific window
   */
  async focusWindow(
    appIdentifier: string,
    windowId: number,
    processName: string
  ): Promise<boolean> {
    this.checkPlatformSupported();
    return await this.automation.focusWindow(windowId, appIdentifier, processName);
  }

  /**
   * Validate coordinates are within screen bounds
   */
  async validateCoordinates(x: number, y: number): Promise<CoordinateValidation> {
    const displays = await this.getDisplays();

    // Check if coordinates fall within any display
    for (const display of displays) {
      const { bounds } = display;
      if (
        x >= bounds.x &&
        x < bounds.x + bounds.width &&
        y >= bounds.y &&
        y < bounds.y + bounds.height
      ) {
        return { valid: true };
      }
    }

    // If not within any display, provide suggestion
    const totalBounds = displays.reduce(
      (acc, display) => ({
        minX: Math.min(acc.minX, display.bounds.x),
        minY: Math.min(acc.minY, display.bounds.y),
        maxX: Math.max(acc.maxX, display.bounds.x + display.bounds.width),
        maxY: Math.max(acc.maxY, display.bounds.y + display.bounds.height),
      }),
      { minX: 0, minY: 0, maxX: 0, maxY: 0 }
    );

    return {
      valid: false,
      reason: ERROR_MESSAGES.INVALID_COORDINATES,
      suggestedBounds: totalBounds,
    };
  }

  /**
   * Register a new screen recording
   */
  registerRecording(sessionId: string, state: RecordingState): void {
    this.recordings.set(sessionId, state);
    console.log(
      `🎥 [DesktopService] Registered recording for session ${sessionId} (PID: ${state.pid})`
    );
  }

  /**
   * Get active recording for a session
   */
  getRecording(sessionId: string): RecordingState | undefined {
    return this.recordings.get(sessionId);
  }

  /**
   * Remove recording from tracking
   */
  removeRecording(sessionId: string): void {
    this.recordings.delete(sessionId);
    console.log(`🗑️  [DesktopService] Removed recording for session ${sessionId}`);
  }

  /**
   * Get all active recordings
   */
  getAllRecordings(): RecordingState[] {
    return Array.from(this.recordings.values());
  }

  /**
   * Stop a recording by killing its process
   */
  async stopRecording(pid: number): Promise<void> {
    try {
      // Send SIGINT to gracefully stop the recording
      process.kill(pid, 'SIGINT');
      console.log(`⏹️  [DesktopService] Sent stop signal to recording process ${pid}`);

      // Wait a bit for the process to finish
      await new Promise(resolve => setTimeout(resolve, 1000));
    } catch (error) {
      console.error(`❌ [DesktopService] Failed to stop recording process ${pid}:`, error);
      throw error;
    }
  }

  /**
   * Cleanup all recordings (called on shutdown)
   */
  async cleanupAllRecordings(): Promise<void> {
    const recordings = this.getAllRecordings();

    for (const recording of recordings) {
      try {
        await this.stopRecording(recording.pid);
        this.removeRecording(recording.sessionId);
      } catch (error) {
        console.error(
          `⚠️ [DesktopService] Failed to cleanup recording for session ${recording.sessionId}:`,
          error
        );
      }
    }

    console.log(`🧹 [DesktopService] Cleaned up ${recordings.length} recordings`);
  }

  /**
   * Check if current platform is supported for desktop automation
   */
  checkPlatformSupported(): void {
    const supported = ['darwin', 'win32', 'linux'];
    if (!supported.includes(process.platform)) {
      throw new Error(`Desktop automation is not supported on platform: ${process.platform}`);
    }
  }

  /**
   * @deprecated Use checkPlatformSupported() instead
   * Kept for backwards compatibility
   */
  checkMacOS(): void {
    if (process.platform !== 'darwin') {
      throw new Error(ERROR_MESSAGES.NOT_MACOS);
    }
  }

  /**
   * Click at screen coordinates
   * Delegates to platform-specific automation implementation
   */
  async click(x: number, y: number, clickType: ClickType): Promise<void> {
    return await this.automation.click(x, y, clickType);
  }

  /**
   * Type text with optional delay between characters
   * Delegates to platform-specific automation implementation
   */
  async type(text: string, delay: number = 0): Promise<void> {
    return await this.automation.type(text, delay);
  }

  /**
   * Move cursor to coordinates
   * Delegates to platform-specific automation implementation
   */
  async moveCursor(x: number, y: number): Promise<void> {
    return await this.automation.moveCursor(x, y);
  }

  /**
   * Scroll in a direction
   * Delegates to platform-specific automation implementation
   */
  async scroll(amount: number, direction: 'up' | 'down' | 'left' | 'right'): Promise<void> {
    return await this.automation.scroll(amount, direction);
  }

  /**
   * Drag from one point to another
   * Delegates to platform-specific automation implementation
   */
  async drag(fromX: number, fromY: number, toX: number, toY: number): Promise<void> {
    return await this.automation.drag(fromX, fromY, toX, toY);
  }

  /**
   * Get cursor position
   * Delegates to platform-specific automation implementation
   */
  async getCursorPosition(): Promise<{ x: number; y: number }> {
    return await this.automation.getCursorPosition();
  }

  async runHammerspoon(lua: string, timeoutMs?: number): Promise<string | null> {
    const macAutomation = this.getMacAutomation();
    if (macAutomation && typeof macAutomation.runHammerspoon === 'function') {
      return await macAutomation.runHammerspoon(lua, timeoutMs);
    }
    return null;
  }

  async isHammerspoonAvailable(): Promise<boolean> {
    const macAutomation = this.getMacAutomation();
    if (macAutomation && typeof macAutomation.isHammerspoonAvailable === 'function') {
      return await macAutomation.isHammerspoonAvailable();
    }
    return false;
  }

  async openApplicationWithAutomation(
    options: DesktopApplicationLaunchOptions
  ): Promise<DesktopApplicationLaunchResult | null> {
    const macAutomation = this.getMacAutomation();
    if (macAutomation && typeof macAutomation.openApplication === 'function') {
      return await macAutomation.openApplication(options);
    }
    return null;
  }

  async listRunningApplications(): Promise<RunningApplicationInfo[] | null> {
    const macAutomation = this.getMacAutomation();
    if (macAutomation && typeof macAutomation.listRunningApplications === 'function') {
      return await macAutomation.listRunningApplications();
    }
    return null;
  }

  async getAccessibilityTree(
    request: AccessibilityTreeRequest
  ): Promise<AccessibilityTreeResponse | null> {
    const macAutomation = this.getMacAutomation();
    if (macAutomation && typeof macAutomation.getAccessibilityTree === 'function') {
      return await macAutomation.getAccessibilityTree(request);
    }
    return null;
  }

  /**
   * Select a menu item on the target application or system menu bar
   */
  async selectMenuItem(request: MenuSelectionRequest): Promise<boolean> {
    return await this.automation.selectMenuItem(request);
  }

  /**
   * Inspect menu structure metadata for grounding and planning
   */
  async getMenuStructure(request: MenuStructureRequest): Promise<MenuItemNode[]> {
    return await this.automation.getMenuStructure(request);
  }
}
