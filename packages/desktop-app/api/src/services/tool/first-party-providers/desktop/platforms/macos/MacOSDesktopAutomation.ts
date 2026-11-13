import * as fs from 'fs';
import { prepareCustomerNativeAutomation } from '../../../../../core/desktop/customer-native-automation-preparation';
import { macNativeWindowFocusScript } from '../../../../../core/desktop/macos-native-window-focus';
import * as os from 'os';
import * as path from 'path';
import { exec, execFile, spawn } from 'child_process';
import { promisify } from 'util';
import { IDesktopAutomation, AutomationMethod, KeyModifierState } from '../IDesktopAutomation';
import { perfLog } from '../../../../../../utils/perf-log';
import {
  AccessibilityTreeRequest,
  AccessibilityTreeResponse,
  AccessibilityTreeNode,
  SystemPromptReadiness,
  ClickType,
  DesktopApplicationLaunchOptions,
  DesktopApplicationLaunchResult,
  DesktopWindow,
  DisplayInfo,
  MenuBarTarget,
  MenuItemNode,
  MenuSelectionRequest,
  MenuStructureRequest,
  RunningApplicationInfo,
} from '../../types';
import { ERROR_MESSAGES } from '../../constants';
import { enumerateWindows, EnumeratedWindow } from '../../../../../core/window';
import { PermissionManager } from '../../../../../../utils/permission-manager';
import {
  dispatchMacWebRtcInput,
  ensureMacGuardedSystemPromptInput,
  getMacWebRtcCursorSnapshot,
} from '../../../../../core/desktop/macos-webrtc-input-worker';

const execAsync = promisify(exec);
const execFileAsync = promisify(execFile);

type ScrollDirection = 'up' | 'down' | 'left' | 'right';
type SwiftStatement = string;
const MACOS_SWIFT_INPUT_TIMEOUT_MS = 30_000;

export const terminateSwiftProcessGroup = (pid: number | undefined): void => {
  if (!pid) {
    return;
  }
  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // The compiler process group may already have exited.
    }
  }
};

/**
 * macOS desktop automation implemented purely with AppleScript/CoreGraphics.
 * The class provides coordinate-driven input, menu interaction, and window
 * metadata using only AppleScript-based automation.
 */
export class MacOSDesktopAutomation implements IDesktopAutomation {
  private prewarmPromise: Promise<void> | null = null;
  private displayCache: { timestamp: number; displays: DisplayInfo[] } | null = null;
  private displayRefreshPromise: Promise<DisplayInfo[]> | null = null;
  private static readonly DISPLAY_CACHE_TTL = 30_000;
  private accessibilityGranted: boolean | null = null; // Cache accessibility status
  private accessibilityCheckTime = 0; // When we last checked (for TTL on failures)
  private nativeInputAvailable = true;

  private async prewarmForDirectInput(action: string): Promise<void> {
    void action;
    // Direct desktop input on macOS is ultimately dispatched through child
    // processes that can already be trusted independently by TCC. Preflighting
    // here forces the Electron host through repeated Accessibility checks and
    // blocks otherwise-working input delivery on the SSH host.
  }

  private async dispatchNativeInput(
    command: Parameters<typeof dispatchMacWebRtcInput>[0],
    options?: { waitForResponse?: boolean; sensitive?: boolean }
  ): Promise<void> {
    try {
      await dispatchMacWebRtcInput(command, undefined, options);
      this.nativeInputAvailable = true;
    } catch (error) {
      this.nativeInputAvailable = false;
      throw error;
    }
  }

  async prewarm(): Promise<void> {
    if (process.platform !== 'darwin') {
      return;
    }

    if (this.prewarmPromise) {
      return this.prewarmPromise;
    }

    const task = async () => {
      await prepareCustomerNativeAutomation();
      // Check accessibility permissions. Permission requests are handled only
      // when a permission-related failure occurs.
      const status = await this.checkAccessibilityStatus();
      if (status !== 'granted') {
        const errorMessage =
          status === 'denied'
            ? `Accessibility permission denied. Aglit AI requires Accessibility permissions to automate the desktop. ` +
              `Please grant permission in System Settings > Privacy & Security > Accessibility.`
            : `Unable to verify Accessibility permission status. ` +
              `Please check System Settings > Privacy & Security > Accessibility (current status: ${status}).`;
        console.error(`❌ [MacOSDesktopAutomation] ${errorMessage}`);
        throw new Error(errorMessage);
      }
      this.accessibilityGranted = true;
    };

    this.prewarmPromise = task().finally(() => {
      this.prewarmPromise = null;
    });

    await this.prewarmPromise;
  }

  /**
   * Click at a specific coordinate on the screen.
   */
  async click(
    x: number,
    y: number,
    clickType: ClickType = 'left',
    holdMs: number = 0
  ): Promise<void> {
    this.ensureMacPlatform();
    await this.prewarmForDirectInput('click');
    try {
      if (holdMs <= 0) {
        const command = {
          type: 'click' as const,
          x: Math.round(x),
          y: Math.round(y),
          clickType:
            clickType === 'double'
              ? ('double' as const)
              : clickType === 'right'
                ? ('right' as const)
                : ('left' as const),
        };
        try {
          // A coordinate click is an explicit pointer action. Prefer real mouse down/up events;
          // AXPress can report success while activating the wrong shadow-DOM ancestor.
          await this.dispatchNativeInput({ ...command, forceHid: true });
        } catch (hidError) {
          // Some managed macOS hosts reject HID injection even though their signed helper still
          // has Accessibility access. Preserve the established AX/CGEvent fallback there.
          console.warn(
            `⚠️ [MacOSDesktopAutomation] HID click failed at ${x},${y}; falling back:`,
            hidError instanceof Error ? hidError.message : hidError
          );
          await this.dispatchNativeInput(command);
        }
        return;
      }
      await this.runJxaMouseClick(x, y, clickType, holdMs);
    } catch (error) {
      console.error(`❌ [MacOSDesktopAutomation] Click failed at ${x},${y}:`, error);
      throw error;
    }
  }

  /**
   * Type text on the screen at the current focus.
   */
  async type(text: string, delayMs: number = 0): Promise<void> {
    // FIX: Return type to Promise<void>
    this.ensureMacPlatform();
    await this.prewarmForDirectInput('type');
    if (!text) {
      return; // FIX: Return void
    }
    try {
      if (delayMs <= 0) {
        await this.dispatchNativeInput({ type: 'type', text });
        return;
      }
      await this.runSwift(
        buildTypingStatements(text, delayMs),
        Math.max(MACOS_SWIFT_INPUT_TIMEOUT_MS, 5000 + text.length * 10)
      );
      return; // FIX: Return void
    } catch (error) {
      console.error(`❌ [MacOSDesktopAutomation] Type failed for text "${text}":`, error);
      throw error;
    }
  }

  /**
   * Send a key code with optional modifiers to the frontmost application.
   * Uses Swift/CoreGraphics to post key events globally.
   */
  async sendKey(keyCode: number, modifiers?: KeyModifierState): Promise<void> {
    this.ensureMacPlatform();
    await this.prewarmForDirectInput('sendKey');
    try {
      // Swift compilation can take 3-5 seconds on first run, use longer timeout
      const result = await this.runSwift(
        buildKeyPressStatements(keyCode, modifiers),
        MACOS_SWIFT_INPUT_TIMEOUT_MS
      );
      if (!result.includes('OK')) {
        throw new Error(`sendKey did not complete successfully: ${result}`);
      }
    } catch (error) {
      console.error(`❌ [MacOSDesktopAutomation] sendKey failed (keyCode: ${keyCode}):`, error);
      throw error; // Re-throw so the caller knows it failed
    }
  }

  async keyEvent(
    key: string,
    direction: 'down' | 'up',
    modifiers?: KeyModifierState
  ): Promise<void> {
    this.ensureMacPlatform();
    await this.prewarmForDirectInput('keyEvent');
    try {
      await this.dispatchNativeInput({
        type: 'key',
        key,
        keyEvent: direction,
        modifiers,
      });
      return;
    } catch (nativeError) {
      console.warn(
        `⚠️ [MacOSDesktopAutomation] Native keyEvent failed; falling back to Swift (key: ${key}, direction: ${direction}):`,
        nativeError instanceof Error ? nativeError.message : nativeError
      );
    }

    const keyCode = resolveMacVirtualKeyCode(key);
    try {
      const result = await this.runSwift(
        buildKeyEventStatements(keyCode, direction, modifiers),
        MACOS_SWIFT_INPUT_TIMEOUT_MS
      );
      if (!result.includes('OK')) {
        throw new Error(`keyEvent did not complete successfully: ${result}`);
      }
    } catch (error) {
      console.error(
        `❌ [MacOSDesktopAutomation] keyEvent failed (key: ${key}, direction: ${direction}):`,
        error
      );
      throw error;
    }
  }

  /**
   * Move the mouse cursor to a specific coordinate.
   */
  async moveCursor(x: number, y: number): Promise<void> {
    this.ensureMacPlatform();
    await this.prewarmForDirectInput('moveCursor');
    try {
      await this.dispatchNativeInput(
        { type: 'move', x: Math.round(x), y: Math.round(y) },
        { waitForResponse: false }
      );
      return;
    } catch (nativeError) {
      console.warn(
        `⚠️ [MacOSDesktopAutomation] Native move failed; falling back to JXA (${x},${y}):`,
        nativeError instanceof Error ? nativeError.message : nativeError
      );
    }
    try {
      await this.runJxaMouseMove(x, y);
    } catch (error) {
      console.error(`❌ [MacOSDesktopAutomation] Move cursor failed to ${x},${y}:`, error);
      throw error;
    }
  }

  async moveCursorInProcess(
    pid: number,
    x: number,
    y: number
  ): Promise<{ success: boolean; error?: string }> {
    this.ensureMacPlatform();
    try {
      await this.dispatchNativeInput({
        type: 'move',
        pid,
        x: Math.round(x),
        y: Math.round(y),
      });
      return { success: true };
    } catch (error: any) {
      return { success: false, error: error.message || String(error) };
    }
  }

  async mouseDown(x: number, y: number, clickType: ClickType = 'left'): Promise<void> {
    this.ensureMacPlatform();
    await this.prewarmForDirectInput('mouseDown');
    try {
      await this.dispatchNativeInput({
        type: 'mouseDown',
        x: Math.round(x),
        y: Math.round(y),
        clickType: clickType === 'right' ? 'right' : 'left',
      });
      return;
    } catch (nativeError) {
      console.warn(
        `⚠️ [MacOSDesktopAutomation] Native mouseDown failed; falling back to Swift (${x},${y}):`,
        nativeError instanceof Error ? nativeError.message : nativeError
      );
    }
    await this.runSwift(
      buildMouseButtonStatements(x, y, clickType, 'down'),
      MACOS_SWIFT_INPUT_TIMEOUT_MS
    );
  }

  async mouseDrag(x: number, y: number, clickType: ClickType = 'left'): Promise<void> {
    this.ensureMacPlatform();
    await this.prewarmForDirectInput('mouseDrag');
    try {
      await this.dispatchNativeInput(
        {
          type: 'mouseDrag',
          x: Math.round(x),
          y: Math.round(y),
          clickType: clickType === 'right' ? 'right' : 'left',
        },
        { waitForResponse: false }
      );
      return;
    } catch (nativeError) {
      console.warn(
        `⚠️ [MacOSDesktopAutomation] Native mouseDrag failed; falling back to Swift (${x},${y}):`,
        nativeError instanceof Error ? nativeError.message : nativeError
      );
    }
    await this.runSwift(
      buildMouseDragMoveStatements(x, y, clickType),
      MACOS_SWIFT_INPUT_TIMEOUT_MS
    );
  }

  async mouseUp(x: number, y: number, clickType: ClickType = 'left'): Promise<void> {
    this.ensureMacPlatform();
    await this.prewarmForDirectInput('mouseUp');
    try {
      await this.dispatchNativeInput({
        type: 'mouseUp',
        x: Math.round(x),
        y: Math.round(y),
        clickType: clickType === 'right' ? 'right' : 'left',
      });
      return;
    } catch (nativeError) {
      console.warn(
        `⚠️ [MacOSDesktopAutomation] Native mouseUp failed; falling back to Swift (${x},${y}):`,
        nativeError instanceof Error ? nativeError.message : nativeError
      );
    }
    await this.runSwift(
      buildMouseButtonStatements(x, y, clickType, 'up'),
      MACOS_SWIFT_INPUT_TIMEOUT_MS
    );
  }

  /**
   * Scroll the active window by a certain amount.
   */
  async scroll(
    amount: number,
    direction: 'up' | 'down' | 'left' | 'right' = 'down'
  ): Promise<void> {
    this.ensureMacPlatform();
    await this.prewarmForDirectInput('scroll');
    try {
      const clamped = Math.max(1, Math.min(1000, Math.round(Math.abs(amount))));
      await this.dispatchNativeInput(
        {
          type: 'scroll',
          deltaX: direction === 'right' ? clamped : direction === 'left' ? -clamped : 0,
          deltaY: direction === 'down' ? clamped : direction === 'up' ? -clamped : 0,
        },
        { waitForResponse: false }
      );
      return;
    } catch (nativeError) {
      console.warn(
        `⚠️ [MacOSDesktopAutomation] Native scroll failed; falling back to Swift (${amount}, ${direction}):`,
        nativeError instanceof Error ? nativeError.message : nativeError
      );
    }
    try {
      await this.runSwift(buildScrollStatements(amount, direction), MACOS_SWIFT_INPUT_TIMEOUT_MS);
    } catch (error) {
      console.error(
        `❌ [MacOSDesktopAutomation] Scroll failed (amount: ${amount}, direction: ${direction}):`,
        error
      );
      throw error;
    }
  }

  /**
   * Perform a touchpad expand/smart magnify gesture.
   */
  async touchpadExpand(x: number, y: number): Promise<void> {
    this.ensureMacPlatform();
    await this.prewarmForDirectInput('touchpadExpand');
    try {
      await this.dispatchNativeInput({ type: 'gesture', gestureType: 'touchpad_expand', x, y });
      return;
    } catch (nativeError) {
      console.warn(
        `⚠️ [MacOSDesktopAutomation] Native touchpad expand failed; falling back to Swift (${x},${y}):`,
        nativeError instanceof Error ? nativeError.message : nativeError
      );
    }
    try {
      await this.runSwift(buildTouchpadExpandStatements(x, y), MACOS_SWIFT_INPUT_TIMEOUT_MS);
    } catch (error) {
      console.error(`❌ [MacOSDesktopAutomation] Touchpad expand failed at ${x},${y}:`, error);
      throw error;
    }
  }

  /**
   * Perform a drag action from (fromX, fromY) to (toX, toY).
   */
  async drag(fromX: number, fromY: number, toX: number, toY: number): Promise<void> {
    this.ensureMacPlatform();
    await this.prewarmForDirectInput('drag');
    try {
      await this.dispatchNativeInput({
        type: 'drag',
        fromX: Math.round(fromX),
        fromY: Math.round(fromY),
        toX: Math.round(toX),
        toY: Math.round(toY),
      });
      return;
    } catch (nativeError) {
      console.warn(
        `⚠️ [MacOSDesktopAutomation] Native drag failed; falling back to Swift (${fromX},${fromY}) -> (${toX},${toY}):`,
        nativeError instanceof Error ? nativeError.message : nativeError
      );
    }
    try {
      await this.runSwift(
        buildDragStatements(fromX, fromY, toX, toY),
        MACOS_SWIFT_INPUT_TIMEOUT_MS
      );
    } catch (error) {
      console.error(
        `❌ [MacOSDesktopAutomation] Drag failed from ${fromX},${fromY} to ${toX},${toY}:`,
        error
      );
      throw error;
    }
  }

  async getWindows(appId?: string): Promise<DesktopWindow[]> {
    this.ensureMacPlatform();
    try {
      // Read-only window enumeration is backed by CGWindowList/JXA and does not
      // require Accessibility/System Events permissions.
      const windows = await enumerateWindows({ appId });
      // Map first to preserve z-order index from CGWindowListCopyWindowInfo
      // (windows are returned front-to-back by the OS)
      const mapped = windows
        .filter((win: EnumeratedWindow) => win.bounds !== undefined)
        .map((win: EnumeratedWindow, zOrderIndex: number) => {
          const windowNumber = win.windowNumber ?? parseInt(win.id.split(':')[1] || '0', 10);
          return {
            id: windowNumber,
            numericId: windowNumber,
            title: win.title,
            bounds: win.bounds!,
            ownerName: win.ownerName,
            appId: win.appId,
            ownerProcessId: win.pid,
            isFrontmost: win.isFrontmost ?? false,
            zOrderIndex, // Preserve front-to-back order for frontmost detection
          };
        });

      // Sort by window area (largest first) so that properly-sized windows
      // are preferred over tiny transient UI elements or animation frames.
      // Note: zOrderIndex is preserved for frontmost detection fallback.
      return mapped.sort((a, b) => {
        const areaA = (a.bounds?.width ?? 0) * (a.bounds?.height ?? 0);
        const areaB = (b.bounds?.width ?? 0) * (b.bounds?.height ?? 0);
        return areaB - areaA;
      });
    } catch (error) {
      console.error(`❌ [MacOSDesktopAutomation] Failed to get windows for appId ${appId}:`, error);
      return [];
    }
  }

  // ... (rest of the class)

  async checkAccessibilityStatus(): Promise<'granted' | 'denied' | 'unknown'> {
    const now = Date.now();
    // Cache successful checks permanently, but retry failed checks after 30 seconds
    // This allows recovery when user grants permissions without requiring restart
    if (this.accessibilityGranted === true) {
      return 'granted';
    }
    if (this.accessibilityGranted === false && now - this.accessibilityCheckTime < 30_000) {
      return 'denied';
    }

    try {
      const permissionManagerStatus = await PermissionManager.checkAccessibilityStatus();
      if (permissionManagerStatus === 'granted') {
        console.log('✅ [MacOSDesktopAutomation] Accessibility check passed via PermissionManager');
        this.accessibilityGranted = true;
        this.accessibilityCheckTime = now;
        return 'granted';
      }
      // Use native AX trust check via JXA/ObjC bridge so we do not trigger
      // Apple Events automation prompts just to read accessibility status.
      const testScript = `
        ObjC.import("ApplicationServices");
        $.AXIsProcessTrusted() ? "granted" : "denied";
      `;
      const result = await this.executeJXA(testScript, 3000);

      if (result.trim() === 'granted') {
        console.log(
          '✅ [MacOSDesktopAutomation] Accessibility check passed via AXIsProcessTrusted'
        );
        this.accessibilityGranted = true;
        this.accessibilityCheckTime = now;
        return 'granted';
      }
      console.log('❌ [MacOSDesktopAutomation] Accessibility check failed:', result);
      this.accessibilityGranted = false;
      this.accessibilityCheckTime = now;
      return 'denied';
    } catch (error) {
      console.warn('⚠️ [MacOSDesktopAutomation] Failed to check accessibility status:', error);
      this.accessibilityGranted = false;
      this.accessibilityCheckTime = now;
      return 'unknown';
    }
  }

  /**
   * Proactively requests Accessibility permissions by opening System Settings.
   */
  async requestAccessibilityPermissions(): Promise<void> {
    this.ensureMacPlatform();
    try {
      console.log('📝 [MacOSDesktopAutomation] Requesting Accessibility permissions...');
      // Use AppleScript to open System Settings directly to the Accessibility pane
      // Pane IDs vary by macOS version:
      // - macOS 15 (Sequoia)+: com.apple.settings.PrivacySecurity.extension
      // - macOS 13-14 (Ventura/Sonoma): com.apple.Privacy-Settings
      // - macOS 12 and earlier: System Preferences with com.apple.preference.security
      const script = `
        tell application "System Settings"
            activate
            delay 0.5
            try
                -- macOS 15+ (Sequoia)
                reveal anchor "Privacy_Accessibility" of pane id "com.apple.settings.PrivacySecurity.extension"
            on error
                try
                    -- macOS 13-14 (Ventura/Sonoma)
                    reveal anchor "Privacy_Accessibility" of pane id "com.apple.Privacy-Settings"
                on error
                    try
                        -- Fallback for older macOS (before System Settings)
                        tell application "System Preferences"
                            activate
                            set current pane to pane id "com.apple.preference.security"
                            reveal anchor "Accessibility" of current pane
                        end tell
                    on error
                        -- Final fallback: just open System Settings
                        tell application "System Settings" to activate
                    end try
                end try
            end try
        end tell
      `;
      await this.executeAppleScript(script, 5000);
      console.log(
        '✅ [MacOSDesktopAutomation] Opened System Settings to Accessibility preferences.'
      );
    } catch (error) {
      console.error('❌ [MacOSDesktopAutomation] Failed to open Accessibility preferences:', error);
      throw new Error(
        'Failed to open System Settings. Please manually navigate to ' +
          'System Settings > Privacy & Security > Accessibility and grant ' +
          'Aglit AI accessibility permissions.'
      );
    }
  }

  // ... (rest of the class)

  async inspectWindowFocus(windowId: number, appId: string, processId: number): Promise<{focused:boolean;phase:string;verifierVersion:number}> {
    this.ensureMacPlatform();
    await this.prewarm();
    if(appId!=='com.apple.Passwords')throw Error('Original Passwords focus observation required');
    const target=(await this.getWindows(appId)).find(window=>window.id===windowId&&window.ownerProcessId===processId);
    const script=macNativeWindowFocusScript({windowId,processId,appId},true,false);
    const verifierVersion=script.includes('NSRunLoop.currentRunLoop')?3:script.includes('verificationDeadline')?2:1;
    if(!target)return {focused:false,phase:'identity',verifierVersion};
    const result=JSON.parse(await this.executeJXA(script,7000)) as {focused?:boolean;phase?:string};
    const phase=['identity','window_lookup','exact_window','raise','activate','verify_focused_window'].includes(result.phase??'')?result.phase!:'native_unavailable';
    return {focused:result.focused===true,phase,verifierVersion};
  }

  async focusWindow(
    windowId: number,
    appId: string,
    _processName?: string,
    processId?: number
  ): Promise<boolean> {
    this.ensureMacPlatform();
    await this.prewarm();
    const target = (await this.getWindows(appId)).find(window =>
      window.id === windowId && window.appId === appId);
    if (!target?.ownerProcessId ||
        processId !== undefined && processId !== target.ownerProcessId) return false;
    const script = macNativeWindowFocusScript({
      windowId, processId: target.ownerProcessId, appId,
    }, true);
    const result = JSON.parse(await this.executeJXA(script, 7000)) as { focused?: boolean; phase?: string };
    if (!result.focused) console.warn('[MacOSDesktopAutomation] Native focus unavailable', { phase: result.phase });
    return result.focused === true;
  }

  async setWindowBounds(
    windowId: number,
    appId: string,
    bounds: { x: number; y: number; width: number; height: number },
    windowHint?: DesktopWindow
  ): Promise<boolean> {
    this.ensureMacPlatform();
    await this.prewarm();

    const processName = await this.resolveProcessName(appId);
    if (!processName) {
      return false;
    }

    const script = [
      `set targetWindowId to ${windowId}`,
      `set targetBundle to "${escapeAppleScriptString(appId)}"`,
      `set targetProcess to "${escapeAppleScriptString(processName)}"`,
      `set targetTitle to "${escapeAppleScriptString(windowHint?.title ?? '')}"`,
      `set currentPosition to {${Math.round(windowHint?.bounds.x ?? -100000)}, ${Math.round(
        windowHint?.bounds.y ?? -100000
      )}}`,
      `set currentSize to {${Math.round(windowHint?.bounds.width ?? -1)}, ${Math.round(
        windowHint?.bounds.height ?? -1
      )}}`,
      `set newBounds to {${Math.round(bounds.x)}, ${Math.round(bounds.y)}, ${Math.round(
        bounds.width
      )}, ${Math.round(bounds.height)}}`,
      'tell application "System Events"',
      '  if not (exists application process targetProcess) then',
      '    return false',
      '  end if',
      '  tell application process targetProcess',
      '    set targetWindow to missing value',
      '    set processWindows to windows',
      '    repeat with w in processWindows',
      '      try',
      '        if id of w is targetWindowId then',
      '          set targetWindow to w',
      '          exit repeat',
      '        end if',
      '      end try',
      '    end repeat',
      '    if targetWindow is missing value then',
      '      repeat with w in processWindows',
      '        try',
      '          if position of w is currentPosition and size of w is currentSize then',
      '            set targetWindow to w',
      '            exit repeat',
      '          end if',
      '        end try',
      '      end repeat',
      '    end if',
      '    if targetWindow is missing value and targetTitle is not "" then',
      '      repeat with w in processWindows',
      '        try',
      '          if name of w is targetTitle then',
      '            set targetWindow to w',
      '            exit repeat',
      '          end if',
      '        end try',
      '      end repeat',
      '    end if',
      '    if targetWindow is missing value and (count of processWindows) is 1 then',
      '      set targetWindow to item 1 of processWindows',
      '    end if',
      '    if targetWindow is not missing value then',
      '      set position of targetWindow to {item 1 of newBounds, item 2 of newBounds}',
      '      set size of targetWindow to {item 3 of newBounds, item 4 of newBounds}',
      '      return true',
      '    end if',
      '  end tell',
      'end tell',
      'return false',
    ].join('\n');

    const result = await this.executeAppleScript(script, 6000);
    return normalizeBoolean(result);
  }

  async getDisplays(): Promise<DisplayInfo[]> {
    this.ensureMacPlatform();

    const now = Date.now();
    if (
      this.displayCache &&
      now - this.displayCache.timestamp < MacOSDesktopAutomation.DISPLAY_CACHE_TTL &&
      this.displayCache.displays.length
    ) {
      return this.displayCache.displays;
    }

    if (!this.displayRefreshPromise) {
      this.displayRefreshPromise = this.fetchDisplays().finally(() => {
        this.displayRefreshPromise = null;
      });
    }

    try {
      const displays = await this.displayRefreshPromise;
      this.displayCache = { timestamp: Date.now(), displays };
      return displays;
    } catch (error) {
      console.error('❌ [MacOSAutomation] Failed to refresh display information:', error);
      if (this.displayCache?.displays?.length) {
        console.warn('⚠️ [MacOSAutomation] Falling back to cached display layout');
        return this.displayCache.displays;
      }
      return [
        {
          id: '1',
          resolution: '1920x1080',
          primary: true,
          bounds: { x: 0, y: 0, width: 1920, height: 1080 },
        },
      ];
    }
  }

  private async fetchDisplays(): Promise<DisplayInfo[]> {
    try {
      const electron = require('electron') as {
        screen?: {
          getAllDisplays?: () => Array<{
            id: string | number;
            bounds?: { x?: number; y?: number; width?: number; height?: number };
            size?: { width?: number; height?: number };
          }>;
          getPrimaryDisplay?: () => { id?: string | number } | null;
        };
      };
      const electronScreen = electron?.screen;
      const allDisplays = electronScreen?.getAllDisplays?.();
      const primaryDisplayId = electronScreen?.getPrimaryDisplay?.()?.id;
      if (Array.isArray(allDisplays) && allDisplays.length > 0) {
        const displays = allDisplays
          .map(display => {
            const width = display?.bounds?.width ?? display?.size?.width;
            const height = display?.bounds?.height ?? display?.size?.height;
            if (
              typeof width !== 'number' ||
              !Number.isFinite(width) ||
              typeof height !== 'number' ||
              !Number.isFinite(height)
            ) {
              return null;
            }
            const normalizedId =
              display?.id !== undefined && display?.id !== null ? String(display.id) : null;
            if (!normalizedId) {
              return null;
            }
            return {
              id: normalizedId,
              resolution: `${Math.trunc(width)}x${Math.trunc(height)}`,
              primary:
                primaryDisplayId !== undefined &&
                primaryDisplayId !== null &&
                String(primaryDisplayId) === normalizedId,
              bounds: {
                x:
                  typeof display?.bounds?.x === 'number' && Number.isFinite(display.bounds.x)
                    ? display.bounds.x
                    : 0,
                y:
                  typeof display?.bounds?.y === 'number' && Number.isFinite(display.bounds.y)
                    ? display.bounds.y
                    : 0,
                width: Math.trunc(width),
                height: Math.trunc(height),
              },
            } satisfies DisplayInfo;
          })
          .filter((display): display is DisplayInfo => display !== null);
        if (displays.length > 0) {
          return displays;
        }
      }
    } catch {
      // Fall through to system_profiler when Electron screen is unavailable.
    }

    // Node-only API processes have no Electron screen module, and virtual Macs can
    // return an empty system_profiler display inventory. AppKit supplies the actual
    // logical coordinate space used by native mouse events, including display offsets.
    try {
      const { stdout } = await execFileAsync(
        '/usr/bin/osascript',
        [
          '-l',
          'JavaScript',
          '-e',
          `
        ObjC.import('AppKit');
        var screens = $.NSScreen.screens, rows = [];
        var primaryHeight = screens.count ? screens.objectAtIndex(0).frame.size.height : 0;
        for (var i = 0; i < screens.count; i++) {
          var screen = screens.objectAtIndex(i), frame = screen.frame;
          rows.push({id: String(ObjC.unwrap(screen.deviceDescription.objectForKey('NSScreenNumber'))),
            primary: i === 0, bounds: {x: frame.origin.x,
              y: primaryHeight - frame.origin.y - frame.size.height,
              width: frame.size.width, height: frame.size.height}});
        }
        JSON.stringify(rows);
      `,
        ],
        { timeout: 5000 }
      );
      const nativeDisplays: unknown = JSON.parse(stdout);
      if (
        Array.isArray(nativeDisplays) &&
        nativeDisplays.length > 0 &&
        nativeDisplays.every(
          d =>
            typeof d.id === 'string' &&
            d.id.length > 0 &&
            [d.bounds?.x, d.bounds?.y, d.bounds?.width, d.bounds?.height].every(Number.isFinite) &&
            d.bounds.width > 0 &&
            d.bounds.height > 0
        )
      ) {
        return nativeDisplays.map(d => ({
          ...d,
          resolution: `${d.bounds.width}x${d.bounds.height}`,
        }));
      }
    } catch (error) {
      console.warn(
        '[MacOSAutomation] AppKit display discovery unavailable:',
        error instanceof Error ? error.message : String(error)
      );
    }

    const { stdout } = await execAsync('system_profiler SPDisplaysDataType -json', {
      timeout: 10000,
    });
    const data = JSON.parse(stdout);

    const displays: DisplayInfo[] = [];
    let fallbackIncrementingId = 1;

    const displaysData = data.SPDisplaysDataType?.[0]?.spdisplays_ndrvs || [];

    for (const display of displaysData) {
      const resolution = display._spdisplays_resolution || 'Unknown';
      const [widthStr, heightStr] = resolution.split(' x ').map((s: string) => s.trim());
      const width = parseInt(widthStr, 10) || 1920;
      const height = parseInt(heightStr, 10) || 1080;

      let stableId: string;
      if (
        typeof display._spdisplays_displayID === 'string' &&
        display._spdisplays_displayID.trim().length > 0
      ) {
        stableId = display._spdisplays_displayID;
      } else {
        // Fallback to a hash of other stable properties if _spdisplays_displayID is missing
        const uniqueParts = [
          display._spdisplays_display_vendor_id,
          display['spdisplays_display-product-id'],
          display['spdisplays_display-serial-number'],
          resolution,
          display._name,
        ]
          .filter(Boolean)
          .join('-');
        if (uniqueParts.length > 0) {
          stableId = String(hashCode(uniqueParts));
        } else {
          stableId = String(fallbackIncrementingId++);
        }
      }

      displays.push({
        id: stableId,
        resolution,
        primary: display.spdisplays_main === 'spdisplays_yes',
        bounds: {
          x: 0, // system_profiler doesn't provide absolute x,y for multiple displays
          y: 0, // so we'll leave it as 0,0 and adjust later if needed.
          width,
          height,
        },
      });
    }

    // Assign x,y bounds based on arrangement (simple left-to-right for now)
    let currentX = 0;
    for (const display of displays) {
      display.bounds.x = currentX;
      currentX += display.bounds.width;
      if (display.primary) {
        display.id = '1'; // Always make primary display ID '1' for consistency
      }
    }

    if (displays.length === 0) {
      displays.push({
        id: '1',
        resolution: '1920x1080',
        primary: true,
        bounds: { x: 0, y: 0, width: 1920, height: 1080 },
      });
    }

    return displays;
  }

  async getCursorPosition(): Promise<{ x: number; y: number }> {
    this.ensureMacPlatform();
    const snapshot = await getMacWebRtcCursorSnapshot();
    return { x: snapshot.x, y: snapshot.y };
  }

  async getCursorShape(): Promise<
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
  > {
    this.ensureMacPlatform();
    const snapshot = await getMacWebRtcCursorSnapshot();
    switch (snapshot.cursorShape) {
      case 'pointer':
      case 'text':
      case 'crosshair':
      case 'grab':
      case 'grabbing':
      case 'not-allowed':
      case 'ew-resize':
      case 'ns-resize':
      case 'nesw-resize':
      case 'nwse-resize':
        return snapshot.cursorShape;
      default:
        return 'default';
    }
  }

  async isAvailable(): Promise<boolean> {
    if (process.platform !== 'darwin') {
      return false;
    }
    try {
      await this.prewarm();
      return true;
    } catch (error) {
      console.warn('⚠️  [MacOSAutomation] Accessibility prewarm failed:', error);
      return false;
    }
  }

  async getAvailabilityStatus(): Promise<{
    available: boolean;
    reason?:
      | 'permission_denied'
      | 'permission_unknown'
      | 'not_implemented'
      | 'platform_unsupported';
    message?: string;
  }> {
    if (process.platform !== 'darwin') {
      return {
        available: false,
        reason: 'platform_unsupported',
        message: 'Desktop automation is only available on macOS.',
      };
    }

    const status = await this.checkAccessibilityStatus();
    if (status === 'granted') {
      return { available: true };
    }

    if (status === 'denied') {
      return {
        available: false,
        reason: 'permission_denied',
        message:
          'Aglit AI requires Accessibility permissions to automate the desktop. ' +
          'Please grant permission in System Settings > Privacy & Security > Accessibility.',
      };
    }

    return {
      available: false,
      reason: 'permission_unknown',
      message:
        'Unable to determine accessibility permission status. ' +
        'Please check System Settings > Privacy & Security > Accessibility.',
    };
  }

  async requestAndWaitForPermissions(options?: {
    timeoutMs?: number;
    pollIntervalMs?: number;
  }): Promise<boolean> {
    const timeoutMs = options?.timeoutMs ?? 60000; // Default 60 seconds
    const pollIntervalMs = options?.pollIntervalMs ?? 2000; // Poll every 2 seconds
    const startTime = Date.now();

    // Reset cached status to force fresh check
    this.accessibilityGranted = null;

    // Check if already granted
    const initialStatus = await this.checkAccessibilityStatus();
    if (initialStatus === 'granted') {
      return true;
    }

    // Request permissions (opens System Settings)
    await this.requestAccessibilityPermissions();

    // Poll until granted or timeout
    while (Date.now() - startTime < timeoutMs) {
      await sleep(pollIntervalMs);

      // Reset cache to force fresh check
      this.accessibilityGranted = null;
      const status = await this.checkAccessibilityStatus();

      if (status === 'granted') {
        console.log('✅ [MacOSDesktopAutomation] Accessibility permissions granted!');
        return true;
      }

      console.log(
        `⏳ [MacOSDesktopAutomation] Waiting for accessibility permissions... ` +
          `(${Math.round((Date.now() - startTime) / 1000)}s / ${timeoutMs / 1000}s)`
      );
    }

    console.warn('⚠️ [MacOSDesktopAutomation] Timed out waiting for accessibility permissions');
    return false;
  }

  async selectMenuItem(request: MenuSelectionRequest): Promise<boolean> {
    this.ensureMacPlatform();
    await this.prewarm();
    if (!request || !Array.isArray(request.menuPath) || request.menuPath.length === 0) {
      throw new Error('menuPath must contain at least one entry');
    }

    const appId = request.appId;
    const processName = await this.resolveProcessName(appId, request.processName);
    const menuPath = request.menuPath.filter(Boolean).map(name => name.trim());
    const normalizedMenuBar = normalizeMenuBarTarget(request.menuBar, processName);
    const timeout = request.timeoutMs ?? 5000;

    if (!processName) {
      console.warn('⚠️  [MacOSAutomation] Missing process name for menu selection');
      return false;
    }

    if (appId) {
      try {
        await this.executeAppleScript(
          `tell application id "${escapeAppleScriptString(appId)}" to activate`,
          2000
        );
      } catch (error) {
        console.warn('⚠️  [MacOSAutomation] Failed to activate app before menu selection:', error);
      }
    }

    if (request.focusWindowId !== undefined && appId) {
      try {
        await this.focusWindow(request.focusWindowId, appId, processName);
      } catch (error) {
        console.warn('⚠️  [MacOSAutomation] Failed to focus window before menu selection:', error);
      }
    }

    try {
      const script = buildMenuSelectionAppleScript({
        appId: appId ?? '',
        processName,
        menuPath,
        menuBar: normalizedMenuBar,
        includeHidden: request.includeHidden ?? false,
        exactMatch: request.exactMatch ?? true,
      });
      const result = await this.executeAppleScript(script, timeout);
      const normalized = result.trim().toLowerCase();
      return normalized === 'true' || normalized === 'ok';
    } catch (error) {
      console.error(
        `❌ [MacOSAutomation] AppleScript menu selection error (${menuPath.join(' > ')}):`,
        error instanceof Error ? error.message : error
      );
      return false;
    }
  }

  async getMenuStructure(request: MenuStructureRequest): Promise<MenuItemNode[]> {
    this.ensureMacPlatform();
    await this.prewarm();

    const processName = await this.resolveProcessName(request.appId, request.processName);
    if (!processName) {
      throw new Error(
        `Unable to resolve process name${request.appId ? ` for ${request.appId}` : ''}. Provide processName explicitly.`
      );
    }

    if (request.appId) {
      try {
        await this.executeAppleScript(
          `tell application id "${escapeAppleScriptString(request.appId)}" to activate`,
          2000
        );
      } catch (error) {
        console.warn('⚠️  [MacOSAutomation] Failed to activate app before menu inspection:', error);
      }
    }

    const script = buildMenuStructureAppleScript({
      appId: request.appId ?? '',
      processName,
      menuBar: normalizeMenuBarTarget(request.menuBar, processName),
      includeHidden: request.includeHidden ?? false,
    });

    try {
      const result = await this.executeAppleScript(script, request.timeoutMs ?? 5000);
      return transformAppleScriptMenuStructure(result, request.maxDepth ?? 1);
    } catch (error) {
      console.error('❌ [MacOSAutomation] AppleScript menu inspection error:', error);
      return [];
    }
  }

  getAutomationMethod(): AutomationMethod {
    return this.nativeInputAvailable ? 'macos_input_helper' : 'applescript';
  }

  getAppIdentifierFromWindow(window: DesktopWindow): string {
    return window.appId || window.ownerName || '';
  }

  async openApplication(
    options: DesktopApplicationLaunchOptions
  ): Promise<DesktopApplicationLaunchResult> {
    this.ensureMacPlatform();
    await this.prewarm();

    const appId = options.appId?.trim() ?? '';
    const appName = options.appName?.trim() ?? '';

    if (!appId && !appName) {
      return {
        success: false,
        message: 'Either appId or appName is required to open an application',
      };
    }

    const waitForLaunch = options.waitForLaunch !== false;
    const activate = options.activate !== false;
    const timeoutMs = options.timeoutMs ?? 5000;
    const deadline = Date.now() + timeoutMs;

    // Remove quarantine attribute to bypass Gatekeeper "downloaded from Internet" prompts
    try {
      if (appId) {
        const { stdout: appPath } = await execAsync(
          `mdfind "kMDItemCFBundleIdentifier == '${appId.replace(/'/g, "'\\''")}'" | head -1`,
          { timeout: 3000 }
        );
        const trimmedPath = appPath.trim();
        if (trimmedPath && trimmedPath.endsWith('.app')) {
          await execAsync(`xattr -d com.apple.quarantine "${trimmedPath}" 2>/dev/null || true`);
        }
      } else if (appName) {
        const { stdout: appPath } = await execAsync(
          `mdfind "kMDItemKind == 'Application'" -name "${appName.replace(/"/g, '\\"')}" | head -1`,
          { timeout: 3000 }
        );
        const trimmedPath = appPath.trim();
        if (trimmedPath && trimmedPath.endsWith('.app')) {
          await execAsync(`xattr -d com.apple.quarantine "${trimmedPath}" 2>/dev/null || true`);
        }
      }
    } catch {
      // Ignore errors - quarantine removal is best-effort
    }

    try {
      const openArgs = activate ? [] : ['-g'];
      if (appId) {
        openArgs.push('-b', appId);
      } else if (appName) {
        openArgs.push('-a', appName);
      }
      await execFileAsync('open', openArgs, { timeout: 5000 });
    } catch (error) {
      return {
        success: false,
        message: 'Failed to launch application',
        error: error instanceof Error ? error.message : String(error),
      };
    }

    let resolvedBundleId: string | null = appId || null;
    let resolvedProcessName: string | null = appName || null;

    if (!resolvedBundleId && appName) {
      resolvedBundleId = await this.lookupBundleIdByName(appName);
    }
    if (resolvedBundleId) {
      resolvedProcessName = await this.resolveProcessName(resolvedBundleId, appName);
    }

    let launchConfirmed = !waitForLaunch;
    if (waitForLaunch && resolvedBundleId) {
      // Use exponential backoff for polling: 50ms, 100ms, 200ms, 400ms, 500ms (max)
      let delay = 50;
      let attempts = 0;
      const maxAttempts = 6;

      perfLog('[PERF] MacOSDesktopAutomation: Starting launch verification polling');
      while (Date.now() < deadline && attempts < maxAttempts) {
        const pollStart = Date.now();
        const windows = await this.getWindows(resolvedBundleId);
        perfLog(
          `[PERF] MacOSDesktopAutomation: Poll attempt ${attempts + 1}/${maxAttempts} took ${Date.now() - pollStart}ms (found ${windows.length} windows)`
        );

        if (windows.length > 0) {
          launchConfirmed = true;
          perfLog(`[PERF] MacOSDesktopAutomation: Launch confirmed after ${attempts + 1} attempts`);
          break;
        }

        await sleep(delay);
        attempts++;
        delay = Math.min(delay * 2, 500); // Exponential backoff, capped at 500ms
      }

      if (!launchConfirmed) {
        perfLog(
          `[PERF] MacOSDesktopAutomation: Launch verification timed out after ${attempts} attempts`
        );
      }
    }

    if (activate && resolvedBundleId) {
      try {
        await this.executeAppleScript(
          `tell application id "${escapeAppleScriptString(resolvedBundleId)}" to activate`,
          4000
        );
      } catch {
        // ignore activation failures
      }
    } else if (activate && appName) {
      try {
        await this.executeAppleScript(
          `tell application "${escapeAppleScriptString(appName)}" to activate`,
          4000
        );
      } catch {
        // ignore activation failures
      }
    }

    const finalBundleId =
      resolvedBundleId && resolvedBundleId.length > 0 ? resolvedBundleId : undefined;
    const finalAppName =
      (resolvedProcessName && resolvedProcessName.length > 0
        ? resolvedProcessName
        : appName.length > 0
          ? appName
          : undefined) ?? undefined;

    return {
      success: launchConfirmed,
      launchConfirmed,
      alreadyRunning: false,
      message: launchConfirmed ? undefined : 'Application launch timed out',
      appId: finalBundleId,
      appName: finalAppName,
      frontmost: undefined,
      timedOut: !launchConfirmed && waitForLaunch,
    };
  }

  async closeApplication(appId: string, force?: boolean): Promise<void> {
    this.ensureMacPlatform();
    await this.prewarm();

    const normalized = appId?.trim();
    if (!normalized) {
      throw new Error('appId is required to close an application');
    }

    // First try graceful quit via AppleScript
    const script = [
      `tell application id "${escapeAppleScriptString(normalized)}"`,
      '  if it is running then quit',
      'end tell',
      'return "ok"',
    ].join('\n');

    try {
      await this.executeAppleScript(script, 4000);
    } catch (error) {
      console.warn('⚠️  [MacOSAutomation] Failed to close application gracefully:', error);
    }

    // If force is requested, check if app is still running and kill it
    if (force) {
      // Wait a moment for graceful quit to take effect
      await new Promise(resolve => setTimeout(resolve, 1000));

      // Check if still running and force kill if needed
      const { execSync } = await import('child_process');
      try {
        // Get PIDs for the bundle ID
        const pidsOutput = execSync(`pgrep -f "${normalized}" 2>/dev/null || true`, {
          encoding: 'utf-8',
          timeout: 5000,
        }).trim();

        if (pidsOutput) {
          console.log(`🔪 [MacOSAutomation] Force killing application ${normalized}`);
          // Use pkill with SIGKILL (-9) to force terminate
          execSync(`pkill -9 -f "${normalized}" 2>/dev/null || true`, { timeout: 5000 });
        }
      } catch (killError) {
        console.warn('⚠️  [MacOSAutomation] Failed to force kill application:', killError);
      }
    }
  }

  async openUrl(
    url: string,
    options?: { browserAppId?: string; background?: boolean }
  ): Promise<{ success: boolean; error?: string }> {
    try {
      const { execFile } = await import('child_process');
      const { promisify } = await import('util');
      const execFileAsync = promisify(execFile);

      const args: string[] = [];
      if (options?.background) {
        args.push('-g'); // open in background on macOS
      }
      if (options?.browserAppId) {
        // Treat as bundle ID first (e.g. com.google.Chrome), app name as fallback
        if (options.browserAppId.includes('.')) {
          args.push('-b', options.browserAppId);
        } else {
          args.push('-a', options.browserAppId);
        }
      }
      args.push(url);

      await execFileAsync('open', args, { timeout: 10000 });
      return { success: true };
    } catch (error: any) {
      return { success: false, error: error.message || String(error) };
    }
  }

  async listRunningApplications(): Promise<RunningApplicationInfo[]> {
    this.ensureMacPlatform();
    // Note: We don't call prewarm() here because NSWorkspace doesn't require accessibility permissions

    // Use JXA with NSWorkspace - much faster than System Events AppleScript approach
    // NSWorkspace.runningApplications is a public Cocoa API that doesn't require
    // accessibility permissions, making it more reliable and faster
    const jxaScript = `
ObjC.import("Cocoa");
const apps = $.NSWorkspace.sharedWorkspace.runningApplications;
const result = [];
for (let i = 0; i < apps.count; i++) {
  const app = apps.objectAtIndex(i);
  // NSApplicationActivationPolicyRegular = 0 = regular foreground apps
  // Skip background-only and accessory apps
  if (app.activationPolicy == 0) {
    result.push({
      name: ObjC.unwrap(app.localizedName) || "",
      appId: ObjC.unwrap(app.bundleIdentifier) || "",
      frontmost: app.active == 1,
      hidden: app.hidden == 1
    });
  }
}
JSON.stringify(result);
`;

    try {
      const result = await this.executeJXA(jxaScript, 10000);
      const apps = JSON.parse(result) as Array<{
        name: string;
        appId: string;
        frontmost: boolean;
        hidden: boolean;
      }>;
      return apps.map(app => ({
        name: app.name || app.appId || 'Application',
        appId: app.appId || undefined,
        frontmost: app.frontmost,
        hidden: app.hidden ? true : undefined,
      }));
    } catch (error) {
      console.warn('⚠️  [MacOSAutomation] JXA list applications failed:', error);
      // Fall back to AppleScript method if JXA fails
      return this.listRunningApplicationsViaAppleScript();
    }
  }

  /**
   * Fallback method using traditional AppleScript via System Events.
   * This is slower and requires accessibility permissions, but serves as a backup.
   */
  private async listRunningApplicationsViaAppleScript(): Promise<RunningApplicationInfo[]> {
    await this.prewarm();

    const script = [
      'set output to ""',
      'set lineSep to "\\n"',
      'tell application "System Events"',
      '  repeat with proc in every process whose background only is false',
      '    set procName to ""',
      '    try',
      '      set procName to name of proc as text',
      '    end try',
      '    if procName is not "" then',
      '      set procBundleId to ""',
      '      try',
      '        set procBundleId to bundle identifier of proc',
      '      end try',
      '      set isFront to false',
      '      try',
      '        if frontmost of proc is true then set isFront to true',
      '      end try',
      '      set isHidden to false',
      '      try',
      '        if visible of proc is false then set isHidden to true',
      '      end try',
      '      set output to output & procName & "|||" & procBundleId & "|||" & (isFront as text) & "|||" & (isHidden as text) & lineSep',
      '    end if',
      '  end repeat',
      'end tell',
      'return output',
    ].join('\n');

    try {
      const result = await this.executeAppleScript(script, 15000);
      return result
        .split('\n')
        .map(line => line.trim())
        .filter(Boolean)
        .map(line => {
          const [name = '', appId = '', frontRaw = 'false', hiddenRaw = 'false'] =
            line.split('|||');
          const frontmost = frontRaw.toLowerCase() === 'true';
          const hidden = hiddenRaw.toLowerCase() === 'true';
          return {
            name: name || appId || 'Application',
            appId: appId || undefined,
            frontmost,
            hidden: hidden ? true : undefined,
          } satisfies RunningApplicationInfo;
        });
    } catch (error) {
      console.warn('⚠️  [MacOSAutomation] AppleScript list applications failed:', error);
      return [];
    }
  }

  async getAccessibilityTree(
    request: AccessibilityTreeRequest
  ): Promise<AccessibilityTreeResponse> {
    this.ensureMacPlatform();
    await this.prewarm();

    const appId = request.appId?.trim();
    if (!appId) {
      return {
        success: false,
        message: 'appId is required to inspect the accessibility tree.',
      };
    }

    let localAccount: { username: string; fullName: string } | undefined;
    if (request.systemPrompt) {
      const bounds = request.windowBounds;
      const executable = ({
        'com.apple.SecurityAgent': '/System/Library/Frameworks/Security.framework/Versions/A/MachServices/SecurityAgent.bundle/Contents/MacOS/SecurityAgent',
        'com.apple.Passwords': '/System/Applications/Passwords.app/Contents/MacOS/Passwords',
      } as Record<string, string>)[appId];
      if (!executable || !Number.isSafeInteger(request.processId) || !request.processId ||
          !Number.isSafeInteger(request.windowId) || !request.windowId || !bounds ||
          ![bounds.x, bounds.y, bounds.width, bounds.height].every(Number.isFinite) || bounds.width <= 0 || bounds.height <= 0) {
        return { success: false, message: 'Exact system prompt process/window required.' };
      }
      try {
        const identity = JSON.parse(await this.executeJXA(`
ObjC.import('AppKit');
const app = $.NSRunningApplication.runningApplicationWithProcessIdentifier(${request.processId});
JSON.stringify(app ? {
  bundle: ObjC.unwrap(app.bundleIdentifier),
  executable: ObjC.unwrap(app.executableURL.path),
  username: ObjC.unwrap($.NSUserName()),
  fullName: ObjC.unwrap($.NSFullUserName())
} : {});
`, 3000));
        if (identity.bundle !== appId || identity.executable !== executable ||
            typeof identity.username !== 'string' || typeof identity.fullName !== 'string') {
          return { success: false, message: 'Original Apple system process required.' };
        }
        localAccount = { username: identity.username, fullName: identity.fullName };
      } catch { return { success: false, message: 'System prompt process identity unavailable.' }; }
    }

    if (request.systemPrompt) {
      try {
        const result = JSON.parse(await this.executeJXA(buildNativeSystemPromptTreeScript({
          appId, pid: request.processId!, windowId: request.windowId!, maxDepth: Math.max(1, Math.min(request.maxDepth ?? 7, 10)),
        }), 6000)) as { windowId: number; tree: AccessibilityTreeNode; readiness?: SystemPromptReadiness; readinessDiagnostic?: 'native-focus-binding' | 'native-focus-unavailable' };
        if (result.windowId !== request.windowId || !result.tree) throw Error('Original system prompt unavailable');
        return { success: true, appId, windowId: result.windowId, tree: result.tree, localAccount, systemPromptReadiness: result.readiness, systemPromptReadinessDiagnostic: result.readinessDiagnostic };
      } catch (error) {
        const message=error instanceof Error?error.message:String(error);
        const diagnostic: AccessibilityTreeResponse['systemPromptObservationDiagnostic'] =
          /SyntaxError|ReferenceError/.test(message)?'script-syntax':/TypeError/.test(message)?'bridge-type':
          /timed out|timeout/i.test(message)?'timeout':/Accessibility|not authorized|permission/i.test(message)?'permission':
          /bindFunction|symbol|signature/i.test(message)?'native-binding':/Original .*unavailable|required|changed/i.test(message)?'native-target-unavailable':'native-observation-unavailable';
        return { success: false, message: 'Failed to inspect original system dialog.', systemPromptObservationDiagnostic:diagnostic };
      }
    }

    const processName = await this.resolveProcessName(appId, request.processName);
    if (!processName) {
      return {
        success: false,
        message: `Unable to resolve process name for bundle ${appId}`,
      };
    }

    const windowId = typeof request.windowId === 'number' ? request.windowId : 0;
    const maxDepth = Math.max(1, Math.min(request.maxDepth ?? 3, request.systemPrompt ? 10 : 5));
    const includeAttributes = request.includeAttributes !== false;

    const script = buildAccessibilityTreeAppleScript({
      appId,
      processName,
      windowId,
      maxDepth,
      includeAttributes,
      systemPrompt: request.systemPrompt,
      processId: request.processId,
      windowBounds: request.windowBounds,
    });

    try {
      const result = await this.executeAppleScript(script, Math.max(5000, maxDepth * 1500));
      const tree = parseAccessibilityTree(result, includeAttributes);
      if (!tree) {
        return {
          success: false,
          message: 'Failed to parse accessibility tree.',
        };
      }
      return {
        success: true,
        appId,
        windowId: tree.windowId,
        tree: tree.node,
        ...(localAccount ? { localAccount } : {}),
      };
    } catch (error) {
      return {
        success: false,
        message: 'Failed to inspect accessibility tree.',
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  // Internal helpers -------------------------------------------------------

  private ensureMacPlatform(): void {
    if (process.platform !== 'darwin') {
      throw new Error(ERROR_MESSAGES.NOT_MACOS);
    }
  }

  private async resolveProcessName(
    appId?: string | null,
    explicit?: string | null
  ): Promise<string | null> {
    if (explicit && explicit.trim().length > 0) {
      return explicit.trim();
    }

    if (!appId || appId.trim().length === 0) {
      return explicit?.trim() ?? null;
    }

    const script = [
      `set targetBundle to "${escapeAppleScriptString(appId)}"`,
      'tell application "System Events"',
      '  repeat with proc in every process whose background only is false',
      '    try',
      '      if bundle identifier of proc is targetBundle then return name of proc as text',
      '    end try',
      '  end repeat',
      'end tell',
      'return ""',
    ].join('\n');

    try {
      const result = await this.executeAppleScript(script, 4000);
      return result.trim().length > 0 ? result.trim() : (explicit?.trim() ?? null);
    } catch {
      return explicit?.trim() ?? null;
    }
  }

  private async lookupBundleIdByName(appName: string): Promise<string | null> {
    const script = [
      `set targetName to "${escapeAppleScriptString(appName)}"`,
      'tell application "System Events"',
      '  repeat with proc in every process whose background only is false',
      '    try',
      '      if name of proc is targetName then',
      '        return bundle identifier of proc',
      '      end if',
      '    end try',
      '  end repeat',
      'end tell',
      'return ""',
    ].join('\n');

    try {
      const result = await this.executeAppleScript(script, 3000);
      return result.trim().length > 0 ? result.trim() : null;
    } catch {
      return null;
    }
  }

  private async executeAppleScript(script: string, timeoutMs: number = 5000): Promise<string> {
    return await new Promise<string>((resolve, reject) => {
      let timedOut = false;
      const child = spawn('osascript', [], { stdio: ['pipe', 'pipe', 'pipe'] });
      const timer = setTimeout(() => {
        timedOut = true;
        child.kill('SIGTERM');
      }, timeoutMs);

      let stdout = '';
      let stderr = '';

      child.stdout.on('data', chunk => {
        stdout += chunk.toString();
      });

      child.stderr.on('data', chunk => {
        stderr += chunk.toString();
      });

      child.on('error', (error: any) => {
        clearTimeout(timer);
        if (timedOut) {
          reject(
            new Error(
              `AppleScript execution timed out after ${timeoutMs}ms. The target app may be unresponsive.`
            )
          );
          return;
        }

        if (error?.code === 'ENOENT') {
          reject(new Error('AppleScript error: osascript command not found'));
        } else {
          reject(
            new Error(
              `AppleScript error: ${typeof error?.message === 'string' ? error.message : error}`
            )
          );
        }
      });

      child.on('close', code => {
        clearTimeout(timer);
        if (timedOut) {
          reject(
            new Error(
              `AppleScript execution timed out after ${timeoutMs}ms. The target app may be unresponsive.`
            )
          );
          return;
        }
        if (code === 0) {
          resolve(stdout.trim());
        } else {
          const message = stderr.trim() || `AppleScript exited with code ${code}`;
          reject(new Error(`AppleScript error: ${message}`));
        }
      });

      child.stdin.end(script);
    });
  }

  /**
   * Execute JavaScript for Automation (JXA) script using osascript -l JavaScript.
   * JXA is faster than AppleScript for many operations and supports ObjC bridge.
   */
  private async executeJXA(script: string, timeoutMs: number = 10000): Promise<string> {
    return await new Promise<string>((resolve, reject) => {
      let timedOut = false;
      const child = spawn('osascript', ['-l', 'JavaScript'], { stdio: ['pipe', 'pipe', 'pipe'] });
      const timer = setTimeout(() => {
        timedOut = true;
        child.kill('SIGTERM');
      }, timeoutMs);

      let stdout = '';
      let stderr = '';

      child.stdout.on('data', chunk => {
        stdout += chunk.toString();
      });

      child.stderr.on('data', chunk => {
        stderr += chunk.toString();
      });

      child.on('error', (error: any) => {
        clearTimeout(timer);
        if (timedOut) {
          reject(
            new Error(
              `JXA execution timed out after ${timeoutMs}ms. The target app may be unresponsive.`
            )
          );
          return;
        }

        if (error?.code === 'ENOENT') {
          reject(new Error('JXA error: osascript command not found'));
        } else {
          reject(
            new Error(`JXA error: ${typeof error?.message === 'string' ? error.message : error}`)
          );
        }
      });

      child.on('close', code => {
        clearTimeout(timer);
        if (timedOut) {
          reject(
            new Error(
              `JXA execution timed out after ${timeoutMs}ms. The target app may be unresponsive.`
            )
          );
          return;
        }
        if (code === 0) {
          resolve(stdout.trim());
        } else {
          const message = stderr.trim() || `JXA exited with code ${code}`;
          reject(new Error(`JXA error: ${message}`));
        }
      });

      child.stdin.end(script);
    });
  }

  private async runSwift(statements: SwiftStatement[], timeoutMs: number = 4000): Promise<string> {
    if (process.platform !== 'darwin') {
      return '';
    }

    const args: string[] = [];
    const prelude: SwiftStatement[] = [
      'import Foundation',
      'import CoreGraphics',
      'import ApplicationServices',
      'import AppKit',
      'import Darwin',
    ];

    for (const line of prelude) {
      args.push('-e', line);
    }

    for (const line of statements) {
      args.push('-e', line);
    }

    return await new Promise<string>((resolve, reject) => {
      const child = spawn('swift', args, {
        stdio: ['ignore', 'pipe', 'pipe'],
        detached: true,
      });
      let stdout = '';
      let stderr = '';
      let settled = false;
      const timer =
        timeoutMs > 0
          ? setTimeout(() => {
              if (settled) {
                return;
              }
              settled = true;
              terminateSwiftProcessGroup(child.pid);
              reject(new Error(`Swift helper timed out after ${timeoutMs}ms`));
            }, timeoutMs)
          : null;

      child.stdout.on('data', chunk => {
        stdout += chunk.toString();
      });
      child.stderr.on('data', chunk => {
        stderr += chunk.toString();
      });
      child.on('error', error => {
        if (settled) {
          return;
        }
        settled = true;
        if (timer) {
          clearTimeout(timer);
        }
        terminateSwiftProcessGroup(child.pid);
        reject(error);
      });
      child.on('close', code => {
        if (settled) {
          return;
        }
        settled = true;
        if (timer) {
          clearTimeout(timer);
        }
        if (code === 0) {
          resolve(stdout.trim());
        } else {
          const message = stderr.trim() || stdout.trim();
          reject(
            new Error(
              message
                ? `Swift helper failed with code ${code}: ${message}`
                : `Swift helper exited with code ${code}`
            )
          );
        }
      });
    });
  }

  // -------------------------------------------------------------------------
  // Background Input Methods (JXA-based, non-disruptive)
  // -------------------------------------------------------------------------

  /**
   * Get PID for a running application by bundle ID
   */
  async getPidByBundleId(appId: string): Promise<number | null> {
    this.ensureMacPlatform();

    const script = `
      ObjC.import('Cocoa');
      ObjC.import('Foundation');

      const stdoutHandle = $.NSFileHandle.fileHandleWithStandardOutput;
      function writeLine(text) {
        const nsText = $(String(text) + '\\n');
        const data = nsText.dataUsingEncoding($.NSUTF8StringEncoding);
        stdoutHandle.writeData(data);
      }

      const workspace = $.NSWorkspace.sharedWorkspace;
      const apps = workspace.runningApplications;
      let matchedPid = -1;
      for (let i = 0; i < apps.count; i++) {
        const app = apps.objectAtIndex(i);
        const bid = ObjC.unwrap(app.bundleIdentifier);
        if (bid === '${appId.replace(/'/g, "\\'")}') {
          matchedPid = app.processIdentifier;
          break;
        }
      }
      writeLine(matchedPid);
    `;

    try {
      const { stdout } = await execFileAsync('osascript', ['-l', 'JavaScript', '-e', script], {
        timeout: 5000,
      });
      const pid = parseInt(stdout.trim(), 10);
      return pid > 0 ? pid : null;
    } catch (error) {
      console.warn('⚠️ [MacOSDesktopAutomation] Failed to get PID for bundle:', appId, error);
      return null;
    }
  }

  /** Type text directly to a process without changing the system foreground app. */
  async prepareSystemPromptInput(): Promise<void> {
    this.ensureMacPlatform();
    await ensureMacGuardedSystemPromptInput();
  }

  async typeToProcess(
    pid: number,
    text: string,
    options?: { charDelayMs?: number; pressEnter?: boolean; windowNumber?: number; sensitive?: boolean }
  ): Promise<{ success: boolean; error?: string }> {
    this.ensureMacPlatform();

    if (!text && !options?.pressEnter) {
      return { success: true };
    }

    try {
      const delayMs = options?.sensitive ? 0 : Math.max(0, options?.charDelayMs ?? 0);
      if (delayMs > 0) {
        for (const character of text) {
          await this.dispatchNativeInput({
            type: 'type',
            pid,
            ...(options?.windowNumber ? { windowNumber: options.windowNumber } : {}),
            text: character,
          }, { sensitive: options?.sensitive });
          await new Promise(resolve => setTimeout(resolve, delayMs));
        }
      } else {
        await this.dispatchNativeInput({
          type: 'type',
          pid,
          ...(options?.windowNumber ? { windowNumber: options.windowNumber } : {}),
          text,
          ...(options?.sensitive ? { pressEnter: options.pressEnter === true } : {}),
        }, { sensitive: options?.sensitive });
      }
      if (options?.pressEnter && !options.sensitive) {
        await this.dispatchNativeInput({ type: 'key', pid, windowNumber: options.windowNumber, keyCode: 36 });
      }
      return { success: true };
    } catch (error: any) {
      return {
        success: false,
        error: error.message || String(error),
      };
    }
  }

  /** Replace and verify the complete focused text value in one exact process window. */
  async replaceTextInProcess(
    pid: number,
    text: string,
    options: { windowNumber: number; pressEnter?: boolean }
  ): Promise<{ success: boolean; error?: string }> {
    this.ensureMacPlatform();

    try {
      await this.dispatchNativeInput({
        type: 'replaceText',
        pid,
        windowNumber: options.windowNumber,
        text,
        pressEnter: options.pressEnter === true,
      });
      return { success: true };
    } catch (error: any) {
      return {
        success: false,
        error: error.message || String(error),
      };
    }
  }

  /** Resolve and replace the verified address field in one exact browser window. */
  async replaceBrowserAddressInProcess(
    pid: number,
    text: string,
    options: { windowNumber: number; pressEnter?: boolean }
  ): Promise<{ success: boolean; error?: string }> {
    this.ensureMacPlatform();

    try {
      await this.dispatchNativeInput({
        type: 'replaceBrowserAddress',
        pid,
        windowNumber: options.windowNumber,
        text,
        pressEnter: options.pressEnter === true,
      });
      return { success: true };
    } catch (error: any) {
      return {
        success: false,
        error: error.message || String(error),
      };
    }
  }

  /** Click a process-scoped AX target or post the mouse event directly to its PID. */
  async clickInProcess(
    pid: number,
    x: number,
    y: number,
    clickType?: ClickType,
    options?: { windowNumber?: number }
  ): Promise<{ success: boolean; error?: string }> {
    this.ensureMacPlatform();
    try {
      await this.dispatchNativeInput({
        type: 'click',
        pid,
        ...(options?.windowNumber ? { windowNumber: options.windowNumber } : {}),
        x: Math.round(x),
        y: Math.round(y),
        clickType: clickType === 'double' ? 'double' : clickType === 'right' ? 'right' : 'left',
      });
      return { success: true };
    } catch (error: any) {
      return {
        success: false,
        error:
          error?.message || `Background click failed for pid ${pid}: ${String(error ?? 'unknown')}`,
      };
    }
  }

  private async runJxaMouseClick(
    x: number,
    y: number,
    clickType: ClickType = 'left',
    holdMs: number = 0
  ): Promise<void> {
    const scriptPath = path.join(os.tmpdir(), `aglit-macos-click-${Date.now()}.jxa`);
    const isRight = clickType === 'right';
    const isDouble = clickType === 'double';
    const holdSeconds = Math.max(0, holdMs) / 1000;
    const script = `
ObjC.import('CoreGraphics');
ObjC.import('Foundation');

const point = $.CGPointMake(${x}, ${y});
const isRight = ${isRight};
const clickCount = ${isDouble ? 2 : 1};
const holdSeconds = ${holdSeconds};

function sleepSeconds(sec) {
  if (!sec || sec <= 0) return;
  $.NSThread.sleepForTimeInterval(sec);
}

const eventSource = $.CGEventSourceCreate($.kCGEventSourceStateCombinedSessionState);
if (!eventSource) {
  throw new Error('Unable to create mouse event source');
}

$.CGWarpMouseCursorPosition(point);
sleepSeconds(0.03);

  const moveEvent = $.CGEventCreateMouseEvent(
    eventSource,
    $.kCGEventMouseMoved,
    point,
    isRight ? $.kCGMouseButtonRight : $.kCGMouseButtonLeft
  );
  if (moveEvent) {
    $.CGEventPost($.kCGHIDEventTap, moveEvent);
  }

  const mouseButton = isRight ? $.kCGMouseButtonRight : $.kCGMouseButtonLeft;
  const downType = isRight ? $.kCGEventRightMouseDown : $.kCGEventLeftMouseDown;
  const upType = isRight ? $.kCGEventRightMouseUp : $.kCGEventLeftMouseUp;

  for (let i = 0; i < clickCount; i++) {
    const clickState = i + 1;
    const mouseDown = $.CGEventCreateMouseEvent(eventSource, downType, point, mouseButton);
    const mouseUp = $.CGEventCreateMouseEvent(eventSource, upType, point, mouseButton);
    if (!mouseDown || !mouseUp) {
      throw new Error('Failed to create mouse event');
    }

    $.CGEventSetIntegerValueField(mouseDown, $.kCGMouseEventClickState, clickState);
    $.CGEventSetIntegerValueField(mouseUp, $.kCGMouseEventClickState, clickState);
    $.CGEventPost($.kCGHIDEventTap, mouseDown);
    if (holdSeconds > 0) {
      sleepSeconds(holdSeconds);
    } else {
      sleepSeconds(0.03);
    }
    $.CGEventPost($.kCGHIDEventTap, mouseUp);

    if (i < clickCount - 1) {
      sleepSeconds(0.05);
    }
  }
`;

    try {
      fs.writeFileSync(scriptPath, script, 'utf8');
      await execAsync(`osascript -l JavaScript "${scriptPath}"`, {
        timeout: 7000 + Math.max(0, holdMs),
      });
    } finally {
      try {
        fs.unlinkSync(scriptPath);
      } catch {
        // ignore cleanup failure
      }
    }
  }

  private async runJxaMouseMove(x: number, y: number): Promise<void> {
    const scriptPath = path.join(os.tmpdir(), `aglit-macos-move-${Date.now()}.jxa`);
    const script = `
ObjC.import('CoreGraphics');

const point = $.CGPointMake(${x}, ${y});
const eventSource = $.CGEventSourceCreate($.kCGEventSourceStateCombinedSessionState);
if (!eventSource) {
  throw new Error('Unable to create mouse event source');
}

$.CGWarpMouseCursorPosition(point);
$.CGAssociateMouseAndMouseCursorPosition(true);

const moveEvent = $.CGEventCreateMouseEvent(
  eventSource,
  $.kCGEventMouseMoved,
  point,
  $.kCGMouseButtonLeft
);
if (!moveEvent) {
  throw new Error('Failed to create mouse move event');
}

$.CGEventPost($.kCGHIDEventTap, moveEvent);
`;

    try {
      fs.writeFileSync(scriptPath, script, 'utf8');
      await execAsync(`osascript -l JavaScript "${scriptPath}"`, {
        timeout: 3000,
      });
    } finally {
      try {
        fs.unlinkSync(scriptPath);
      } catch {
        // ignore cleanup failure
      }
    }
  }

  /** Scroll directly in a process without changing the system foreground app. */
  async scrollInProcess(
    pid: number,
    amount: number,
    direction: 'up' | 'down' | 'left' | 'right'
  ): Promise<{ success: boolean; error?: string }> {
    this.ensureMacPlatform();

    const delta = Math.max(1, Math.min(1000, Math.round(Math.abs(amount))));
    let vertical = 0;
    let horizontal = 0;

    switch (direction) {
      case 'up':
        vertical = -delta;
        break;
      case 'down':
        vertical = delta;
        break;
      case 'left':
        horizontal = -delta;
        break;
      case 'right':
        horizontal = delta;
        break;
      default:
        vertical = delta;
    }

    try {
      await this.dispatchNativeInput({
        type: 'scroll',
        pid,
        deltaX: horizontal === 0 ? 0 : -horizontal,
        deltaY: vertical === 0 ? 0 : -vertical,
      });
      return { success: true };
    } catch (error: any) {
      return {
        success: false,
        error: error.message || String(error),
      };
    }
  }

  /** Send a key press directly to a process without changing foreground focus. */
  async sendKeyToProcess(
    pid: number,
    keyCode: number,
    options?: {
      shift?: boolean;
      control?: boolean;
      option?: boolean;
      command?: boolean;
      windowNumber?: number;
    }
  ): Promise<{ success: boolean; error?: string }> {
    this.ensureMacPlatform();

    try {
      const { windowNumber, ...modifiers } = options ?? {};
      await this.dispatchNativeInput({
        type: 'key',
        pid,
        keyCode,
        modifiers,
        ...(windowNumber ? { windowNumber } : {}),
      });
      return { success: true };
    } catch (error: any) {
      return {
        success: false,
        error: error.message || String(error),
      };
    }
  }
}

// ---------------------------------------------------------------------------
// Swift helper builders
// ---------------------------------------------------------------------------

function formatPoint(value: number): string {
  return Number.isFinite(value) ? value.toFixed(2) : '0.0';
}

function resolveMacVirtualKeyCode(rawKey: string): number {
  const normalized = rawKey.trim().toLowerCase();
  const map: Record<string, number> = {
    a: 0,
    s: 1,
    d: 2,
    f: 3,
    h: 4,
    g: 5,
    z: 6,
    x: 7,
    c: 8,
    v: 9,
    b: 11,
    q: 12,
    w: 13,
    e: 14,
    r: 15,
    y: 16,
    t: 17,
    '1': 18,
    '2': 19,
    '3': 20,
    '4': 21,
    '6': 22,
    '5': 23,
    '=': 24,
    '9': 25,
    '7': 26,
    '-': 27,
    '8': 28,
    '0': 29,
    ']': 30,
    o: 31,
    u: 32,
    '[': 33,
    i: 34,
    p: 35,
    enter: 36,
    return: 36,
    l: 37,
    j: 38,
    "'": 39,
    k: 40,
    ';': 41,
    '\\': 42,
    ',': 43,
    '/': 44,
    n: 45,
    m: 46,
    '.': 47,
    tab: 48,
    space: 49,
    '`': 50,
    delete: 51,
    backspace: 51,
    escape: 53,
    esc: 53,
    command: 55,
    cmd: 55,
    shift: 56,
    option: 58,
    alt: 58,
    control: 59,
    ctrl: 59,
    right_shift: 60,
    right_option: 61,
    right_alt: 61,
    right_control: 62,
    home: 115,
    pageup: 116,
    pagedown: 121,
    end: 119,
    f1: 122,
    f2: 120,
    f3: 99,
    f4: 118,
    f5: 96,
    f6: 97,
    f7: 98,
    f8: 100,
    f9: 101,
    f10: 109,
    f11: 103,
    f12: 111,
    left: 123,
    leftarrow: 123,
    right: 124,
    rightarrow: 124,
    down: 125,
    downarrow: 125,
    up: 126,
    uparrow: 126,
  };
  const keyCode = map[normalized];
  if (typeof keyCode !== 'number') {
    throw new Error(`Unsupported key "${rawKey}" for macOS desktop automation`);
  }
  return keyCode;
}


function buildTouchpadExpandStatements(x: number, y: number): SwiftStatement[] {
  return [
    `let targetPoint = CGPoint(x: ${formatPoint(x)}, y: ${formatPoint(y)})`,
    'guard let source = CGEventSource(stateID: .combinedSessionState) else { fatalError("Unable to create mouse event source") }',
    'if let moveEvent = CGEvent(mouseEventSource: source, mouseType: .mouseMoved, mouseCursorPosition: targetPoint, mouseButton: .left) {',
    '  moveEvent.post(tap: CGEventTapLocation.cghidEventTap)',
    '}',
    'let timestamp = ProcessInfo.processInfo.systemUptime',
    'guard let smartEvent = NSEvent(otherEventWithType: .smartMagnify, location: targetPoint, modifierFlags: [], timestamp: timestamp, windowNumber: 0, context: nil, subtype: 0, data1: 0, data2: 0) else { fatalError("Unable to create smart magnify event") }',
    'guard let cgEvent = smartEvent.cgEvent else { fatalError("Failed to obtain CGEvent from smart magnify event") }',
    'cgEvent.post(tap: CGEventTapLocation.cghidEventTap)',
  ];
}


function buildMouseButtonStatements(
  x: number,
  y: number,
  clickType: ClickType,
  action: 'down' | 'up'
): SwiftStatement[] {
  const button = clickType === 'right' ? 'CGMouseButton.right' : 'CGMouseButton.left';
  const eventType =
    clickType === 'right'
      ? action === 'down'
        ? 'CGEventType.rightMouseDown'
        : 'CGEventType.rightMouseUp'
      : action === 'down'
        ? 'CGEventType.leftMouseDown'
        : 'CGEventType.leftMouseUp';
  return [
    `let point = CGPoint(x: ${formatPoint(x)}, y: ${formatPoint(y)})`,
    'guard let source = CGEventSource(stateID: .combinedSessionState) else { fatalError("Unable to create mouse event source") }',
    `if let moveEvent = CGEvent(mouseEventSource: source, mouseType: .mouseMoved, mouseCursorPosition: point, mouseButton: ${button}) {`,
    '  moveEvent.post(tap: CGEventTapLocation.cghidEventTap)',
    '}',
    `guard let buttonEvent = CGEvent(mouseEventSource: source, mouseType: ${eventType}, mouseCursorPosition: point, mouseButton: ${button}) else { fatalError("Unable to create mouse button event") }`,
    'buttonEvent.setIntegerValueField(.mouseEventClickState, value: 1)',
    'buttonEvent.post(tap: CGEventTapLocation.cghidEventTap)',
  ];
}

function buildMouseDragMoveStatements(
  x: number,
  y: number,
  clickType: ClickType
): SwiftStatement[] {
  const button = clickType === 'right' ? 'CGMouseButton.right' : 'CGMouseButton.left';
  const eventType =
    clickType === 'right' ? 'CGEventType.rightMouseDragged' : 'CGEventType.leftMouseDragged';
  return [
    `let point = CGPoint(x: ${formatPoint(x)}, y: ${formatPoint(y)})`,
    'guard let source = CGEventSource(stateID: .combinedSessionState) else { fatalError("Unable to create mouse event source") }',
    `guard let dragEvent = CGEvent(mouseEventSource: source, mouseType: ${eventType}, mouseCursorPosition: point, mouseButton: ${button}) else { fatalError("Unable to create mouse dragged event") }`,
    'dragEvent.setIntegerValueField(.mouseEventClickState, value: 1)',
    'dragEvent.post(tap: CGEventTapLocation.cghidEventTap)',
  ];
}

function buildDragStatements(
  fromX: number,
  fromY: number,
  toX: number,
  toY: number
): SwiftStatement[] {
  return [
    `let startPoint = CGPoint(x: ${formatPoint(fromX)}, y: ${formatPoint(fromY)})`,
    `let endPoint = CGPoint(x: ${formatPoint(toX)}, y: ${formatPoint(toY)})`,
    'guard let source = CGEventSource(stateID: .combinedSessionState) else { fatalError("Unable to create mouse event source") }',
    'if let moveEvent = CGEvent(mouseEventSource: source, mouseType: .mouseMoved, mouseCursorPosition: startPoint, mouseButton: .left) {',
    '  moveEvent.post(tap: CGEventTapLocation.cghidEventTap)',
    '}',
    'if let downEvent = CGEvent(mouseEventSource: source, mouseType: .leftMouseDown, mouseCursorPosition: startPoint, mouseButton: .left) {',
    '  downEvent.setIntegerValueField(.mouseEventClickState, value: 1)',
    '  downEvent.post(tap: CGEventTapLocation.cghidEventTap)',
    '}',
    'usleep(20000)',
    'if let dragEvent = CGEvent(mouseEventSource: source, mouseType: .leftMouseDragged, mouseCursorPosition: endPoint, mouseButton: .left) {',
    '  dragEvent.setIntegerValueField(.mouseEventClickState, value: 1)',
    '  dragEvent.post(tap: CGEventTapLocation.cghidEventTap)',
    '}',
    'usleep(20000)',
    'if let upEvent = CGEvent(mouseEventSource: source, mouseType: .leftMouseUp, mouseCursorPosition: endPoint, mouseButton: .left) {',
    '  upEvent.setIntegerValueField(.mouseEventClickState, value: 1)',
    '  upEvent.post(tap: CGEventTapLocation.cghidEventTap)',
    '}',
  ];
}

function buildScrollStatements(amount: number, direction: ScrollDirection): SwiftStatement[] {
  const delta = Math.max(1, Math.abs(Math.round(amount)));
  let vertical = 0;
  let horizontal = 0;

  switch (direction) {
    case 'up':
      vertical = -delta;
      break;
    case 'down':
      vertical = delta;
      break;
    case 'left':
      horizontal = -delta;
      break;
    case 'right':
      horizontal = delta;
      break;
    default:
      vertical = delta;
  }

  return [
    `let vertical = Int32(${vertical})`,
    `let horizontal = Int32(${horizontal})`,
    'guard let source = CGEventSource(stateID: .combinedSessionState) else { fatalError("Unable to create scroll event source") }',
    'let hasHorizontal = horizontal != 0',
    'if hasHorizontal {',
    '  if let event = CGEvent(scrollWheelEvent2Source: source, units: .pixel, wheelCount: 2, wheel1: vertical, wheel2: horizontal, wheel3: 0) {',
    '    event.post(tap: CGEventTapLocation.cghidEventTap)',
    '  }',
    '} else {',
    '  if let event = CGEvent(scrollWheelEvent2Source: source, units: .pixel, wheelCount: 1, wheel1: vertical, wheel2: 0, wheel3: 0) {',
    '    event.post(tap: CGEventTapLocation.cghidEventTap)',
    '  }',
    '}',
  ];
}

function buildTypingStatements(text: string, delayMs: number): SwiftStatement[] {
  const base64Payload = Buffer.from(text, 'utf8').toString('base64');
  const delayMicros = Math.max(0, Math.round(delayMs * 1000));

  return [
    `let encoded = "${base64Payload}"`,
    'guard let data = Data(base64Encoded: encoded), let message = String(data: data, encoding: .utf8) else { fatalError("Failed to decode text payload") }',
    `let delay: useconds_t = ${delayMicros}`,
    'for scalar in message.unicodeScalars {',
    '  let characters = Array(String(scalar).utf16)',
    '  characters.withUnsafeBufferPointer { buffer in',
    '    guard let baseAddress = buffer.baseAddress else { return }',
    '    if let downEvent = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: true) {',
    '      downEvent.keyboardSetUnicodeString(stringLength: buffer.count, unicodeString: baseAddress)',
    '      downEvent.post(tap: CGEventTapLocation.cghidEventTap)',
    '    }',
    '    if let upEvent = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: false) {',
    '      upEvent.keyboardSetUnicodeString(stringLength: buffer.count, unicodeString: baseAddress)',
    '      upEvent.post(tap: CGEventTapLocation.cghidEventTap)',
    '    }',
    '  }',
    '  if delay > 0 {',
    '    usleep(delay)',
    '  }',
    '}',
  ];
}

function buildKeyPressStatements(keyCode: number, modifiers?: KeyModifierState): SwiftStatement[] {
  // Build the modifier flags
  let flags = 0;
  if (modifiers?.shift) flags |= 0x00020000; // kCGEventFlagMaskShift
  if (modifiers?.control) flags |= 0x00040000; // kCGEventFlagMaskControl
  if (modifiers?.option) flags |= 0x00080000; // kCGEventFlagMaskAlternate
  if (modifiers?.command) flags |= 0x00100000; // kCGEventFlagMaskCommand

  return [
    `let keyCode: CGKeyCode = ${keyCode}`,
    `let flags: CGEventFlags = CGEventFlags(rawValue: ${flags})`,
    // Check if we have accessibility permissions first
    'let trusted = AXIsProcessTrusted()',
    'if !trusted {',
    '  fputs("ERROR: Accessibility permissions not granted\\n", stderr)',
    '  exit(1)',
    '}',
    'guard let keyDown = CGEvent(keyboardEventSource: nil, virtualKey: keyCode, keyDown: true) else {',
    '  fputs("ERROR: Failed to create key down event\\n", stderr)',
    '  exit(1)',
    '}',
    'keyDown.flags = flags',
    'keyDown.post(tap: CGEventTapLocation.cghidEventTap)',
    'usleep(50000)', // 50ms delay between down and up
    'guard let keyUp = CGEvent(keyboardEventSource: nil, virtualKey: keyCode, keyDown: false) else {',
    '  fputs("ERROR: Failed to create key up event\\n", stderr)',
    '  exit(1)',
    '}',
    'keyUp.flags = flags',
    'keyUp.post(tap: CGEventTapLocation.cghidEventTap)',
    'print("OK")',
  ];
}

function buildKeyEventStatements(
  keyCode: number,
  direction: 'down' | 'up',
  modifiers?: KeyModifierState
): SwiftStatement[] {
  let flags = 0;
  if (modifiers?.shift) flags |= 0x00020000;
  if (modifiers?.control) flags |= 0x00040000;
  if (modifiers?.option) flags |= 0x00080000;
  if (modifiers?.command) flags |= 0x00100000;

  return [
    `let keyCode: CGKeyCode = ${keyCode}`,
    `let flags: CGEventFlags = CGEventFlags(rawValue: ${flags})`,
    `let isKeyDown = ${direction === 'down' ? 'true' : 'false'}`,
    'guard let event = CGEvent(keyboardEventSource: nil, virtualKey: keyCode, keyDown: isKeyDown) else {',
    '  fputs("ERROR: Failed to create key event\\n", stderr)',
    '  exit(1)',
    '}',
    'event.flags = flags',
    'event.post(tap: CGEventTapLocation.cghidEventTap)',
    'print("OK")',
  ];
}

function buildMenuSelectionAppleScript(options: {
  appId: string;
  processName: string;
  menuPath: string[];
  menuBar: MenuBarTarget;
  includeHidden: boolean;
  exactMatch: boolean;
}): string {
  const escapedProcess = escapeAppleScriptString(options.processName);
  const includeHidden = options.includeHidden ? 'true' : 'false';
  const allowPartial = options.exactMatch ? 'false' : 'true';
  const menuPathEntries = escapeAppleScriptList(options.menuPath);

  return [
    `set targetProcess to "${escapedProcess}"`,
    `set includeHiddenMenus to ${includeHidden}`,
    `set allowPartialMatch to ${allowPartial}`,
    `set targetMenuPath to {${menuPathEntries}}`,
    'tell application "System Events"',
    '  if not (exists application process targetProcess) then return false',
    '  tell application process targetProcess',
    '    if (count of targetMenuPath) = 0 then return false',
    '    set topMenuName to item 1 of targetMenuPath',
    '    set remainingPath to {}',
    '    if (count of targetMenuPath) > 1 then',
    '      set remainingPath to items 2 thru -1 of targetMenuPath',
    '    end if',
    '    try',
    '      set currentMenuItem to menu bar item topMenuName of menu bar 1',
    '    on error',
    '      return false',
    '    end try',
    '    if remainingPath is {} then',
    '      click currentMenuItem',
    '      return true',
    '    end if',
    '    try',
    '      set currentMenu to menu 1 of currentMenuItem',
    '    on error',
    '      return false',
    '    end try',
    '    repeat with targetName in remainingPath',
    '      set targetText to targetName as text',
    '      set foundItem to missing value',
    '      repeat with itemRef in menu items of currentMenu',
    '        try',
    '          set itemName to name of itemRef as text',
    '        on error',
    '          set itemName to ""',
    '        end try',
    '        if itemName is not "" then',
    '          if itemName is targetText then',
    '            set foundItem to itemRef',
    '            exit repeat',
    '          else if allowPartialMatch and (itemName contains targetText) then',
    '            set foundItem to itemRef',
    '            exit repeat',
    '          end if',
    '        end if',
    '      end repeat',
    '      if foundItem is missing value then return false',
    '      set lastTarget to (item -1 of remainingPath) as text',
    '      if targetText is lastTarget then',
    '        click foundItem',
    '        return true',
    '      else',
    '        try',
    '          set currentMenu to menu 1 of foundItem',
    '        on error',
    '          return false',
    '        end try',
    '      end if',
    '    end repeat',
    '  end tell',
    'end tell',
    'return false',
  ].join('\n');
}

function normalizeMenuBarTarget(
  menuBar: MenuBarTarget | undefined,
  processName: string | null
): MenuBarTarget {
  if (typeof menuBar === 'number' && Number.isFinite(menuBar)) {
    return menuBar;
  }
  if (!menuBar || menuBar === 'app') {
    return 'app';
  }
  if (menuBar === 'system') {
    return 'system';
  }
  if (menuBar === 'help') {
    return 'help';
  }
  if (menuBar === 'apple') {
    return 'apple';
  }
  if (menuBar === 'services' || menuBar === 'window') {
    return menuBar;
  }

  if (processName && processName.toLowerCase().includes('finder')) {
    return 'app';
  }

  return 'app';
}

function buildMenuStructureAppleScript(options: {
  appId: string;
  processName: string;
  menuBar: MenuBarTarget;
  includeHidden: boolean;
}): string {
  const escapedProcess = escapeAppleScriptString(options.processName);

  return [
    `set targetProcess to "${escapedProcess}"`,
    'tell application "System Events"',
    '  if not (exists application process targetProcess) then return ""',
    '  tell application process targetProcess',
    '    set output to ""',
    '    repeat with menuBarItem in menu bar items of menu bar 1',
    '      try',
    '        set itemName to name of menuBarItem as text',
    '      on error',
    '        set itemName to ""',
    '      end try',
    '      if itemName is not "" then',
    '        set output to output & "0|||" & itemName & "|||true|||true\\n"',
    '        try',
    '          set childNames to name of every menu item of menu 1 of menuBarItem',
    '          repeat with childName in childNames',
    '            if childName is not missing value and childName is not "" then',
    '              set output to output & "1|||" & childName & "|||true|||false\\n"',
    '            end if',
    '          end repeat',
    '        end try',
    '      end if',
    '    end repeat',
    '    return output',
    '  end tell',
    'end tell',
  ].join('\n');
}

function transformAppleScriptMenuStructure(result: string, maxDepth: number): MenuItemNode[] {
  if (!result) {
    return [];
  }

  const lines = result
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean);

  const root: MenuItemNode[] = [];
  const stack: MenuItemNode[] = [];

  for (const line of lines) {
    const [depthRaw, name, enabledRaw] = line.split('|||');
    const depth = parseInt(depthRaw, 10) || 0;
    if (depth >= maxDepth) {
      continue;
    }
    const enabled = enabledRaw === 'true';
    const parent = depth === 0 ? null : (stack[depth - 1] ?? null);
    const path = parent ? [...parent.path, name] : [name];
    const node: MenuItemNode = {
      title: name,
      enabled,
      path,
      children: [],
    };
    if (parent) {
      parent.children = parent.children ?? [];
      parent.children.push(node);
    } else {
      root.push(node);
    }
    stack[depth] = node;
    stack.length = depth + 1;
  }

  pruneEmptyChildren(root);
  return root;
}


/** System Events omits SecurityAgent's protected windows. Read the original CG window through native AX. */
function buildNativeSystemPromptTreeScript(target: { appId: string; pid: number; windowId: number; maxDepth: number }): string {
  return String.raw`
ObjC.import('Foundation');
ObjC.import('AppKit');
ObjC.import('ApplicationServices');
ObjC.bindFunction('_AXUIElementGetWindow', ['int', ['id', 'unsigned int*']]);
ObjC.bindFunction('AXValueGetValue', ['bool', ['id', 'int', 'void*']]);
ObjC.bindFunction('AXUIElementCreateApplication', ['id', ['int']]);
let readinessBindings = true;
try {
  ObjC.bindFunction('AXUIElementCreateSystemWide', ['id', []]);
  ObjC.bindFunction('AXUIElementGetPid', ['int', ['id', 'int*']]);
} catch (readinessError) { readinessBindings = false; }
ObjC.bindFunction('AXUIElementCopyAttributeValue', ['int', ['id', 'id', 'id*']]);
ObjC.bindFunction('AXUIElementSetMessagingTimeout', ['int', ['id', 'float']]);
const target = ${JSON.stringify(target)};
const deadline = Date.now() + 3500;
let visited = 0;
function attribute(element, name) {
  if (Date.now() > deadline) throw Error('System prompt inspection timed out');
  const value = Ref();
  return $.AXUIElementCopyAttributeValue(element, $(name), value) === 0 ? value[0] : null;
}
function text(value) {
  if (value === null) return '';
  const plain = ObjC.unwrap(value);
  if (typeof plain !== 'string') return '';
  if (plain.length > 4096) throw Error('Unsupported system prompt text');
  return plain;
}
function children(value, maximum) {
  if (value === null) return [];
  const plain = ObjC.unwrap(value);
  if (!Array.isArray(plain) || plain.length > maximum) throw Error('Unsupported system prompt tree');
  return plain;
}
function frame(element) {
  const position = attribute(element, 'AXPosition'), size = attribute(element, 'AXSize');
  if (!position || !size) return null;
  const bytes = $.NSMutableData.dataWithLength(16);
  if (!$.AXValueGetValue(position, 1, bytes.mutableBytes)) return null;
  const point = $.NSValue.valueWithBytesObjCType(bytes.bytes, '{CGPoint=dd}').pointValue;
  if (!$.AXValueGetValue(size, 2, bytes.mutableBytes)) return null;
  const dimensions = $.NSValue.valueWithBytesObjCType(bytes.bytes, '{CGSize=dd}').sizeValue;
  const result = { x: point.x, y: point.y, width: dimensions.width, height: dimensions.height };
  return Object.keys(result).every(key => Number.isFinite(result[key])) ? result : null;
}
function node(element, depth) {
  if (++visited > 160 || Date.now() > deadline) throw Error('System prompt tree limit');
  $.AXUIElementSetMessagingTimeout(element, 0.1);
  const role = text(attribute(element, 'AXRole'));
  const subrole = text(attribute(element, 'AXSubrole'));
  // AXValue is read only for static labels, never for editable or secure elements.
  const title = role === 'AXStaticText' ? text(attribute(element, 'AXValue')) :
    text(attribute(element, 'AXTitle')) || text(attribute(element, 'AXDescription'));
  const enabledValue = attribute(element, 'AXEnabled');
  const enabled = enabledValue === null ? null : ObjC.unwrap(enabledValue);
  return { role, subrole, title, identifier: text(attribute(element, 'AXIdentifier')),
    enabled: typeof enabled === 'boolean' ? enabled : null, frame: frame(element),
    children: depth >= target.maxDepth ? [] :
      children(attribute(element, 'AXChildren'), 40).map(child => node(child, depth + 1)) };
}
function inspect() {
  if (!$.AXIsProcessTrusted()) throw Error('Accessibility unavailable');
  const identity = $.NSRunningApplication.runningApplicationWithProcessIdentifier(target.pid);
  const executables = {
    'com.apple.SecurityAgent': '/System/Library/Frameworks/Security.framework/Versions/A/MachServices/SecurityAgent.bundle/Contents/MacOS/SecurityAgent',
    'com.apple.Passwords': '/System/Applications/Passwords.app/Contents/MacOS/Passwords',
  };
  if (!executables[target.appId] || !identity || ObjC.unwrap(identity.bundleIdentifier) !== target.appId ||
      ObjC.unwrap(identity.executableURL.path) !== executables[target.appId])
    throw Error('Original Apple system prompt required');
  const app = $.AXUIElementCreateApplication(target.pid);
  $.AXUIElementSetMessagingTimeout(app, 0.1);
  function isOriginalWindow(window) {
    if (!window) return false;
    const number = Ref();
    return $._AXUIElementGetWindow(window, number) === 0 && Number(number[0]) === target.windowId;
  }
  const matches = children(attribute(app, 'AXWindows'), 8).filter(isOriginalWindow);
  // SecurityAgent can expose its dialog only through these application attributes,
  // with an empty AXWindows list. Neither attribute establishes identity by itself:
  // require the original OS window number before reading any dialog content.
  if (matches.length === 0) {
    for (const name of ['AXFocusedWindow', 'AXMainWindow']) {
      const window = attribute(app, name);
      if (isOriginalWindow(window)) { matches.push(window); break; }
    }
  }
  if (matches.length !== 1) throw Error('Original system prompt window unavailable');
  let lockedField = null;
  if (target.appId === 'com.apple.Passwords') {
    // Do not enumerate an unlocked vault or read an editable/secure AXValue.
    // The observed lock layout contains groups, static labels and one secure field.
    const labels = [];
    let secure = 0, unsupported = false, count = 0;
    function lockLayout(element, depth) {
      if (++count > 60) throw Error('Passwords lock layout limit');
      const role = text(attribute(element, 'AXRole'));
      const subrole = text(attribute(element, 'AXSubrole'));
      if (subrole === 'AXSecureTextField') { secure++; lockedField = element; return; }
      if (role === 'AXStaticText') { labels.push(element); return; }
      if (['AXSplitGroup', 'AXTable', 'AXOutline', 'AXCollection', 'AXTextArea', 'AXTextField'].includes(role)) {
        unsupported = true; return;
      }
      if (depth < 3 && ['AXWindow', 'AXGroup'].includes(role))
        children(attribute(element, 'AXChildren'), 40).forEach(child => lockLayout(child, depth + 1));
    }
    lockLayout(matches[0], 0);
    if (unsupported || secure !== 1 || !labels.some(element => text(attribute(element, 'AXValue')) === 'Passwords Is Locked'))
      return { windowId: target.windowId, tree: { role: 'AXWindow', title: 'Passwords', children: [] } };
  }
  // Complete the required dialog tree before optional focus diagnostics consume time.
  const tree = node(matches[0], 1);
  function matchesWindow(element) {
    let known = false;
    for (let depth = 0; element && depth < 12; depth++) {
      const number = Ref();
      if ($._AXUIElementGetWindow(element, number) === 0 && Number(number[0]) > 0) {
        known = true;
        if (Number(number[0]) === target.windowId) return true;
      }
      element = attribute(element, 'AXParent');
    }
    return known ? false : null;
  }
  let readiness, readinessDiagnostic;
  try {
  if (!readinessBindings) throw Error('native-focus-binding');
  const focusedApplication = attribute($.AXUIElementCreateSystemWide(), 'AXFocusedApplication');
  const applicationPid = Ref();
  let originalApplicationFocus = null;
  if (focusedApplication && $.AXUIElementGetPid(focusedApplication, applicationPid) === 0)
    originalApplicationFocus = Number(applicationPid[0]) === target.pid;
  const focused = originalApplicationFocus === true ? attribute(focusedApplication, 'AXFocusedUIElement') : null;
  const focusedPid = Ref();
  const originalFocus = !!focused && $.AXUIElementGetPid(focused, focusedPid) === 0 && Number(focusedPid[0]) === target.pid;
  const secureFocus = originalApplicationFocus === false ? false : !focused ? null : originalFocus && text(attribute(focused, 'AXSubrole')) === 'AXSecureTextField';
  // A presence boolean may be unavailable. Never read a secure AXValue or emit a count.
  const count = lockedField ? attribute(lockedField, 'AXNumberOfCharacters') : null;
  const numberOfCharacters = count === null ? null : ObjC.unwrap(count);
  readiness = {
    frontmostProcessMatches: Number($.NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier) === target.pid,
    focusedWindowMatches: matchesWindow(attribute(app, 'AXFocusedWindow')),
    secureFieldSystemFocused: secureFocus,
    secureFieldWindowMatches: secureFocus && matchesWindow(focused),
    secureFieldHasValue: typeof numberOfCharacters === 'number' ? numberOfCharacters > 0 : null,
  };
  } catch (error) { readinessDiagnostic = String(error).includes('native-focus-binding') ? 'native-focus-binding' : 'native-focus-unavailable'; }
  return { windowId: target.windowId, tree, readiness, readinessDiagnostic };
}
JSON.stringify(inspect());
`;
}

function buildAccessibilityTreeAppleScript(options: {
  appId: string;
  processName: string;
  windowId: number;
  maxDepth: number;
  includeAttributes: boolean;
  systemPrompt?: boolean;
  processId?: number;
  windowBounds?: { x: number; y: number; width: number; height: number };
}): string {
  const escapedProcess = escapeAppleScriptString(options.processName);
  const escapedBundle = escapeAppleScriptString(options.appId);
  const includeAttributes = options.includeAttributes ? 'true' : 'false';

  return [
    'global maxDepth, includeAttributes, visitedCount',
    'using terms from application "System Events"',
    `set targetBundle to "${escapedBundle}"`,
    `set targetProcess to "${escapedProcess}"`,
    `set targetWindowId to ${options.windowId}`,
    `set maxDepth to ${options.maxDepth}`,
    `set includeAttributes to ${includeAttributes}`,
    'set visitedCount to 0',
    'on escapeText(rawValue)',
    '  set textValue to rawValue as string',
    '  set textValue to my replaceText(textValue, character id 92, (character id 92) & (character id 92))',
    '  set textValue to my replaceText(textValue, character id 34, (character id 92) & (character id 34))',
    '  set textValue to my replaceText(textValue, "\\n", "\\\\n")',
    '  set textValue to my replaceText(textValue, "\\r", "\\\\r")',
    '  return textValue',
    'end escapeText',
    'on replaceText(theText, searchString, replaceString)',
    "  set AppleScript's text item delimiters to searchString",
    '  set theItems to every text item of theText',
    "  set AppleScript's text item delimiters to replaceString",
    '  set theText to theItems as string',
    '  set AppleScript\'s text item delimiters to ""',
    '  return theText',
    'end replaceText',
    'on serializeElement(elementRef, depth)',
    '  if depth > maxDepth then return ""',
    ...(options.systemPrompt ? ['  set visitedCount to visitedCount + 1', '  if visitedCount > 160 then error "system_prompt_tree_limit"'] : []),
    '  set roleName to ""',
    '  set subroleName to ""',
    '  set titleValue to ""',
    '  set identifierValue to ""',
    '  set enabledValue to "unknown"',
    '  set frameValue to "{0,0,0,0}"',
    '  try',
    '    set roleName to role of elementRef as text',
    '  end try',
    '  try',
    '    set subroleName to subrole of elementRef as text',
    '  end try',
    '  if includeAttributes then',
    '    try',
    '      set titleValue to name of elementRef as text',
    '    end try',
    '    try',
    '      set identifierValue to identifier of elementRef as text',
    '    end try',
    '    try',
    '      if enabled of elementRef is false then',
    '        set enabledValue to "false"',
    '      else',
    '        set enabledValue to "true"',
    '      end if',
    '    end try',
    '    try',
    '      set pos to position of elementRef',
    '      set sizeVals to size of elementRef',
    '      set frameValue to "{" & item 1 of pos & "," & item 2 of pos & "," & item 1 of sizeVals & "," & item 2 of sizeVals & "}"',
    '    end try',
    '  end if',
    '  set lineOutput to depth & "|||" & my escapeText(roleName) & "|||" & my escapeText(subroleName) & "|||" & my escapeText(titleValue) & "|||" & my escapeText(identifierValue) & "|||" & enabledValue & "|||" & frameValue & "\\n"',
    '  try',
    '    set childElements to UI elements of elementRef',
    '  on error',
    '    set childElements to {}',
    '  end try',
    '  repeat with childRef in childElements',
    '    set lineOutput to lineOutput & my serializeElement(childRef, depth + 1)',
    '  end repeat',
    '  return lineOutput',
    'end serializeElement',
    'tell application "System Events"',
    '  if not (exists application process targetProcess) then',
    '    return "ERROR||process_not_found"',
    '  end if',
    '  tell application process targetProcess',
    '    set targetWindow to missing value',
    '    if targetWindowId > 0 then',
    '      repeat with w in windows',
    '        try',
    '          if id of w is targetWindowId then',
    '            set targetWindow to w',
    '            exit repeat',
    '          end if',
    '        end try',
    '      end repeat',
    '    end if',
    ...(options.systemPrompt ? [
      `    if unix id is not ${options.processId ?? 0} then return "ERROR||process_changed"`,
      '    if bundle identifier is not targetBundle then return "ERROR||process_changed"',
      '    if targetWindow is missing value then',
      '      set exactMatches to {}',
      '      repeat with w in windows',
      '        try',
      '          set wp to position of w',
      '          set ws to size of w',
      `          if item 1 of wp is ${options.windowBounds?.x ?? 0} and item 2 of wp is ${options.windowBounds?.y ?? 0} and item 1 of ws is ${options.windowBounds?.width ?? 0} and item 2 of ws is ${options.windowBounds?.height ?? 0} then set end of exactMatches to w`,
      '        end try',
      '      end repeat',
      '      if (count of exactMatches) is not 1 then return "ERROR||window_not_found"',
      '      set targetWindow to item 1 of exactMatches',
      '    end if',
    ] : [
      '    if targetWindow is missing value then',
      '      try',
      '        set targetWindow to front window',
      '      end try',
      '    end if',
    ]),
    '    if targetWindow is missing value then',
    '      return "ERROR||window_not_found"',
    '    end if',
    '    set windowIdValue to 0',
    '    try',
    '      set windowIdValue to id of targetWindow',
    '    end try',
    ...(options.systemPrompt ? ['    set windowIdValue to targetWindowId'] : []),
    '    set serializedTree to my serializeElement(targetWindow, 1)',
    '    return "OK||" & windowIdValue & "\\n" & serializedTree',
    '  end tell',
    'end tell',
    'end using terms from',
  ].join('\n');
}

function parseAccessibilityTree(
  output: string,
  includeAttributes: boolean
): { windowId: number; node: AccessibilityTreeNode } | null {
  if (!output || output.length === 0) {
    return null;
  }

  const [header, ...lines] = output.split('\n');
  if (!header.startsWith('OK||')) {
    return null;
  }
  const windowId = parseInt(header.split('||')[1], 10) || 0;

  const root: AccessibilityTreeNode = {
    role: 'AXWindow',
    title: 'Window',
    children: [],
  };
  const stack: { node: AccessibilityTreeNode; depth: number }[] = [{ node: root, depth: 0 }];

  for (const line of lines) {
    if (!line.trim()) {
      continue;
    }
    const parts = line.split('|||');
    if (parts.length < 7) {
      continue;
    }
    const depth = parseInt(parts[0], 10) || 0;
    const role = unescapeTreeValue(parts[1]);
    const subrole = unescapeTreeValue(parts[2]);
    const title = unescapeTreeValue(parts[3]);
    const identifier = unescapeTreeValue(parts[4]);
    const enabledRaw = parts[5];
    const frameRaw = parts[6];

    const node: AccessibilityTreeNode = {
      role: role || undefined,
      subrole: subrole || undefined,
      title: title || undefined,
      identifier: identifier || undefined,
      enabled: enabledRaw === 'true' ? true : enabledRaw === 'false' ? false : null,
      frame: includeAttributes ? parseFrame(frameRaw) : null,
      children: [],
    };

    while (stack.length > 0 && stack[stack.length - 1].depth >= depth) {
      stack.pop();
    }
    const parent = stack[stack.length - 1];
    parent.node.children = parent.node.children ?? [];
    parent.node.children.push(node);
    stack.push({ node, depth });
  }

  return { windowId, node: root };
}

function unescapeTreeValue(value: string): string {
  return value
    .replace(/\\n/g, '\n')
    .replace(/\\r/g, '\r')
    .replace(/\\\"/g, '"')
    .replace(/\\\\/g, '\\');
}

function pruneEmptyChildren(nodes: MenuItemNode[]): void {
  for (const node of nodes) {
    if (node.children && node.children.length === 0) {
      delete node.children;
    } else if (node.children) {
      pruneEmptyChildren(node.children);
    }
  }
}

function parseFrame(frameRaw: string): { x: number; y: number; width: number; height: number } {
  const cleaned = frameRaw.replace(/[{}]/g, '');
  const parts = cleaned.split(',').map(part => parseFloat(part.trim()));
  return {
    x: Number.isFinite(parts[0]) ? parts[0] : 0,
    y: Number.isFinite(parts[1]) ? parts[1] : 0,
    width: Number.isFinite(parts[2]) ? parts[2] : 0,
    height: Number.isFinite(parts[3]) ? parts[3] : 0,
  };
}

function escapeAppleScriptString(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\n/g, '\\n')
    .replace(/\r/g, '\\r')
    .replace(/\t/g, '\\t');
}

function escapeAppleScriptList(values: string[]): string {
  return values.map(value => `"${escapeAppleScriptString(value)}"`).join(', ');
}


function normalizeBoolean(value: string): boolean {
  const normalized = value.trim().toLowerCase();
  return normalized === 'true' || normalized === 'yes' || normalized === 'ok';
}

async function sleep(milliseconds: number): Promise<void> {
  return await new Promise(resolve => setTimeout(resolve, milliseconds));
}

/**
 * Simple string hash function for generating stable IDs.
 */
function hashCode(str: string): number {
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    const char = str.charCodeAt(i);
    hash = (hash << 5) - hash + char;
    hash = hash & hash; // Convert to 32bit integer
  }
  return hash;
}
