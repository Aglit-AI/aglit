import { exec, spawn } from 'child_process';
import { promisify } from 'util';
import { IDesktopAutomation, AutomationMethod } from '../IDesktopAutomation';
import {
  AccessibilityTreeRequest,
  AccessibilityTreeResponse,
  AccessibilityTreeNode,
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
import { enumerateWindows, EnumeratedWindow } from '../../../../../core/window-enumerator';

const execAsync = promisify(exec);

const CLICK_SLEEP_SECONDS = 0.02;

type ScrollDirection = 'up' | 'down' | 'left' | 'right';

/**
 * macOS desktop automation implemented purely with AppleScript/CoreGraphics.
 * The class provides coordinate-driven input, menu interaction, and window
 * metadata using only AppleScript-based automation.
 */
export class MacOSDesktopAutomation implements IDesktopAutomation {
  private prewarmPromise: Promise<void> | null = null;
  private accessibilityVerified = false;
  private systemEventsReady = false;

  async prewarm(): Promise<void> {
    if (process.platform !== 'darwin') {
      return;
    }

    if (this.prewarmPromise) {
      return this.prewarmPromise;
    }

    const task = (async () => {
      await this.ensureAccessibilityEnabled();
      await this.ensureSystemEventsActive();
    })();

    this.prewarmPromise = task.finally(() => {
      this.prewarmPromise = null;
    });

    await this.prewarmPromise;
  }

  async click(x: number, y: number, clickType: ClickType): Promise<void> {
    this.ensureMacPlatform();
    await this.prewarm();
    const script = buildMouseClickScript(Math.round(x), Math.round(y), clickType);
    await this.executeAppleScript(script, 4000);
  }

  async type(text: string, delay: number = 0): Promise<void> {
    this.ensureMacPlatform();
    await this.prewarm();
    if (!text || text.length === 0) {
      return;
    }
    const script = buildTypingScript(text, delay);
    await this.executeAppleScript(script, Math.max(5000, text.length * 120));
  }

  async moveCursor(x: number, y: number): Promise<void> {
    this.ensureMacPlatform();
    await this.prewarm();
    const script = buildMouseMoveScript(Math.round(x), Math.round(y));
    await this.executeAppleScript(script, 2500);
  }

  async scroll(amount: number, direction: ScrollDirection): Promise<void> {
    this.ensureMacPlatform();
    await this.prewarm();
    const script = buildScrollScript(amount, direction);
    await this.executeAppleScript(script, 2500);
  }

  async drag(fromX: number, fromY: number, toX: number, toY: number): Promise<void> {
    this.ensureMacPlatform();
    await this.prewarm();
    const script = buildDragScript(
      Math.round(fromX),
      Math.round(fromY),
      Math.round(toX),
      Math.round(toY)
    );
    await this.executeAppleScript(script, 6000);
  }

  async getWindows(bundleId?: string): Promise<DesktopWindow[]> {
    this.ensureMacPlatform();
    await this.prewarm();

    const filter: { bundleId?: string; appName?: string } = {};
    let normalizedBundleId: string | null = null;
    let fallbackAppToken: string | null = null;

    if (bundleId && bundleId.trim().length > 0) {
      normalizedBundleId = bundleId.trim().toLowerCase();
      filter.bundleId = normalizedBundleId;
      const bundleSegments = normalizedBundleId
        .split(/[.:]/)
        .map(segment => segment.trim())
        .filter(Boolean);
      fallbackAppToken = bundleSegments[bundleSegments.length - 1] ?? null;
      if (fallbackAppToken) {
        filter.appName = fallbackAppToken;
      }
    }

    let enumerated: EnumeratedWindow[] = [];
    try {
      enumerated = await enumerateWindows(filter);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (typeof message === 'string' && message.toLowerCase().includes('timed out')) {
        throw new Error(
          `Window enumeration timed out after 8s. Grant Screen Recording permission to Aglit AI in System Settings › Privacy & Security › Screen Recording, then retry.`
        );
      }
      throw error;
    }

    const matchesTargetWindow = (window: EnumeratedWindow): boolean => {
      if (!normalizedBundleId) {
        return true;
      }
      const windowBundle = window.bundleId?.toLowerCase() ?? '';
      if (windowBundle.includes(normalizedBundleId)) {
        return true;
      }
      if (fallbackAppToken) {
        const token = fallbackAppToken;
        const fields = [window.appName, window.ownerName, window.title];
        return fields.some(value => {
          if (!value) {
            return false;
          }
          return value.toLowerCase().includes(token);
        });
      }
      return false;
    };

    if (enumerated.length === 0 && normalizedBundleId) {
      try {
        const allWindows = await enumerateWindows({});
        enumerated = allWindows.filter(matchesTargetWindow);
      } catch {
        // ignore fallback errors
      }
    }

    return enumerated.filter(matchesTargetWindow).map((window, index) => ({
      id: parseWindowIdentifier(window.id),
      title: window.title,
      appName: window.appName,
      ownerName: window.ownerName,
      bundleId: window.bundleId ?? '',
      ownerPath: undefined,
      ownerProcessId: window.pid,
      bounds: window.bounds ?? {
        x: 0,
        y: 0,
        width: 0,
        height: 0,
      },
      isFrontmost: window.isFrontmost ?? index === 0,
      memoryUsage: undefined,
      platform: 'macos',
    }));
  }

  async focusWindow(windowId: number, bundleId: string, processName?: string): Promise<boolean> {
    this.ensureMacPlatform();
    await this.prewarm();

    const resolvedProcessName = processName ?? (await this.resolveProcessName(bundleId));
    if (!resolvedProcessName) {
      return false;
    }

    const scriptLines = [
      `set targetWindowId to ${windowId}`,
      `set targetBundle to "${escapeAppleScriptString(bundleId)}"`,
      `set targetProcess to "${escapeAppleScriptString(resolvedProcessName)}"`,
      'tell application id targetBundle to activate',
      'delay 0.15',
      'tell application "System Events"',
      '  if not (exists application process targetProcess) then',
      '    return false',
      '  end if',
      '  tell application process targetProcess',
      '    repeat with w in windows',
      '      try',
      '        if id of w is targetWindowId then',
      '          perform action "AXRaise" of w',
      '          set frontmost to true',
      '          return true',
      '        end if',
      '      end try',
      '    end repeat',
      '  end tell',
      'end tell',
      'return false',
    ];
    const result = await this.executeAppleScript(scriptLines.join('\n'), 7000);
    return normalizeBoolean(result);
  }

  async setWindowBounds(
    windowId: number,
    bundleId: string,
    bounds: { x: number; y: number; width: number; height: number }
  ): Promise<boolean> {
    this.ensureMacPlatform();
    await this.prewarm();

    const processName = await this.resolveProcessName(bundleId);
    if (!processName) {
      return false;
    }

    const script = [
      `set targetWindowId to ${windowId}`,
      `set targetBundle to "${escapeAppleScriptString(bundleId)}"`,
      `set targetProcess to "${escapeAppleScriptString(processName)}"`,
      `set newBounds to {${Math.round(bounds.x)}, ${Math.round(bounds.y)}, ${Math.round(
        bounds.width
      )}, ${Math.round(bounds.height)}}`,
      'tell application "System Events"',
      '  if not (exists application process targetProcess) then',
      '    return false',
      '  end if',
      '  tell application process targetProcess',
      '    repeat with w in windows',
      '      try',
      '        if id of w is targetWindowId then',
      '          set position of w to {item 1 of newBounds, item 2 of newBounds}',
      '          set size of w to {item 3 of newBounds, item 4 of newBounds}',
      '          return true',
      '        end if',
      '      end try',
      '    end repeat',
      '  end tell',
      'end tell',
      'return false',
    ].join('\n');

    const result = await this.executeAppleScript(script, 6000);
    return normalizeBoolean(result);
  }

  async getDisplays(): Promise<DisplayInfo[]> {
    this.ensureMacPlatform();
    await this.prewarm();
    try {
      const { stdout } = await execAsync('system_profiler SPDisplaysDataType -json', {
        timeout: 10000,
      });
      const data = JSON.parse(stdout);

      const displays: DisplayInfo[] = [];
      let displayId = 1;
      let offsetX = 0;

      const displaysData = data.SPDisplaysDataType?.[0]?.spdisplays_ndrvs || [];

      for (const display of displaysData) {
        const resolution = display._spdisplays_resolution || 'Unknown';
        const [widthStr, heightStr] = resolution.split(' x ').map((s: string) => s.trim());
        const width = parseInt(widthStr, 10) || 1920;
        const height = parseInt(heightStr, 10) || 1080;

        displays.push({
          id: displayId,
          resolution,
          primary: displayId === 1,
          bounds: {
            x: offsetX,
            y: 0,
            width,
            height,
          },
        });

        offsetX += width;
        displayId += 1;
      }

      if (displays.length === 0) {
        displays.push({
          id: 1,
          resolution: '1920x1080',
          primary: true,
          bounds: { x: 0, y: 0, width: 1920, height: 1080 },
        });
      }

      return displays;
    } catch (error) {
      console.error('❌ [MacOSAutomation] Failed to get display information:', error);
      return [
        {
          id: 1,
          resolution: '1920x1080',
          primary: true,
          bounds: { x: 0, y: 0, width: 1920, height: 1080 },
        },
      ];
    }
  }

  async getCursorPosition(): Promise<{ x: number; y: number }> {
    this.ensureMacPlatform();
    await this.prewarm();
    const script = buildCursorPositionScript();
    const result = await this.executeAppleScript(script, 2000);
    const [xRaw, yRaw] = result.split(',').map(value => parseInt(value.trim(), 10));
    return {
      x: Number.isFinite(xRaw) ? xRaw : 0,
      y: Number.isFinite(yRaw) ? yRaw : 0,
    };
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

  async selectMenuItem(request: MenuSelectionRequest): Promise<boolean> {
    this.ensureMacPlatform();
    await this.prewarm();
    if (!request || !Array.isArray(request.menuPath) || request.menuPath.length === 0) {
      throw new Error('menuPath must contain at least one entry');
    }

    const bundleId = request.bundleId ?? '';
    const processName = await this.resolveProcessName(bundleId, request.processName);
    const menuPath = request.menuPath.filter(Boolean).map(name => name.trim());
    const normalizedMenuBar = normalizeMenuBarTarget(request.menuBar, processName);
    const timeout = request.timeoutMs ?? 5000;

    if (!processName) {
      console.warn('⚠️  [MacOSAutomation] Missing process name for menu selection');
      return false;
    }

    if (request.focusWindowId !== undefined && bundleId) {
      try {
        await this.focusWindow(request.focusWindowId, bundleId, processName);
      } catch (error) {
        console.warn('⚠️  [MacOSAutomation] Failed to focus window before menu selection:', error);
      }
    }

    try {
      const script = buildMenuSelectionAppleScript({
        bundleId,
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

    if (!request.bundleId) {
      throw new Error('bundleId is required to inspect menu structure');
    }

    const processName = await this.resolveProcessName(request.bundleId, request.processName);
    if (!processName) {
      throw new Error(`Unable to resolve process name for ${request.bundleId}`);
    }

    const script = buildMenuStructureAppleScript({
      bundleId: request.bundleId,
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
    return 'applescript';
  }

  getAppIdentifierFromWindow(window: DesktopWindow): string {
    return window.bundleId || window.ownerName || '';
  }

  async openApplication(
    options: DesktopApplicationLaunchOptions
  ): Promise<DesktopApplicationLaunchResult> {
    this.ensureMacPlatform();
    await this.prewarm();

    const bundleId = options.bundleId?.trim() ?? '';
    const appName = options.appName?.trim() ?? '';

    if (!bundleId && !appName) {
      return {
        success: false,
        message: 'Either bundleId or appName is required to open an application',
      };
    }

    const waitForLaunch = options.waitForLaunch !== false;
    const activate = options.activate !== false;
    const timeoutMs = options.timeoutMs ?? 5000;
    const deadline = Date.now() + timeoutMs;

    try {
      if (bundleId) {
        await execAsync(`open -b "${bundleId}"`, { timeout: 5000 });
      } else if (appName) {
        await execAsync(`open -a "${appName.replace(/"/g, '\\"')}"`, { timeout: 5000 });
      }
    } catch (error) {
      return {
        success: false,
        message: 'Failed to launch application',
        error: error instanceof Error ? error.message : String(error),
      };
    }

    let resolvedBundleId: string | null = bundleId || null;
    let resolvedProcessName: string | null = appName || null;

    if (!resolvedBundleId && appName) {
      resolvedBundleId = await this.lookupBundleIdByName(appName);
    }
    if (resolvedBundleId) {
      resolvedProcessName = await this.resolveProcessName(resolvedBundleId, appName);
    }

    let launchConfirmed = !waitForLaunch;
    if (waitForLaunch && resolvedBundleId) {
      while (Date.now() < deadline) {
        const windows = await this.getWindows(resolvedBundleId);
        if (windows.length > 0) {
          launchConfirmed = true;
          break;
        }
        await sleep(200);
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
      bundleId: finalBundleId,
      appName: finalAppName,
      frontmost: undefined,
      timedOut: !launchConfirmed && waitForLaunch,
    };
  }

  async closeApplication(bundleId: string): Promise<void> {
    this.ensureMacPlatform();
    await this.prewarm();

    const normalized = bundleId?.trim();
    if (!normalized) {
      throw new Error('bundleId is required to close an application');
    }

    const script = [
      `tell application id "${escapeAppleScriptString(normalized)}"`,
      '  if it is running then quit',
      'end tell',
      'return "ok"',
    ].join('\n');

    try {
      await this.executeAppleScript(script, 4000);
    } catch (error) {
      console.warn('⚠️  [MacOSAutomation] Failed to close application:', error);
    }
  }

  async listRunningApplications(): Promise<RunningApplicationInfo[]> {
    this.ensureMacPlatform();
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
      const result = await this.executeAppleScript(script, 4000);
      return result
        .split('\n')
        .map(line => line.trim())
        .filter(Boolean)
        .map(line => {
          const [name = '', bundleId = '', frontRaw = 'false', hiddenRaw = 'false'] =
            line.split('|||');
          const frontmost = frontRaw.toLowerCase() === 'true';
          const hidden = hiddenRaw.toLowerCase() === 'true';
          return {
            name: name || bundleId || 'Application',
            bundleId: bundleId || undefined,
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

    const bundleId = request.bundleId?.trim();
    if (!bundleId) {
      return {
        success: false,
        message: 'bundleId is required to inspect the accessibility tree.',
      };
    }

    const processName = await this.resolveProcessName(bundleId, request.processName);
    if (!processName) {
      return {
        success: false,
        message: `Unable to resolve process name for bundle ${bundleId}`,
      };
    }

    const windowId = typeof request.windowId === 'number' ? request.windowId : 0;
    const maxDepth = Math.max(1, Math.min(request.maxDepth ?? 3, 5));
    const includeAttributes = request.includeAttributes !== false;

    const script = buildAccessibilityTreeAppleScript({
      bundleId,
      processName,
      windowId,
      maxDepth,
      includeAttributes,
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
        bundleId,
        windowId: tree.windowId,
        tree: tree.node,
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

  private async ensureAccessibilityEnabled(): Promise<void> {
    if (this.accessibilityVerified) {
      return;
    }

    const script = [
      'tell application "System Events"',
      '  set isEnabled to UI elements enabled',
      'end tell',
      'if isEnabled then',
      '  return "true"',
      'else',
      '  return "false"',
      'end if',
    ].join('\n');

    const result = await this.executeAppleScript(script, 4000);
    if (!normalizeBoolean(result)) {
      throw new Error(ERROR_MESSAGES.PERMISSION_DENIED);
    }
    this.accessibilityVerified = true;
  }

  private async ensureSystemEventsActive(): Promise<void> {
    if (this.systemEventsReady) {
      return;
    }

    const script = [
      'tell application "System Events"',
      '  count of processes',
      'end tell',
      'return "ok"',
    ].join('\n');

    try {
      await this.executeAppleScript(script, 3000);
      this.systemEventsReady = true;
    } catch (error) {
      console.warn('⚠️  [MacOSAutomation] Unable to prewarm System Events:', error);
    }
  }

  private async resolveProcessName(
    bundleId: string,
    explicit?: string | null
  ): Promise<string | null> {
    if (explicit && explicit.trim().length > 0) {
      return explicit.trim();
    }

    const script = [
      `set targetBundle to "${escapeAppleScriptString(bundleId)}"`,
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
}

// ---------------------------------------------------------------------------
// AppleScript helpers
// ---------------------------------------------------------------------------

function buildMouseClickScript(x: number, y: number, clickType: ClickType): string {
  const button =
    clickType === 'right'
      ? "current application's kCGMouseButtonRight"
      : "current application's kCGMouseButtonLeft";
  const downEvent =
    clickType === 'right'
      ? "current application's kCGEventRightMouseDown"
      : "current application's kCGEventLeftMouseDown";
  const upEvent =
    clickType === 'right'
      ? "current application's kCGEventRightMouseUp"
      : "current application's kCGEventLeftMouseUp";

  const clickCount = clickType === 'double' ? '2' : '1';

  return [
    'use framework "ApplicationServices"',
    'use scripting additions',
    `set targetPoint to {${x}, ${y}}`,
    'on postEvent(eventType, point, buttonCode, clickCount)',
    "  set eventRef to current application's CGEventCreateMouseEvent(missing value, eventType, point, buttonCode)",
    '  if clickCount > 0 then',
    "    current application's CGEventSetIntegerValueField(eventRef, current application's kCGMouseEventClickState, clickCount)",
    '  end if',
    "  current application's CGEventPost(current application's kCGHIDEventTap, eventRef)",
    "  current application's CFRelease(eventRef)",
    'end postEvent',
    `postEvent(current application's kCGEventMouseMoved, targetPoint, current application's kCGMouseButtonLeft, 0)`,
    `postEvent(${downEvent}, targetPoint, ${button}, ${clickCount})`,
    `delay ${CLICK_SLEEP_SECONDS}`,
    `postEvent(${upEvent}, targetPoint, ${button}, ${clickCount})`,
    'return "ok"',
  ].join('\n');
}

function buildMouseMoveScript(x: number, y: number): string {
  return [
    'use framework "ApplicationServices"',
    'use scripting additions',
    `set targetPoint to {${x}, ${y}}`,
    "set eventRef to current application's CGEventCreateMouseEvent(missing value, current application's kCGEventMouseMoved, targetPoint, current application's kCGMouseButtonLeft)",
    "current application's CGEventPost(current application's kCGHIDEventTap, eventRef)",
    "current application's CFRelease(eventRef)",
    'return "ok"',
  ].join('\n');
}

function buildDragScript(fromX: number, fromY: number, toX: number, toY: number): string {
  return [
    'use framework "ApplicationServices"',
    'use scripting additions',
    `set startPoint to {${fromX}, ${fromY}}`,
    `set endPoint to {${toX}, ${toY}}`,
    'on postEvent(eventType, point)',
    "  set eventRef to current application's CGEventCreateMouseEvent(missing value, eventType, point, current application's kCGMouseButtonLeft)",
    "  current application's CGEventPost(current application's kCGHIDEventTap, eventRef)",
    "  current application's CFRelease(eventRef)",
    'end postEvent',
    "postEvent(current application's kCGEventMouseMoved, startPoint)",
    "postEvent(current application's kCGEventLeftMouseDown, startPoint)",
    `delay ${CLICK_SLEEP_SECONDS}`,
    "postEvent(current application's kCGEventMouseDragged, endPoint)",
    `delay ${CLICK_SLEEP_SECONDS}`,
    "postEvent(current application's kCGEventLeftMouseUp, endPoint)",
    'return "ok"',
  ].join('\n');
}

function buildScrollScript(amount: number, direction: ScrollDirection): string {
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

  const wheelCount = horizontal !== 0 ? 2 : 1;
  const wheelArguments =
    wheelCount === 2 ? 'wheelCount, vertical, horizontal' : 'wheelCount, vertical';

  return [
    'use framework "ApplicationServices"',
    'use scripting additions',
    `set vertical to ${vertical}`,
    `set horizontal to ${horizontal}`,
    `set wheelCount to ${wheelCount}`,
    "set sourceRef to current application's CGEventSourceCreate(current application's kCGEventSourceStateCombinedSessionState)",
    'if sourceRef = missing value then error "Unable to create scroll event source"',
    `set eventRef to current application's CGEventCreateScrollWheelEvent(sourceRef, current application's kCGScrollEventUnitPixel, ${wheelArguments})`,
    'if eventRef = missing value then error "Unable to create scroll event"',
    "current application's CGEventPost(current application's kCGHIDEventTap, eventRef)",
    "current application's CFRelease(eventRef)",
    "current application's CFRelease(sourceRef)",
    'return "ok"',
  ].join('\n');
}

function buildCursorPositionScript(): string {
  return [
    'use framework "ApplicationServices"',
    'use scripting additions',
    "set eventRef to current application's CGEventCreate(missing value)",
    "set locationRecord to current application's CGEventGetLocation(eventRef)",
    "current application's CFRelease(eventRef)",
    "set xPos to (locationRecord's x) as integer",
    "set yPos to (locationRecord's y) as integer",
    'return (xPos as string) & "," & (yPos as string)',
  ].join('\n');
}

function buildTypingScript(text: string, delay: number): string {
  const escaped = escapeAppleScriptString(text);
  const delaySeconds = Math.max(0, delay);
  return [
    `set inputText to "${escaped}"`,
    `set characterCount to (count of characters of inputText)`,
    `set delaySeconds to ${delaySeconds}`,
    'tell application "System Events"',
    '  repeat with idx from 1 to characterCount',
    '    set ch to character idx of inputText',
    '    if ch is return or ch is linefeed then',
    '      keystroke return',
    '    else if ch is tab then',
    '      keystroke tab',
    '    else',
    '      keystroke ch',
    '    end if',
    '    if delaySeconds > 0 then',
    '      delay delaySeconds',
    '    end if',
    '  end repeat',
    'end tell',
    'return "ok"',
  ].join('\n');
}

function buildMenuSelectionAppleScript(options: {
  bundleId: string;
  processName: string;
  menuPath: string[];
  menuBar: MenuBarTarget;
  includeHidden: boolean;
  exactMatch: boolean;
}): string {
  const listEntries = escapeAppleScriptList(options.menuPath);
  const escapedProcess = escapeAppleScriptString(options.processName);
  const menuContainer = getMenuBarItemReference(options.menuBar);
  const matchOperator = options.exactMatch ? 'is' : 'contains';
  const includeHidden = options.includeHidden ? 'true' : 'false';

  return [
    `set targetMenuPath to {${listEntries}}`,
    `set targetProcess to "${escapedProcess}"`,
    `set includeHiddenMenus to ${includeHidden}`,
    'on matchesMenuItem(menuItem, targetName, exactMatch)',
    '  try',
    '    set itemName to name of menuItem as text',
    '  on error',
    '    return false',
    '  end try',
    '  if exactMatch then',
    '    return itemName is targetName',
    '  else',
    '    return itemName contains targetName',
    '  end if',
    'end matchesMenuItem',
    'tell application "System Events"',
    '  if not (exists application process targetProcess) then return false',
    '  tell application process targetProcess',
    `    set targetMenu to ${menuContainer}`,
    '    set currentMenu to menu of targetMenu',
    '    repeat with targetName in targetMenuPath',
    '      set foundItem to missing value',
    '      repeat with itemRef in menu items of currentMenu',
    '        if matchesMenuItem(itemRef, targetName, true) then',
    '          set foundItem to itemRef',
    '          exit repeat',
    '        else if includeHiddenMenus and matchesMenuItem(itemRef, targetName, false) then',
    '          set foundItem to itemRef',
    '          exit repeat',
    '        end if',
    '      end repeat',
    '      if foundItem is missing value then return false',
    '      if (count of targetMenuPath) = 1 then',
    '        click foundItem',
    '        return true',
    '      else',
    '        set currentMenu to menu of foundItem',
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

function getMenuBarItemReference(menuBar: MenuBarTarget): string {
  if (typeof menuBar === 'number' && Number.isFinite(menuBar)) {
    return `menu bar item ${menuBar}`;
  }
  if (menuBar === 'help') {
    return 'menu bar item "Help"';
  }
  return 'menu bar item 1';
}

function buildMenuStructureAppleScript(options: {
  bundleId: string;
  processName: string;
  menuBar: MenuBarTarget;
  includeHidden: boolean;
}): string {
  const escapedProcess = escapeAppleScriptString(options.processName);
  const includeHidden = options.includeHidden ? 'true' : 'false';
  const menuContainer = getMenuBarItemReference(options.menuBar);

  return [
    `set targetProcess to "${escapedProcess}"`,
    `set includeHiddenMenus to ${includeHidden}`,
    'on serializeMenu(menuRef, depth)',
    '  set output to ""',
    '  repeat with itemRef in menu items of menuRef',
    '    try',
    '      set itemName to name of itemRef as text',
    '    on error',
    '      set itemName to ""',
    '    end try',
    '    if itemName is not "" then',
    '      set enabledState to "true"',
    '      try',
    '        if enabled of itemRef is false then set enabledState to "false"',
    '      end try',
    '      set hasSubmenu to false',
    '      try',
    '        if (count of menu items of menu of itemRef) > 0 then set hasSubmenu to true',
    '      end try',
    '      if includeHiddenMenus or enabledState is "true" then',
    '        set output to output & depth & "|||" & itemName & "|||" & enabledState & "|||" & hasSubmenu & "\\n"',
    '        if hasSubmenu then',
    '          set output to output & my serializeMenu(menu of itemRef, depth + 1)',
    '        end if',
    '      end if',
    '    end if',
    '  end repeat',
    '  return output',
    'end serializeMenu',
    'tell application "System Events"',
    '  if not (exists application process targetProcess) then return ""',
    '  tell application process targetProcess',
    `    set rootMenu to ${menuContainer}`,
    '    return my serializeMenu(menu of rootMenu, 0)',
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
    const [depthRaw, name, enabledRaw, hasSubmenuRaw] = line.split('|||');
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

function buildAccessibilityTreeAppleScript(options: {
  bundleId: string;
  processName: string;
  windowId: number;
  maxDepth: number;
  includeAttributes: boolean;
}): string {
  const escapedProcess = escapeAppleScriptString(options.processName);
  const escapedBundle = escapeAppleScriptString(options.bundleId);
  const includeAttributes = options.includeAttributes ? 'true' : 'false';

  return [
    `set targetBundle to "${escapedBundle}"`,
    `set targetProcess to "${escapedProcess}"`,
    `set targetWindowId to ${options.windowId}`,
    `set maxDepth to ${options.maxDepth}`,
    `set includeAttributes to ${includeAttributes}`,
    'on escapeText(rawValue)',
    '  set textValue to rawValue as string',
    '  set textValue to my replaceText(textValue, "\\\\", "\\\\\\\\")',
    '  set textValue to my replaceText(textValue, "\"", "\\\\\"")',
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
    '    if targetWindow is missing value then',
    '      try',
    '        set targetWindow to front window',
    '      end try',
    '    end if',
    '    if targetWindow is missing value then',
    '      return "ERROR||window_not_found"',
    '    end if',
    '    set windowIdValue to 0',
    '    try',
    '      set windowIdValue to id of targetWindow',
    '    end try',
    '    set serializedTree to my serializeElement(targetWindow, 1)',
    '    return "OK||" & windowIdValue & "\\n" & serializedTree',
    '  end tell',
    'end tell',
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

function parseWindowIdentifier(identifier: string): number {
  const match = /window:(\d+)/.exec(identifier);
  if (!match) {
    return Math.floor(Math.random() * 1_000_000);
  }
  return parseInt(match[1], 10);
}

function normalizeBoolean(value: string): boolean {
  const normalized = value.trim().toLowerCase();
  return normalized === 'true' || normalized === 'yes' || normalized === 'ok';
}

async function sleep(milliseconds: number): Promise<void> {
  return await new Promise(resolve => setTimeout(resolve, milliseconds));
}
