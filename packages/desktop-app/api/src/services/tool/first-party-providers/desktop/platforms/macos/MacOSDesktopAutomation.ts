import { exec, execFile, spawn } from 'child_process';
import { promisify } from 'util';
import * as os from 'os';
import * as fs from 'fs';
import * as path from 'path';
import { getOpenWindows } from 'active-win';
import { IDesktopAutomation, AutomationMethod } from '../IDesktopAutomation';
import {
  DesktopWindow,
  DisplayInfo,
  ClickType,
  MenuSelectionRequest,
  MenuStructureRequest,
  MenuItemNode,
  MenuBarTarget,
  DesktopApplicationLaunchOptions,
  DesktopApplicationLaunchResult,
  RunningApplicationInfo,
  AccessibilityTreeRequest,
  AccessibilityTreeResponse,
} from '../../types';
import { ERROR_MESSAGES } from '../../constants';

const execAsync = promisify(exec);
const execFileAsync = promisify(execFile);

/**
 * Execute a command using spawn with proper stdio configuration to prevent hanging.
 * This is specifically needed for Hammerspoon CLI which hangs if stdin is piped.
 */
function execFileWithIgnoredStdin(
  file: string,
  args: string[],
  options: { timeout?: number } = {}
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, {
      stdio: ['ignore', 'pipe', 'pipe'], // CRITICAL: ignore stdin
    });

    let stdout = '';
    let stderr = '';
    let timedOut = false;

    const timer = options.timeout
      ? setTimeout(() => {
          timedOut = true;
          child.kill('SIGTERM');
        }, options.timeout)
      : null;

    child.stdout.on('data', (data) => {
      stdout += data.toString();
    });

    child.stderr.on('data', (data) => {
      stderr += data.toString();
    });

    child.on('error', (error) => {
      if (timer) clearTimeout(timer);
      reject(error);
    });

    child.on('exit', (code, signal) => {
      if (timer) clearTimeout(timer);

      if (timedOut) {
        reject(
          Object.assign(new Error(`Command timed out after ${options.timeout}ms`), {
            code: null,
            signal: 'SIGTERM',
            killed: true,
            timedOut: true,
          })
        );
        return;
      }

      if (code === 0) {
        resolve({ stdout, stderr });
      } else {
        reject(
          Object.assign(new Error(`Command failed: ${file} ${args.join(' ')}`), {
            code,
            signal,
            stdout,
            stderr,
          })
        );
      }
    });
  });
}

/**
 * macOS-specific desktop automation implementation
 * Uses Hammerspoon for all automation actions.
 */
export class MacOSDesktopAutomation implements IDesktopAutomation {
  private prewarmPromise: Promise<void> | null = null;
  private hammerspoonAvailable: boolean | null = null;
  private hammerspoonCliPath: string | null = null;
  private hammerspoonEnsurePromise: Promise<void> | null = null;
  private lastHammerspoonEnsure = 0;
  private lastHammerspoonHealthy = 0;
  private hammerspoonUiSuppressed = false;
  private suppressConsolePromise: Promise<void> | null = null;
  private runningAppsHelperChecked = false;
  private runningAppsHelperPath: string | null = null;
  private appleScriptPromptShown = false;

  constructor() {
    void this.prewarm().catch(error => {
      console.warn('⚠️  [MacOSAutomation] Initial Hammerspoon prewarm failed:', error);
    });
  }

  async prewarm(): Promise<void> {
    if (this.prewarmPromise) {
      return this.prewarmPromise;
    }

    const task = this.ensureHammerspoonReady();
    this.prewarmPromise = task.finally(() => {
      this.prewarmPromise = null;
    });
    return this.prewarmPromise;
  }

  private async ensureHammerspoonReady(): Promise<void> {
    await this.installHammerspoonCliIfNeeded();
    await this.ensureHammerspoonRunning(true);
    const available = await this.hasHammerspoon();
    if (!available) {
      throw new Error(
        `${ERROR_MESSAGES.HAMMERSPOON_NOT_FOUND}. Install Hammerspoon from https://www.hammerspoon.org and ensure the CLI is available.`
      );
    }

    // Run a lightweight validation command to keep the message port warm.
    await this.executeHammerspoonLua('return "ok"', 6000);
    await this.suppressHammerspoonConsole().catch(() => undefined);
  }

  /**
   * Check if Hammerspoon's CLI is installed and available
   */
  private async hasHammerspoon(): Promise<boolean> {
    if (this.hammerspoonAvailable !== null) {
      console.log(
        '🔍 [MacOSAutomation] Cached Hammerspoon availability:',
        this.hammerspoonAvailable
      );
      return this.hammerspoonAvailable;
    }

    // Try default command first
    if (await this.tryHammerspoonCommand('hs')) {
      this.hammerspoonCliPath = 'hs';
      this.hammerspoonAvailable = true;
      console.log('✅ [MacOSAutomation] Hammerspoon CLI is available via PATH');
      return true;
    }

    // Check for common install locations
    const cliPath = this.resolveHammerspoonCliPath();
    if (cliPath) {
      console.log(`🔍 [MacOSAutomation] Evaluating Hammerspoon CLI candidate at ${cliPath}`);
      this.hammerspoonCliPath = cliPath;
      if (await this.tryHammerspoonCommand(cliPath)) {
        this.hammerspoonAvailable = true;
        console.log(`✅ [MacOSAutomation] Hammerspoon CLI detected at ${cliPath}`);
        return true;
      }
      console.warn(
        `⚠️  [MacOSAutomation] Hammerspoon CLI located at ${cliPath} but handshake failed. Falling back to other automation methods.`
      );
      this.hammerspoonAvailable = false;
      this.hammerspoonCliPath = null;
      return false;
    }

    this.hammerspoonAvailable = false;
    this.hammerspoonCliPath = null;
    console.log(
      'ℹ️  [MacOSAutomation] Hammerspoon CLI not found - falling back to other automation methods'
    );
    return false;
  }

  private resolveHammerspoonCliPath(): string | null {
    const home = os.homedir();
    const candidates = [
      path.join(home, '.local', 'bin', 'hs'),
      path.join(home, '.aglit-ai', 'bin', 'hs'),
      '/usr/local/bin/hs',
      '/opt/homebrew/bin/hs',
      '/Applications/Hammerspoon.app/Contents/Frameworks/hs/hs',
      path.join(home, 'Applications', 'Hammerspoon.app', 'Contents/Frameworks/hs/hs'),
      '/Applications/Hammerspoon.app/Contents/Resources/extensions/hs/cli/hs',
      path.join(home, 'Applications', 'Hammerspoon.app', 'Contents/Resources/extensions/hs/cli/hs'),
    ];

    for (const candidate of candidates) {
      try {
        if (fs.existsSync(candidate)) {
          return candidate;
        }
      } catch (error) {
        // ignore access errors and continue
      }
    }

    return null;
  }

  private async tryHammerspoonCommand(commandPath: string): Promise<boolean> {
    console.log(
      `🔄 [MacOSAutomation] tryHammerspoonCommand: Starting attempt with ${commandPath} (cwd: ${process.cwd()})`
    );

    await this.ensureHammerspoonRunning();

    const attempt = async (): Promise<{ success: boolean; retryable: boolean }> => {
      try {
        console.log(`🔄 [MacOSAutomation] tryHammerspoonCommand: Executing test command`);
        await execFileWithIgnoredStdin(commandPath, ['-c', 'return "ok"'], { timeout: 3500 });
        console.log(`✅ [MacOSAutomation] tryHammerspoonCommand: Test command succeeded`);
        return { success: true, retryable: false };
      } catch (error: any) {
        const stderr = typeof error?.stderr === 'string' ? error.stderr.trim() : '';
        const stdout = typeof error?.stdout === 'string' ? error.stdout.trim() : '';
        console.log(`❌ [MacOSAutomation] tryHammerspoonCommand: Test command failed`, {
          message: error?.message,
          code: error?.code,
          signal: error?.signal,
          stderr,
          stdout,
        });
        const lowerStderr = stderr.toLowerCase();
        const isIpcError =
          lowerStderr.includes('message port') ||
          lowerStderr.includes('ipc') ||
          lowerStderr.includes('connection invalid');

        if (isIpcError && process.platform === 'darwin') {
          console.log(
            `🔄 [MacOSAutomation] tryHammerspoonCommand: IPC error detected, ensuring Hammerspoon running`
          );
          await this.ensureHammerspoonRunning(true);
          await new Promise(resolve => setTimeout(resolve, 120));
          return { success: false, retryable: true };
        }

        const timedOut = Boolean(error?.timedOut) || error?.signal === 'SIGTERM';
        if (timedOut) {
          return { success: false, retryable: true };
        }

        return { success: false, retryable: false };
      }
    };

    console.log(`🔄 [MacOSAutomation] tryHammerspoonCommand: First attempt`);
    const firstAttempt = await attempt();
    if (firstAttempt.success) {
      return true;
    }
    if (!firstAttempt.retryable) {
      return false;
    }

    console.log(
      `🔄 [MacOSAutomation] tryHammerspoonCommand: First attempt failed, starting retries with delays`
    );
    for (const delay of [250, 600, 1500]) {
      console.log(`🔄 [MacOSAutomation] tryHammerspoonCommand: Retry with ${delay}ms delay`);
      if (delay > 0) {
        await new Promise(resolve => setTimeout(resolve, delay));
      }
      const { success, retryable } = await attempt();
      if (success) {
        return true;
      }
      if (!retryable) {
        break;
      }
    }

    console.log(`❌ [MacOSAutomation] tryHammerspoonCommand: All attempts failed`);
    return false;
  }

  private async ensureHammerspoonRunning(force: boolean = false): Promise<void> {
    if (process.platform !== 'darwin') {
      return;
    }

    if (this.hammerspoonEnsurePromise) {
      await this.hammerspoonEnsurePromise;
      return;
    }

    const elapsed = Date.now() - this.lastHammerspoonEnsure;
    const sinceHealthy = Date.now() - this.lastHammerspoonHealthy;
    if (!force) {
      if (elapsed >= 0 && elapsed < 4000) {
        return;
      }
      if (this.hammerspoonAvailable && sinceHealthy >= 0 && sinceHealthy < 15000) {
        return;
      }
    }

    this.hammerspoonEnsurePromise = (async () => {
      try {
        await execAsync('open -g -a Hammerspoon');
        await new Promise(resolve => setTimeout(resolve, 120));
        await this.hasHammerspoon().catch(() => {
          // Discovery may fail if CLI not ready yet; allow subsequent retries.
        });
        this.lastHammerspoonEnsure = Date.now();
        this.lastHammerspoonHealthy = Date.now();

        await this.suppressHammerspoonConsole(true).catch(error => {
          console.debug('ℹ️  [MacOSAutomation] Console suppression skipped:', error);
        });
      } catch (error) {
        this.lastHammerspoonEnsure = 0;
        console.debug('ℹ️  [MacOSAutomation] Failed to ensure Hammerspoon is running:', error);
      } finally {
        this.hammerspoonEnsurePromise = null;
      }
    })();

    await this.hammerspoonEnsurePromise;
  }

  private quoteForShell(value: string): string {
    if (!value || /^[0-9A-Za-z_./-]+$/.test(value)) {
      return value || '';
    }

    return `'${value.replace(/'/g, "'\"'\"'")}'`;
  }

  private escapeForShell(script: string): string {
    return `'${script.replace(/'/g, "'\"'\"'")}'`;
  }

  private escapeAppleScriptString(value: string): string {
    return value
      .replace(/\\/g, '\\\\')
      .replace(/"/g, '\\"')
      .replace(/\n/g, '\\n')
      .replace(/\r/g, '\\r')
      .replace(/\t/g, '\\t');
  }

  private escapeLuaString(value: string): string {
    return value
      .replace(/\\/g, '\\\\')
      .replace(/"/g, '\\"')
      .replace(/\n/g, '\\n')
      .replace(/\r/g, '\\r')
      .replace(/\t/g, '\\t');
  }

  // IDesktopAutomation interface implementation

  async click(x: number, y: number, clickType: ClickType): Promise<void> {
    await this.prewarm();
    if (!(await this.hasHammerspoon())) {
      throw new Error(ERROR_MESSAGES.HAMMERSPOON_NOT_FOUND);
    }
    await this.performHammerspoonClick(x, y, clickType);
  }

  async type(text: string, delay: number = 0): Promise<void> {
    await this.prewarm();
    if (!(await this.hasHammerspoon())) {
      throw new Error(ERROR_MESSAGES.HAMMERSPOON_NOT_FOUND);
    }
    await this.performHammerspoonType(text, delay);
  }

  async moveCursor(x: number, y: number): Promise<void> {
    await this.prewarm();
    if (!(await this.hasHammerspoon())) {
      throw new Error(ERROR_MESSAGES.HAMMERSPOON_NOT_FOUND);
    }
    const lua = `
      local point = { x = ${x}, y = ${y} }
      hs.mouse.absolutePosition(point)
      return "ok"
    `;
    await this.executeHammerspoon(lua);
  }

  async scroll(amount: number, direction: 'up' | 'down' | 'left' | 'right'): Promise<void> {
    await this.prewarm();
    if (!(await this.hasHammerspoon())) {
      throw new Error(ERROR_MESSAGES.HAMMERSPOON_NOT_FOUND);
    }
    const dirMap = { up: '0', down: '1', left: '2', right: '3' };
    const lua = `
      hs.eventtap.event.newScrollEvent({0, ${amount}}, {}, '${dirMap[direction]}'):post()
      return "ok"
    `;
    await this.executeHammerspoon(lua);
  }

  async drag(fromX: number, fromY: number, toX: number, toY: number): Promise<void> {
    await this.prewarm();
    if (!(await this.hasHammerspoon())) {
      throw new Error(ERROR_MESSAGES.HAMMERSPOON_NOT_FOUND);
    }
    const lua = `
      local from = { x = ${fromX}, y = ${fromY} }
      local to = { x = ${toX}, y = ${toY} }
      hs.eventtap.event.newMouseEvent(hs.eventtap.event.types.leftMouseDown, from):post()
      hs.timer.usleep(50000)
      hs.mouse.absolutePosition(to)
      hs.timer.usleep(50000)
      hs.eventtap.event.newMouseEvent(hs.eventtap.event.types.leftMouseUp, to):post()
      return "ok"
    `;
    await this.executeHammerspoon(lua);
  }

  async getWindows(bundleId?: string): Promise<DesktopWindow[]> {
    await this.prewarm();
    let mappedWindows: DesktopWindow[] = [];
    let activeWinError: Error | null = null;

    try {
      const windows = await getOpenWindows();
      const normalizedBundle = bundleId ? bundleId.toLowerCase() : null;

      mappedWindows = windows
        .map((win, index): DesktopWindow => {
          const ownerBundleId = (win.owner as any)?.bundleId ?? '';
          return {
            id: win.id,
            title: win.title,
            bundleId: ownerBundleId || bundleId || '',
            ownerName: win.owner.name,
            ownerPath: (win.owner as any)?.path,
            ownerProcessId: win.owner.processId,
            bounds: win.bounds,
            isFrontmost: index === 0,
            memoryUsage: win.memoryUsage,
            platform: (win as any)?.platform,
          };
        })
        .filter(window => {
          if (!normalizedBundle) {
            return true;
          }
          const windowBundle = (window.bundleId || '').toLowerCase();
          return (
            windowBundle === normalizedBundle ||
            windowBundle.includes(normalizedBundle) ||
            normalizedBundle.includes(windowBundle)
          );
        });
    } catch (error) {
      activeWinError = error as Error;
      console.error('❌ [MacOSAutomation] active-win failed to list windows:', error);

      // Check if this is a permissions error
      const errorMsg = String(error).toLowerCase();
      if (errorMsg.includes('permission') || errorMsg.includes('access') || errorMsg.includes('denied')) {
        console.error(
          '❌ [MacOSAutomation] Screen Recording permission may be denied. ' +
          'Go to System Settings > Privacy & Security > Screen Recording and enable Aglit AI.'
        );
      }
    }

    if (mappedWindows.length > 0) {
      return mappedWindows;
    }

    // Try AppleScript fallback
    console.log('⚠️ [MacOSAutomation] active-win returned no windows, trying AppleScript fallback...');
    const fallback = await this.getWindowsFromAppleScript(bundleId);
    if (fallback.length > 0) {
      console.log(`✅ [MacOSAutomation] AppleScript fallback found ${fallback.length} window(s)`);
      return fallback;
    }

    // If both methods failed, log helpful error
    if (activeWinError) {
      console.error(
        '❌ [MacOSAutomation] Both active-win and AppleScript failed to find windows. ' +
        'Ensure Screen Recording and Accessibility permissions are granted in System Settings > Privacy & Security.'
      );
    }

    return mappedWindows;
  }

  private async getWindowsFromAppleScript(bundleId?: string): Promise<DesktopWindow[]> {
    const escapedBundle = this.escapeAppleScriptString(bundleId ?? '');
    const script = `
set targetBundle to "${escapedBundle}"
set output to ""
set lineSep to "\\n"
tell application "System Events"
  set frontProcName to ""
  try
    set frontProcName to name of first process whose frontmost is true
  end try
  set procList to every process whose background only is false
  repeat with proc in procList
    set procName to ""
    try
      set procName to name of proc as text
    end try
    if procName is not "" then
      set procBundleId to ""
      try
        set procBundleId to bundle identifier of proc
      end try
      if targetBundle = "" or (procBundleId is not "" and procBundleId = targetBundle) then
        set isFrontProc to (procName = frontProcName)
        set winIndex to 0
        repeat with winRef in windows of proc
          set winIndex to winIndex + 1
          set winTitle to ""
          try
            set winTitle to name of winRef as text
          end try
          set winId to ""
          try
            set winId to id of winRef as text
          end try
          set pos to {0, 0}
          set sizeVals to {0, 0}
          try
            set pos to position of winRef
            set sizeVals to size of winRef
          end try
          set xPos to item 1 of pos
          set yPos to item 2 of pos
          set wWidth to item 1 of sizeVals
          set wHeight to item 2 of sizeVals
          set output to output & procName & "|||" & procBundleId & "|||" & winId & "|||" & winTitle & "|||" & isFrontProc & "|||" & winIndex & "|||" & xPos & "|||" & yPos & "|||" & wWidth & "|||" & wHeight & lineSep
        end repeat
      end if
    end if
  end repeat
end tell
return output
    `;

    try {
      const result = await this.executeAppleScript(script, 5000);
      const lines = result
        .split('\n')
        .map(line => line.trim())
        .filter(Boolean);

      const windows: DesktopWindow[] = [];
      for (const line of lines) {
        const [
          procName = '',
          procBundleId = '',
          windowIdRaw = '',
          title = '',
          frontFlag = 'false',
          indexRaw = '0',
          xRaw = '0',
          yRaw = '0',
          widthRaw = '0',
          heightRaw = '0',
        ] = line.split('|||');

        if (!procName) {
          continue;
        }

        const parsedId = Number.parseInt(windowIdRaw, 10);
        const id =
          Number.isFinite(parsedId) && !Number.isNaN(parsedId)
            ? parsedId
            : this.generateWindowFallbackId(`${procBundleId}:${procName}:${title}:${indexRaw}`);

        const winIndex = Number.parseInt(indexRaw, 10) || 0;
        const isFrontmost = frontFlag === 'true' && winIndex <= 1;

        windows.push({
          id,
          title,
          bundleId: procBundleId || bundleId || '',
          ownerName: procName,
          ownerPath: undefined,
          ownerProcessId: undefined,
          bounds: {
            x: Number.parseFloat(xRaw) || 0,
            y: Number.parseFloat(yRaw) || 0,
            width: Number.parseFloat(widthRaw) || 0,
            height: Number.parseFloat(heightRaw) || 0,
          },
          isFrontmost,
          memoryUsage: undefined,
          platform: 'macos',
        });
      }

      return windows;
    } catch (error) {
      console.warn('⚠️  [MacOSAutomation] AppleScript window enumeration failed:', error);
      return [];
    }
  }

  async focusWindow(windowId: number, bundleId: string, processName?: string): Promise<boolean> {
    await this.prewarm();
    const hasHammerspoon = await this.hasHammerspoon();
    if (hasHammerspoon) {
      try {
        const lua = `
          local json = require("hs.json")
          local bundleId = "${this.escapeLuaString(bundleId)}"
          local targetId = ${windowId}
          local app = nil
          if bundleId ~= "" then
            app = hs.application.get(bundleId)
          end
          if not app and ${processName ? 'true' : 'false'} then
            app = hs.application.get("${this.escapeLuaString(processName ?? '')}")
          end
          if not app then
            return json.encode({ success = false, reason = "app_not_found" })
          end
          local windows = app:allWindows()
          for _, win in ipairs(windows) do
            if win:id() == targetId then
              win:focus()
              hs.timer.usleep(150000)
              return json.encode({ success = true })
            end
          end
          local mainWindow = app:mainWindow()
          if mainWindow then
            mainWindow:focus()
            hs.timer.usleep(150000)
            if mainWindow:id() == targetId then
              return json.encode({ success = true })
            end
          end
          return json.encode({ success = false, reason = "window_not_found" })
        `;
        const response = await this.executeHammerspoon(lua, 7000);
        if (response) {
          const parsed = JSON.parse(response) as { success?: boolean; reason?: string };
          if (parsed?.success) {
            console.log(`✅ [MacOSAutomation] Focused window ${windowId} for ${bundleId}`);
            return true;
          }
          console.warn(
            `⚠️ [MacOSAutomation] Hammerspoon could not focus window ${windowId}:`,
            parsed?.reason || 'unknown'
          );
        }
      } catch (error: any) {
        console.warn(
          `⚠️ [MacOSAutomation] Hammerspoon focus failed for window ${windowId}:`,
          error?.message || error
        );
      }
    }

    if (!processName) {
      console.warn(
        `⚠️ [MacOSAutomation] Cannot focus window ${windowId} for ${bundleId} - missing process name`
      );
      return false;
    }

    const safeProcessName = this.escapeAppleScriptString(processName || '');

    const script = `
      set targetWindowId to ${windowId}
      tell application id "${bundleId}" to activate
      delay 0.15
      tell application "System Events"
        if not (exists application process "${safeProcessName}") then
          return false
        end if
        tell application process "${safeProcessName}"
          repeat with w in windows
            try
              if id of w is targetWindowId then
                perform action "AXRaise" of w
                set frontmost to true
                return true
              end if
            end try
          end repeat
        end tell
      end tell
      return false
    `.trim();

    try {
      const escapedScript = script.replace(/'/g, `'\\''`);
      const { stdout } = await execAsync(`osascript -e '${escapedScript}'`, { timeout: 7000 });
      const result = stdout.trim().toLowerCase();
      const focused = result === 'true';
      if (focused) {
        console.log(
          `✅ [MacOSAutomation] Focused window ${windowId} for ${processName || bundleId}`
        );
      } else {
        console.warn(
          `⚠️ [MacOSAutomation] Could not focus window ${windowId} for ${processName || bundleId}`
        );
      }
      return focused;
    } catch (error) {
      console.warn(
        `⚠️ [MacOSAutomation] Failed to focus window ${windowId} for ${processName || bundleId}:`,
        (error as Error)?.message || error
      );
      return false;
    }
  }

  async setWindowBounds(
    windowId: number,
    bundleId: string,
    bounds: { x: number; y: number; width: number; height: number }
  ): Promise<boolean> {
    const hasHammerspoon = await this.hasHammerspoon();
    if (!hasHammerspoon) {
      console.warn(`⚠️ [MacOSAutomation] setWindowBounds requires Hammerspoon - not available`);
      return false;
    }

    try {
      const lua = `
        local json = require("hs.json")
        local bundleId = "${this.escapeLuaString(bundleId)}"
        local targetId = ${windowId}
        local x = ${bounds.x}
        local y = ${bounds.y}
        local w = ${bounds.width}
        local h = ${bounds.height}

        local app = hs.application.get(bundleId)
        if not app then
          return json.encode({ success = false, reason = "app_not_found" })
        end

        local windows = app:allWindows()
        for _, win in ipairs(windows) do
          if win:id() == targetId then
            -- Set position and size
            local frame = win:frame()
            frame.x = x
            frame.y = y
            frame.w = w
            frame.h = h
            win:setFrame(frame)
            hs.timer.usleep(100000)
            return json.encode({ success = true })
          end
        end

        return json.encode({ success = false, reason = "window_not_found" })
      `;

      const response = await this.executeHammerspoon(lua, 5000);
      if (response) {
        const parsed = JSON.parse(response) as { success?: boolean; reason?: string };
        if (parsed?.success) {
          console.log(
            `✅ [MacOSAutomation] Set window ${windowId} bounds: ` +
              `(${bounds.x}, ${bounds.y}, ${bounds.width}×${bounds.height})`
          );
          return true;
        }
        console.warn(
          `⚠️ [MacOSAutomation] Could not set window ${windowId} bounds:`,
          parsed?.reason || 'unknown'
        );
      }
      return false;
    } catch (error: any) {
      console.warn(
        `⚠️ [MacOSAutomation] Failed to set window ${windowId} bounds:`,
        error?.message || error
      );
      return false;
    }
  }

  async getDisplays(): Promise<DisplayInfo[]> {
    await this.prewarm();
    try {
      const { stdout } = await execAsync('system_profiler SPDisplaysDataType -json');
      const data = JSON.parse(stdout);

      const displays: DisplayInfo[] = [];
      let displayId = 1;
      let offsetX = 0;

      // Parse display information from system profiler
      const displaysData = data.SPDisplaysDataType?.[0]?.spdisplays_ndrvs || [];

      for (const display of displaysData) {
        const resolution = display._spdisplays_resolution || 'Unknown';
        const [widthStr, heightStr] = resolution.split(' x ').map((s: string) => s.trim());
        const width = parseInt(widthStr) || 1920;
        const height = parseInt(heightStr) || 1080;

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
        displayId++;
      }

      // If no displays found, return a default primary display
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
      // Return default display on error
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
    await this.prewarm();
    const hasHammerspoon = await this.hasHammerspoon();
    if (hasHammerspoon) {
      const lua = `
        local pos = hs.mouse.absolutePosition()
        return string.format("%d,%d", pos.x, pos.y)
      `;
      const result = await this.executeHammerspoon(lua);
      const [x, y] = result.split(',').map(Number);
      return { x, y };
    }

    // Fallback to AppleScript
    const script = `
      tell application "System Events"
        set mousePos to (do shell script "echo $(osascript -e 'tell application \\"System Events\\" to return {item 1 of (get position of mouse), item 2 of (get position of mouse)}')")
        return mousePos
      end tell
    `;
    const result = await this.executeAppleScript(script);
    const [x, y] = result.split(',').map(s => parseInt(s.trim()));
    return { x, y };
  }

  async selectMenuItem(request: MenuSelectionRequest): Promise<boolean> {
    await this.prewarm();
    if (!request || !Array.isArray(request.menuPath) || request.menuPath.length === 0) {
      throw new Error('menuPath must contain at least one entry');
    }

    const bundleId = request.bundleId ?? '';
    const processName = await this.resolveProcessName(bundleId, request.processName);
    const menuPath = request.menuPath.filter(Boolean).map(name => name.trim());
    const normalizedMenuBar = this.normalizeMenuBarTarget(request.menuBar, processName);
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

    const useHammerspoon =
      normalizedMenuBar === 'app' && Boolean(bundleId) && (await this.hasHammerspoon());

    if (useHammerspoon) {
      try {
        const lua = this.buildMenuSelectionLua({ bundleId, processName, menuPath });
        const result = await this.executeHammerspoon(lua, timeout);
        if (result === 'true' || result === 'ok') {
          console.log(
            `✅ [MacOSAutomation] Menu path ${menuPath.join(' > ')} selected via Hammerspoon`
          );
          return true;
        }
        console.warn(
          `⚠️  [MacOSAutomation] Hammerspoon reported failure selecting menu path ${menuPath.join(' > ')}`
        );
      } catch (error: any) {
        console.warn(
          `⚠️  [MacOSAutomation] Hammerspoon menu selection failed (${menuPath.join(' > ')}):`,
          error?.message || error
        );
      }
    }

    try {
      const script = this.buildMenuSelectionAppleScript({
        bundleId,
        processName,
        menuPath,
        menuBar: normalizedMenuBar,
        includeHidden: request.includeHidden ?? false,
        exactMatch: request.exactMatch ?? true,
      });
      const result = await this.executeAppleScript(script, timeout);
      const normalized = result.trim().toLowerCase();
      const success = normalized === 'true' || normalized === 'ok';
      if (success) {
        console.log(
          `✅ [MacOSAutomation] Menu path ${menuPath.join(' > ')} selected via AppleScript`
        );
      } else {
        console.warn(
          `⚠️  [MacOSAutomation] AppleScript reported failure selecting menu path ${menuPath.join(' > ')}`
        );
      }
      return success;
    } catch (error: any) {
      console.error(
        `❌ [MacOSAutomation] AppleScript menu selection error (${menuPath.join(' > ')}):`,
        error?.message || error
      );
      return false;
    }
  }

  async getMenuStructure(request: MenuStructureRequest): Promise<MenuItemNode[]> {
    await this.prewarm();
    const bundleId = request.bundleId ?? '';
    const processName = await this.resolveProcessName(bundleId, request.processName);
    const normalizedMenuBar = this.normalizeMenuBarTarget(request.menuBar, processName);
    const timeout = request.timeoutMs ?? 5000;

    if (!processName) {
      console.warn('⚠️  [MacOSAutomation] Missing process name for menu inspection');
      return [];
    }

    const useHammerspoon = normalizedMenuBar === 'app' && bundleId && (await this.hasHammerspoon());

    if (useHammerspoon) {
      try {
        const lua = this.buildMenuStructureLua({
          bundleId,
          processName,
          maxDepth: request.maxDepth,
        });
        const json = await this.executeHammerspoon(lua, timeout);
        if (json) {
          return this.transformHammerspoonMenuJson(json, request.maxDepth);
        }
      } catch (error: any) {
        console.warn(
          `⚠️  [MacOSAutomation] Hammerspoon menu inspection failed:`,
          error?.message || error
        );
      }
    }

    try {
      const script = this.buildMenuStructureAppleScript({
        processName,
        menuBar: normalizedMenuBar,
        maxDepth: request.maxDepth ?? 1,
      });
      const result = await this.executeAppleScript(script, timeout);
      return this.transformAppleScriptMenuStructure(result, request.maxDepth ?? 1);
    } catch (error: any) {
      console.error(
        `❌ [MacOSAutomation] AppleScript menu inspection error:`,
        error?.message || error
      );
      return [];
    }
  }

  async isAvailable(): Promise<boolean> {
    return process.platform === 'darwin';
  }

  getAutomationMethod(): string {
    return 'hammerspoon';
  }

  getAppIdentifierFromWindow(window: DesktopWindow): string {
    return window.bundleId || window.ownerName || '';
  }

  async isHammerspoonAvailable(): Promise<boolean> {
    await this.prewarm();
    return await this.hasHammerspoon();
  }

  async runHammerspoon(lua: string, timeoutMs: number = 5000): Promise<string> {
    await this.prewarm();
    return await this.executeHammerspoon(lua, timeoutMs);
  }

  async openApplication(
    options: DesktopApplicationLaunchOptions
  ): Promise<DesktopApplicationLaunchResult> {
    await this.prewarm();
    const hasHammerspoon = await this.hasHammerspoon();
    if (!hasHammerspoon) {
      throw new Error(ERROR_MESSAGES.HAMMERSPOON_NOT_FOUND);
    }

    const bundleId = (options.bundleId ?? '').trim();
    const appName = (options.appName ?? '').trim();
    if (!bundleId && !appName) {
      throw new Error('Either bundleId or appName is required to open an application');
    }

    const waitForLaunch = options.waitForLaunch !== false;
    const activate = options.activate !== false;
    const timeoutMs = options.timeoutMs ?? 5000;
    const timeoutSeconds = Math.max(timeoutMs / 1000, 1);

    const lua = `
      local json = require("hs.json")
      local bundleId = "${this.escapeLuaString(bundleId)}"
      local appName = "${this.escapeLuaString(appName)}"
      local waitForLaunch = ${waitForLaunch ? 'true' : 'false'}
      local activate = ${activate ? 'true' : 'false'}
      local timeoutSeconds = ${timeoutSeconds}

      local function getApp()
        if bundleId ~= "" then
          local app = hs.application.get(bundleId)
          if app then return app end
          local apps = hs.application.applicationsForBundleID(bundleId)
          if apps and #apps > 0 then
            return apps[1]
          end
        end
        if appName ~= "" then
          local app = hs.application.get(appName)
          if app then return app end
        end
        return nil
      end

      local result = {
        success = false,
        message = nil,
        alreadyRunning = false,
        launchConfirmed = false,
        frontmost = nil,
        timedOut = false,
      }

      local app = getApp()
      if app then
        result.alreadyRunning = true
      else
        local launched = false
        if bundleId ~= "" and hs.application.launchOrFocusByBundleID then
          launched = hs.application.launchOrFocusByBundleID(bundleId) or false
        end
        if not launched and appName ~= "" then
          launched = hs.application.launchOrFocus(appName) or false
        end
        if not launched and bundleId ~= "" then
          launched = hs.application.launchOrFocus(bundleId) or false
        end
        result.launchCommandIssued = launched
      end

      local deadline = hs.timer.secondsSinceEpoch() + timeoutSeconds
      if waitForLaunch then
        repeat
          hs.timer.usleep(200000)
          app = getApp()
          if app then break end
        until hs.timer.secondsSinceEpoch() > deadline
      else
        if not app then
          app = getApp()
        end
      end

      if app then
        result.success = true
        result.bundleId = app:bundleID()
        result.appName = app:name()
        if activate then
          app:activate(true)
          hs.timer.usleep(200000)
        end
        result.frontmost = app:isFrontmost()
        result.launchConfirmed = true
      else
        result.success = false
        result.timedOut = waitForLaunch
        if waitForLaunch then
          result.message = "Application launch timed out"
        else
          result.message = "Application did not appear to launch"
        end
      end

      return json.encode(result)
    `;

    const output = await this.executeHammerspoon(lua, timeoutMs);
    if (!output) {
      return {
        success: false,
        message: 'Hammerspoon returned no data while launching application',
      };
    }

    try {
      const parsed = JSON.parse(output) as DesktopApplicationLaunchResult;
      return parsed;
    } catch (error) {
      console.warn('⚠️  [MacOSAutomation] Failed to parse Hammerspoon launch output:', output);
      return {
        success: false,
        message: 'Failed to parse Hammerspoon launch response',
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  private getRunningApplicationsHelperPath(): string | null {
    if (this.runningAppsHelperChecked) {
      return this.runningAppsHelperPath;
    }
    this.runningAppsHelperChecked = true;

    if (process.platform !== 'darwin') {
      return null;
    }

    const candidates: string[] = [];

    const envPath = process.env.AGLIT_DESKTOP_HELPER_PATH;
    if (envPath && fs.existsSync(envPath)) {
      candidates.push(envPath);
    }

    candidates.push(path.join(__dirname, 'bin', 'running-applications'));

    // Walk upward from current directory to find dist-electron folder during development.
    let probeDir = __dirname;
    for (let i = 0; i < 8; i += 1) {
      const candidate = path.join(
        probeDir,
        'dist-electron',
        'desktop-app',
        'electron',
        'bin',
        'running-applications'
      );
      if (fs.existsSync(candidate)) {
        candidates.push(candidate);
        break;
      }
      const parent = path.dirname(probeDir);
      if (parent === probeDir) {
        break;
      }
      probeDir = parent;
    }

    const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;

    if (resourcesPath) {
      candidates.push(
        path.join(
          resourcesPath,
          'dist-electron',
          'desktop-app',
          'electron',
          'bin',
          'running-applications'
        ),
        path.join(
          resourcesPath,
          'app.asar.unpacked',
          'dist-electron',
          'desktop-app',
          'electron',
          'bin',
          'running-applications'
        ),
        path.join(resourcesPath, 'bin', 'running-applications')
      );
    }

    for (const candidate of candidates) {
      try {
        if (fs.existsSync(candidate)) {
          this.runningAppsHelperPath = candidate;
          break;
        }
      } catch {
        // ignore access errors
      }
    }

    if (!this.runningAppsHelperPath) {
      console.warn(
        '⚠️  [MacOSAutomation] macOS helper binary "running-applications" not found; using scripting fallbacks.'
      );
    }

    return this.runningAppsHelperPath;
  }

  async closeApplication(bundleId: string): Promise<void> {
    await this.prewarm();
    const hasHammerspoon = await this.hasHammerspoon();
    if (!hasHammerspoon) {
      throw new Error(ERROR_MESSAGES.HAMMERSPOON_NOT_FOUND);
    }

    const lua = `
      local bundleId = "${this.escapeLuaString(bundleId)}"

      local app = hs.application.get(bundleId)
      if not app then
        local apps = hs.application.applicationsForBundleID(bundleId)
        if apps and #apps > 0 then
          app = apps[1]
        end
      end

      if app then
        app:kill()
        return "success"
      else
        return "not_running"
      end
    `;

    const result = await this.executeHammerspoon(lua);
    const trimmed = (result ?? '').trim();

    if (trimmed === 'not_running') {
      console.warn(`⚠️ [MacOSDesktopAutomation] Application ${bundleId} is not running`);
    } else if (trimmed === 'success') {
      console.log(`✅ [MacOSDesktopAutomation] Successfully closed application: ${bundleId}`);
    }
  }

  async listRunningApplications(): Promise<RunningApplicationInfo[]> {
    await this.prewarm();
    const helperPath = this.getRunningApplicationsHelperPath();
    if (helperPath) {
      try {
        const { stdout } = await execFileAsync(helperPath, { timeout: 5000 });
        const parsed = JSON.parse(stdout);
        if (Array.isArray(parsed)) {
          const mapped = parsed
            .filter(item => item && typeof item.name === 'string')
            .map(item => ({
              name: item.name as string,
              bundleId:
                typeof item.bundleId === 'string' && item.bundleId.length > 0
                  ? (item.bundleId as string)
                  : undefined,
              frontmost: Boolean(item.active),
              hidden: Boolean(item.hidden),
            }));
          if (mapped.length > 0) {
            return mapped;
          }
        }
      } catch (error) {
        console.warn(
          '⚠️  [MacOSAutomation] Helper list applications failed, falling back to scripting:',
          error
        );
      }
    }

    if (await this.hasHammerspoon()) {
      try {
        const lua = `
          local json = require("hs.json")
          local results = {}
          local frontApp = hs.application.frontmostApplication()
          local frontPID = frontApp and frontApp:pid() or nil
          for _, app in ipairs(hs.application.runningApplications()) do
            local name = app:name()
            if name and name ~= "" then
              local isStandard = app.isStandard and app:isStandard()
              if isStandard == nil then isStandard = true end
              local isHidden = app.isHidden and app:isHidden()
              if isHidden == nil then isHidden = false end
              if isStandard and not isHidden then
                local entry = {
                  name = name,
                  frontmost = frontPID ~= nil and app:pid() == frontPID or false,
                  hidden = isHidden,
                }
                local bundleId = app:bundleID()
                if bundleId then
                  entry.bundleId = bundleId
                end
                table.insert(results, entry)
              end
            end
          end
          return json.encode(results)
        `;

        const output = await this.executeHammerspoon(lua, 5000);
        if (output) {
          const parsed = JSON.parse(output) as RunningApplicationInfo[];
          const deduped = new Map<string, RunningApplicationInfo>();
          for (const app of parsed) {
            const key =
              app.bundleId && app.bundleId.trim().length > 0
                ? app.bundleId
                : app.name.toLowerCase();
            if (!deduped.has(key) || app.frontmost) {
              deduped.set(key, app);
            }
          }
          if (deduped.size > 0) {
            return Array.from(deduped.values());
          }
        }
      } catch (error) {
        console.warn('⚠️  [MacOSAutomation] Hammerspoon list applications failed:', error);
      }
    }

    return await this.listRunningApplicationsAppleScript();
  }

  private async listRunningApplicationsAppleScript(): Promise<RunningApplicationInfo[]> {
    const script = `
      set output to ""
      tell application "System Events"
        set frontApp to ""
        try
          set frontApp to name of first process whose frontmost is true
        end try
        set visibleProcesses to every process whose background only is false
        repeat with proc in visibleProcesses
          set procName to name of proc as text
          if procName is not "" then
            set procBundleId to ""
            try
              set procBundleId to bundle identifier of proc
            end try
            set isFrontmost to (procName = frontApp)
            set output to output & procName & "|||" & procBundleId & "|||" & isFrontmost & "\\n"
          end if
        end repeat
      end tell
      return output
    `;

    try {
      const result = await this.executeAppleScript(script, 5000);
      const lines = result
        .split('\n')
        .map(line => line.trim())
        .filter(Boolean);

      const apps: RunningApplicationInfo[] = [];
      for (const line of lines) {
        const [name = '', bundleId = '', frontmost = 'false'] = line.split('|||');
        if (!name) {
          continue;
        }
        apps.push({
          name,
          bundleId: bundleId || undefined,
          frontmost: frontmost === 'true',
          hidden: false,
        });
      }

      const deduped = new Map<string, RunningApplicationInfo>();
      for (const app of apps) {
        const key =
          app.bundleId && app.bundleId.trim().length > 0 ? app.bundleId : app.name.toLowerCase();
        if (!deduped.has(key) || app.frontmost) {
          deduped.set(key, app);
        }
      }

      return Array.from(deduped.values());
    } catch (error) {
      console.warn('⚠️  [MacOSAutomation] AppleScript list applications failed:', error);
      return [];
    }
  }

  async getAccessibilityTree(
    request: AccessibilityTreeRequest
  ): Promise<AccessibilityTreeResponse> {
    await this.prewarm();
    const hasHammerspoon = await this.hasHammerspoon();
    if (!hasHammerspoon) {
      return {
        success: false,
        message: ERROR_MESSAGES.HAMMERSPOON_NOT_FOUND,
      };
    }

    const bundleId = request.bundleId?.trim();
    if (!bundleId) {
      return {
        success: false,
        message: 'bundleId is required to inspect the accessibility tree.',
      };
    }

    const windowId = typeof request.windowId === 'number' ? request.windowId : 0;
    const maxDepth = Math.max(1, Math.min(request.maxDepth ?? 3, 6));
    const includeAttributes = request.includeAttributes !== false;
    const includeAttributesFlag = includeAttributes ? 'true' : 'false';

    const lua = `
      local json = require("hs.json")
      local bundleId = "${this.escapeLuaString(bundleId)}"
      local targetWindowId = ${windowId}
      local maxDepth = ${maxDepth}
      local includeAttributes = ${includeAttributesFlag}

      local function safeCall(fn)
        local ok, result = pcall(fn)
        if not ok then return nil end
        return result
      end

      local function serialize(element, depth)
        if not element then return nil end
        if depth > maxDepth then return nil end
        local node = {}
        if includeAttributes then
          node.role = safeCall(function() return element:role() end)
          node.subrole = safeCall(function() return element:subrole() end)
          node.title = safeCall(function() return element:title() end)
          node.description = safeCall(function() return element:description() end)
          node.help = safeCall(function() return element:helpText() end)
          node.identifier = safeCall(function() return element:identifier() end)
          node.enabled = safeCall(function() return element:isEnabled() end)
          local value = safeCall(function()
            local val = element:stringValue()
            if val == nil or val == '' then
              val = element:value()
            end
            return val
          end)
          if type(value) == "string" or type(value) == "number" then
            node.value = value
          end
          local frame = safeCall(function() return element:frame() end)
          if type(frame) == "table" and frame.x and frame.y and frame.w and frame.h then
            node.frame = { x = frame.x, y = frame.y, width = frame.w, height = frame.h }
          end
        end

        local children = safeCall(function() return element:children() end)
        if type(children) == "table" and depth < maxDepth then
          node.children = {}
          for _, child in ipairs(children) do
            local serializedChild = serialize(child, depth + 1)
            if serializedChild then
              table.insert(node.children, serializedChild)
            end
          end
          if #node.children == 0 then
            node.children = nil
          end
        end

        return node
      end

      local app = hs.application.get(bundleId)
      if not app then
        return json.encode({ success = false, error = "app_not_running" })
      end

      local targetWindow = nil
      if targetWindowId and targetWindowId > 0 then
        for _, win in ipairs(app:allWindows()) do
          if win:id() == targetWindowId then
            targetWindow = win
            break
          end
        end
      end

      if not targetWindow then
        targetWindow = app:focusedWindow() or app:mainWindow()
      end

      if not targetWindow then
        return json.encode({ success = false, error = "window_not_found" })
      end

      local element = hs.uielement.windowElement(targetWindow)
      if not element then
        return json.encode({ success = false, error = "accessibility_unavailable" })
      end

      local tree = serialize(element, 1)
      return json.encode({
        success = true,
        bundleId = bundleId,
        windowId = targetWindow:id(),
        tree = tree,
      })
    `;

    try {
      const output = await this.executeHammerspoon(lua, 5000);
      if (!output) {
        return {
          success: false,
          message: 'No response from Hammerspoon while inspecting accessibility tree.',
        };
      }
      const parsed = JSON.parse(output) as AccessibilityTreeResponse;
      return parsed;
    } catch (error: any) {
      return {
        success: false,
        message: 'Failed to inspect accessibility tree.',
        error: error?.message || String(error),
      };
    }
  }

  // Private implementation methods

  private async performHammerspoonClick(x: number, y: number, clickType: ClickType): Promise<void> {
    const point = `{ x = ${x}, y = ${y} }`;

    let clickCommand: string;
    switch (clickType) {
      case 'right':
        clickCommand = `hs.eventtap.rightClick(point)`;
        break;
      case 'double':
        clickCommand = `hs.eventtap.leftClick(point, 2)`;
        break;
      case 'left':
      default:
        clickCommand = `hs.eventtap.leftClick(point)`;
        break;
    }

    const lua = `
      local point = ${point}
      local originalPosition = hs.mouse.absolutePosition()
      hs.mouse.absolutePosition(point)
      ${clickCommand}
      hs.timer.usleep(50000)
      if originalPosition then hs.mouse.absolutePosition(originalPosition) end
      return "ok"
    `;

    await this.executeHammerspoon(lua, 5000);
  }

  private async performHammerspoonType(text: string, delay: number): Promise<void> {
    const escapedText = this.escapeLuaString(text);
    const microDelay = delay > 0 ? Math.max(0, Math.floor(delay * 1000)) : 0;

    let lua = `hs.eventtap.keyStrokes("${escapedText}")\nreturn "ok"`;

    if (microDelay > 0) {
      // Type character by character with delay
      lua = `
        local text = "${escapedText}"
        for i = 1, #text do
          local char = text:sub(i, i)
          hs.eventtap.keyStrokes(char)
          hs.timer.usleep(${microDelay})
        end
        return "ok"
      `;
    }

    await this.executeHammerspoon(lua, 5000);
  }

  private buildMenuSelectionLua(options: {
    bundleId: string;
    processName: string;
    menuPath: string[];
  }): string {
    const menuPathJson = JSON.stringify(options.menuPath);
    const escapedMenuPath = this.escapeLuaString(menuPathJson);
    const escapedBundleId = this.escapeLuaString(options.bundleId);
    const escapedProcessName = this.escapeLuaString(options.processName);

    return `
      local json = require("hs.json")
      local menuPath = json.decode("${escapedMenuPath}")
      local bundleId = "${escapedBundleId}"
      local processName = "${escapedProcessName}"
      local app = nil

      if bundleId ~= "" then
        app = hs.application.get(bundleId)
      end

      if not app and processName ~= "" then
        app = hs.application.get(processName)
      end

      if not app and bundleId ~= "" then
        hs.application.launchOrFocusByBundleID(bundleId)
        hs.timer.usleep(300000)
        app = hs.application.get(bundleId)
      end

      if not app and processName ~= "" then
        hs.application.launchOrFocus(processName)
        hs.timer.usleep(300000)
        app = hs.application.get(processName)
      end

      if not app then
        return "false"
      end

      local focused = app:focusedWindow()
      if focused then focused:becomeMain() end

      local success = app:selectMenuItem(menuPath)
      return success and "true" or "false"
    `;
  }

  private buildMenuSelectionAppleScript(options: {
    bundleId: string;
    processName: string;
    menuPath: string[];
    menuBar: MenuBarTarget;
    includeHidden: boolean;
    exactMatch: boolean;
  }): string {
    const listEntries = this.escapeAppleScriptList(options.menuPath);
    const escapedBundle = this.escapeAppleScriptString(options.bundleId || '');
    const escapedProcess = this.escapeAppleScriptString(options.processName || '');
    const useSystemMenu = options.menuBar === 'system';
    const menuBarIndex = typeof options.menuBar === 'number' ? Math.max(1, options.menuBar) : 1;
    const includeHidden = options.includeHidden ? 'true' : 'false';
    const exactMatch = options.exactMatch ? 'true' : 'false';

    return `
set _menuPath to {${listEntries}}
set _bundleId to "${escapedBundle}"
set _processName to "${escapedProcess}"
set _useSystemMenu to ${useSystemMenu ? 'true' : 'false'}
set _menuBarIndex to ${menuBarIndex}
set _includeHidden to ${includeHidden}
set _exactMatch to ${exactMatch}

on compare_name(actualName, targetName, exactFlag)
  if exactFlag then
    considering case
      return actualName is targetName
    end considering
  else
    ignoring case
      return actualName contains targetName
    end ignoring
  end if
end compare_name

on press_menu_element(menuElement)
  try
    perform action "AXPress" of menuElement
  on error
    click menuElement
  end try
  delay 0.05
end press_menu_element

on find_menu_item(containerRef, targetName, exactFlag, includeHiddenFlag)
  tell application "System Events"
    repeat with candidate in menu items of containerRef
      if includeHiddenFlag or (enabled of candidate is true) then
        set candidateName to name of candidate as text
        if my compare_name(candidateName, targetName, exactFlag) then return candidate
      end if
    end repeat
  end tell
  return missing value
end find_menu_item

on find_menu_bar_item(menuBarRef, targetName, exactFlag, includeHiddenFlag)
  tell application "System Events"
    repeat with candidate in menu bar items of menuBarRef
      try
        set isVisible to visible of candidate is true
      on error
        set isVisible to true
      end try
      if includeHiddenFlag or isVisible then
        set candidateName to name of candidate as text
        if my compare_name(candidateName, targetName, exactFlag) then return candidate
      end if
    end repeat
  end tell
  return missing value
end find_menu_bar_item

try
  tell application "System Events"
    if _bundleId is not "" and _useSystemMenu is false then
      try
        tell application id _bundleId to activate
      end try
      delay 0.05
    end if

    if not (exists application process _processName) then
      return false
    end if

    set targetProcess to application process _processName

    if _useSystemMenu then
      set targetMenuBar to menu bar 1 of targetProcess
    else
      try
        set targetMenuBar to menu bar _menuBarIndex of targetProcess
      on error
        set targetMenuBar to menu bar 1 of targetProcess
      end try
    end if

    set pathCount to count of _menuPath
    if pathCount = 0 then return false

    set currentReference to targetMenuBar

    repeat with idx from 1 to pathCount
      set itemName to item idx of _menuPath
      if idx = 1 then
        set currentReference to my find_menu_bar_item(currentReference, itemName, _exactMatch, _includeHidden)
        if currentReference is missing value then return false
        if pathCount = 1 then
          my press_menu_element(currentReference)
          return true
        end if
        try
          set currentReference to menu of currentReference
        on error
          try
            set currentReference to menus of currentReference
            if class of currentReference is not list then set currentReference to menu of currentReference
          on error
            return false
          end try
        end try
      else if idx < pathCount then
        set menuItemRef to my find_menu_item(currentReference, itemName, _exactMatch, _includeHidden)
        if menuItemRef is missing value then return false
        try
          set currentReference to menu of menuItemRef
        on error
          try
            set currentReference to menus of menuItemRef
            if class of currentReference is not list then set currentReference to menu of menuItemRef
          on error
            return false
          end try
        end try
      else
        set menuItemRef to my find_menu_item(currentReference, itemName, _exactMatch, _includeHidden)
        if menuItemRef is missing value then return false
        my press_menu_element(menuItemRef)
        return true
      end if
    end repeat
  end tell
on error errMsg
  return false
end try

return false
`;
  }

  private buildMenuStructureLua(options: {
    bundleId: string;
    processName: string;
    maxDepth?: number;
  }): string {
    const escapedBundle = this.escapeLuaString(options.bundleId);
    const escapedProcess = this.escapeLuaString(options.processName);
    const depthLimit = options.maxDepth && options.maxDepth > 0 ? options.maxDepth : 0;

    return `
      local bundleId = "${escapedBundle}"
      local processName = "${escapedProcess}"
      local depthLimit = ${depthLimit}

      local function clonePath(path)
        local newPath = {}
        for _, value in ipairs(path) do table.insert(newPath, value) end
        return newPath
      end

      local shortcutSymbols = { cmd = "⌘", shift = "⇧", alt = "⌥", option = "⌥", ctrl = "⌃", control = "⌃" }

      local function buildShortcut(node)
        local char = node.AXMenuItemCmdChar
        if not char or char == "" then return "" end
        local pieces = {}
        if node.AXMenuItemCmdModifiers then
          for _, mod in ipairs(node.AXMenuItemCmdModifiers) do
            local symbol = shortcutSymbols[mod]
            if symbol then table.insert(pieces, symbol) end
          end
        end
        table.insert(pieces, char)
        return table.concat(pieces)
      end

      local function shouldRecurse(depth)
        if depthLimit == 0 then return true end
        return depth < depthLimit
      end

      local function transform(nodes, depth, path)
        local results = {}
        if not nodes then return results end
        for _, node in ipairs(nodes) do
          local title = node.AXTitle or ""
          if title ~= "" then
            local entryPath = clonePath(path)
            table.insert(entryPath, title)
            local entry = {
              title = title,
              enabled = node.AXEnabled ~= false,
              visible = node.AXHidden ~= true,
              shortcut = buildShortcut(node),
              path = entryPath,
            }
            if shouldRecurse(depth) and node.AXChildren and #node.AXChildren > 0 then
              entry.children = transform(node.AXChildren, depth + 1, entryPath)
            end
            table.insert(results, entry)
          end
        end
        return results
      end

      local app = nil
      if bundleId ~= "" then
        app = hs.application.get(bundleId)
      end
      if not app and processName ~= "" then
        app = hs.application.get(processName)
      end
      if not app then
        return "[]"
      end

      local menuItems = app:getMenuItems()
      if not menuItems then return "[]" end

      return hs.json.encode(transform(menuItems, 1, {}))
    `;
  }

  private transformHammerspoonMenuJson(json: string, maxDepth?: number): MenuItemNode[] {
    if (!json) {
      return [];
    }

    try {
      const parsed = JSON.parse(json);
      if (!Array.isArray(parsed)) {
        return [];
      }

      const sanitize = (nodes: any[], depth: number): MenuItemNode[] => {
        return nodes
          .filter(node => node && typeof node.title === 'string' && node.title.length > 0)
          .map(node => {
            const base: MenuItemNode = {
              title: node.title,
              enabled: node.enabled !== false,
              visible: node.visible !== false,
              shortcut: typeof node.shortcut === 'string' ? node.shortcut : undefined,
              path: Array.isArray(node.path) ? node.path : [node.title],
            };

            if (Array.isArray(node.children) && node.children.length > 0) {
              if (!maxDepth || depth < maxDepth) {
                base.children = sanitize(node.children, depth + 1);
              }
            }

            return base;
          });
      };

      return sanitize(parsed, 1);
    } catch (error) {
      console.warn('⚠️  [MacOSAutomation] Failed to parse menu JSON:', error);
      return [];
    }
  }

  private buildMenuStructureAppleScript(options: {
    processName: string;
    menuBar: MenuBarTarget;
    maxDepth: number;
  }): string {
    const escapedProcess = this.escapeAppleScriptString(options.processName || '');
    const useSystemMenu = options.menuBar === 'system';
    const menuBarIndex = typeof options.menuBar === 'number' ? Math.max(1, options.menuBar) : 1;

    return `
set _processName to "${escapedProcess}"
set _useSystemMenu to ${useSystemMenu ? 'true' : 'false'}
set _menuBarIndex to ${menuBarIndex}

try
  tell application "System Events"
    if not (exists application process _processName) then return ""
    set targetProcess to application process _processName
    if _useSystemMenu then
      set targetMenuBar to menu bar 1 of targetProcess
    else
      try
        set targetMenuBar to menu bar _menuBarIndex of targetProcess
      on error
        set targetMenuBar to menu bar 1 of targetProcess
      end try
    end if

    set menuNames to {}
    repeat with menuItem in menu bar items of targetMenuBar
      set menuName to name of menuItem as text
      if menuName is not "" then
        set end of menuNames to menuName
      end if
    end repeat

    return menuNames as text
  end tell
on error
  return ""
end try
`;
  }

  private transformAppleScriptMenuStructure(result: string, _maxDepth: number): MenuItemNode[] {
    if (!result) {
      return [];
    }

    // When AppleScript returns a list of records, osascript prints them as text separated by comma and space.
    if (result.startsWith('{') || result.startsWith('[')) {
      try {
        const parsed = JSON.parse(result);
        if (Array.isArray(parsed)) {
          return parsed
            .filter(node => node && typeof node.title === 'string' && node.title.length > 0)
            .map(node => ({
              title: node.title,
              enabled: true,
              visible: true,
              path: Array.isArray(node.path) ? node.path : [node.title],
              children: Array.isArray(node.children)
                ? node.children.map((child: any) => ({
                    title: child.title,
                    enabled: true,
                    visible: true,
                    path: Array.isArray(child.path) ? child.path : [child.title],
                  }))
                : undefined,
            }));
        }
      } catch (error) {
        // fall through to string parsing
      }
    }

    const entries = result
      .split(/\s*(?:,\s*|\r?\n)+/)
      .map(name => name.trim())
      .filter(Boolean);

    return entries.map(name => ({
      title: name,
      enabled: true,
      visible: true,
      path: [name],
    }));
  }

  private escapeAppleScriptList(values: string[]): string {
    return values.map(value => `"${this.escapeAppleScriptString(value)}"`).join(', ');
  }

  private normalizeMenuBarTarget(
    target: MenuBarTarget | undefined,
    processName?: string
  ): MenuBarTarget {
    if (typeof target === 'number') {
      return target > 0 ? target : 1;
    }

    if (target === 'system' || target === 'app') {
      return target;
    }

    if (processName && processName.toLowerCase() === 'systemuiserver') {
      return 'system';
    }

    return 'app';
  }

  private async resolveProcessName(bundleId: string, explicit?: string): Promise<string> {
    if (explicit && explicit.trim().length > 0) {
      return explicit.trim();
    }

    if (!bundleId) {
      return explicit ? explicit.trim() : '';
    }

    try {
      const script = `tell application id "${this.escapeAppleScriptString(bundleId)}" to get name`;
      const name = await this.executeAppleScript(script, 5000);
      return name.trim();
    } catch (error) {
      // fall through and try System Events lookup
    }

    try {
      const fallbackScript = `
set targetBundle to "${this.escapeAppleScriptString(bundleId)}"
tell application "System Events"
  repeat with proc in every process whose background only is false
    try
      if bundle identifier of proc is targetBundle then return name of proc as text
    end try
  end repeat
end tell
return ""
      `;
      const result = await this.executeAppleScript(fallbackScript, 4000);
      if (result && result.trim().length > 0) {
        return result.trim();
      }
    } catch {
      // ignored
    }

    return explicit ? explicit.trim() : '';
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

  private async suppressHammerspoonConsole(force: boolean = false): Promise<void> {
    if (!force && this.hammerspoonUiSuppressed) {
      return;
    }

    if (this.suppressConsolePromise) {
      return this.suppressConsolePromise;
    }

    const cliPath = this.hammerspoonCliPath;
    const lua = [
      'if hs.consoleOnTop then hs.consoleOnTop(false) end',
      'if hs.closeConsole then hs.closeConsole() end',
      'if hs.console and hs.console.hswindow then',
      '  local win = hs.console.hswindow()',
      '  if win then win:close() end',
      'end',
      'if hs.dockicon then hs.dockicon(false) end',
      'return "ok"',
    ].join('\n');

    this.suppressConsolePromise = (async () => {
      if (cliPath) {
        try {
          await execFileWithIgnoredStdin(cliPath, ['-c', lua], { timeout: 1500 });
        } catch (error) {
          console.debug('ℹ️  [MacOSAutomation] CLI console suppression skipped:', error);
        }
      }

      try {
        await execAsync('/usr/bin/defaults write org.hammerspoon.Hammerspoon MJConsoleWindowVisible -bool false', {
          timeout: 1500,
        });
      } catch (error) {
        console.debug('ℹ️  [MacOSAutomation] Unable to update Hammerspoon console visibility default:', error);
      }

      await this.hideHammerspoonConsole();
      this.hammerspoonUiSuppressed = true;
    })();

    try {
      await this.suppressConsolePromise;
    } finally {
      this.suppressConsolePromise = null;
    }
  }

  private async hideHammerspoonConsole(): Promise<void> {
    const script = `
      tell application "System Events"
        if exists application process "Hammerspoon" then
          tell application process "Hammerspoon"
            repeat with win in (windows whose name contains "Console")
              try
                if (exists win) then
                  if (exists button 1 of win) then click button 1 of win
                end if
              end try
              try
                set value of attribute "AXMain" of win to false
              end try
              try
                set visible of win to false
              end try
            end repeat
          end tell
        end if
      end tell
    `;

    try {
      await this.executeAppleScript(script, 1500);
    } catch {
      // best-effort; ignore failures
    }
  }

  private async executeHammerspoon(lua: string, timeoutMs: number = 5000): Promise<string> {
    console.log(`🔄 [MacOSAutomation] executeHammerspoon: Starting (timeout: ${timeoutMs}ms)`);
    console.log(`🔄 [MacOSAutomation] executeHammerspoon: Checking Hammerspoon availability`);
    if (!(await this.hasHammerspoon())) {
      console.log(`❌ [MacOSAutomation] executeHammerspoon: Hammerspoon not available`);
      throw new Error(ERROR_MESSAGES.HAMMERSPOON_NOT_FOUND);
    }
    console.log(`✅ [MacOSAutomation] executeHammerspoon: Hammerspoon is available`);

    const cliPath = this.hammerspoonCliPath || 'hs';

    const run = async () => {
      console.log(`🔄 [MacOSAutomation] executeHammerspoon: Executing Lua command`);
      const { stdout } = await execFileWithIgnoredStdin(cliPath, ['-c', lua], {
        timeout: timeoutMs,
      });
      console.log(`✅ [MacOSAutomation] executeHammerspoon: Command completed`);
      this.lastHammerspoonHealthy = Date.now();
      void this.suppressHammerspoonConsole().catch(() => undefined);
      return stdout.trim();
    };

    try {
      return await run();
    } catch (error: any) {
      console.log(`❌ [MacOSAutomation] executeHammerspoon: Command failed:`, error.message);
      if (this.isHammerspoonConnectionError(error)) {
        console.log(
          `🔄 [MacOSAutomation] executeHammerspoon: IPC error detected, attempting recovery`
        );
        await this.ensureHammerspoonRunning(true);
        if (this.hammerspoonAvailable && this.hammerspoonCliPath) {
          try {
            console.log(`🔄 [MacOSAutomation] executeHammerspoon: Reloading Hammerspoon`);
            await execFileWithIgnoredStdin(this.hammerspoonCliPath, ['-c', 'hs.reload()'], {
              timeout: 2000,
            });
            console.log(`✅ [MacOSAutomation] executeHammerspoon: Hammerspoon reloaded`);
          } catch (reloadError) {
            console.debug(
              'ℹ️  [MacOSAutomation] Hammerspoon reload after IPC failure failed:',
              reloadError
            );
          }
        }
        await new Promise(resolve => setTimeout(resolve, 180));
        console.log(`🔄 [MacOSAutomation] executeHammerspoon: Retrying command after recovery`);
        try {
          return await run();
        } catch (retryError: any) {
          console.log(`❌ [MacOSAutomation] executeHammerspoon: Retry failed`);
          this.throwFormattedHammerspoonError(retryError, timeoutMs);
        }
      }

      this.throwFormattedHammerspoonError(error, timeoutMs);
    }
  }

  private isHammerspoonConnectionError(error: any): boolean {
    const stderr = typeof error?.stderr === 'string' ? error.stderr : '';
    const message = typeof error?.message === 'string' ? error.message : '';
    const combined = `${stderr}\n${message}`.toLowerCase();
    return (
      combined.includes('message port') ||
      combined.includes('ipc') ||
      combined.includes('no such process') ||
      combined.includes('connection invalid')
    );
  }

  private throwFormattedHammerspoonError(error: any, timeoutMs: number): never {
    if (error?.timedOut || error?.signal === 'SIGTERM' || error?.killed) {
      throw new Error(
        `Hammerspoon command timed out after ${timeoutMs}ms. The target app may be unresponsive.`
      );
    }

    const stderr = typeof error?.stderr === 'string' ? error.stderr.trim() : '';
    const message =
      stderr.length > 0
        ? stderr
        : typeof error?.message === 'string'
          ? error.message
          : String(error);
    throw new Error(`Hammerspoon error: ${message}`);
  }

  private generateWindowFallbackId(key: string): number {
    let hash = 0;
    for (let i = 0; i < key.length; i += 1) {
      hash = (hash << 5) - hash + key.charCodeAt(i);
      hash |= 0;
    }
    return Math.abs(hash) + 100000;
  }

  private async executeHammerspoonLua(lua: string, timeout: number = 1500): Promise<string> {
    if (!this.hammerspoonCliPath) {
      throw new Error('Hammerspoon CLI path not available');
    }
    const { stdout } = await execFileWithIgnoredStdin(this.hammerspoonCliPath, ['-c', lua], {
      timeout,
    });
    return stdout.trim();
  }

  private async installHammerspoonCliIfNeeded(): Promise<void> {
    await this.ensureHammerspoonRunning(true);
    await this.installCliViaAppleScript();
    await this.ensureHammerspoonInitConfiguration();

    const preferredPaths = [
      this.hammerspoonCliPath,
      process.env.HS_CLI_PATH,
      '/opt/homebrew/bin/hs',
      '/usr/local/bin/hs',
      path.join(os.homedir(), '.aglit-ai', 'bin', 'hs'),
    ].filter((value): value is string => Boolean(value));

    for (const candidate of preferredPaths) {
      if (candidate === 'hs') {
        continue;
      }
      if (fs.existsSync(candidate)) {
        this.hammerspoonCliPath = candidate;
        return;
      }
    }

    // Try PATH lookup first.
    if (await this.tryHammerspoonCommand('hs')) {
      this.hammerspoonCliPath = 'hs';
      this.hammerspoonAvailable = true;
      return;
    }

    const bundledCli = this.resolveBundledHammerspoonCli();
    if (!bundledCli) {
      throw new Error(
        `${ERROR_MESSAGES.HAMMERSPOON_NOT_FOUND}. Install Hammerspoon from https://www.hammerspoon.org (including the CLI) before using desktop automation.`
      );
    }

    const targetDir = path.join(os.homedir(), '.aglit-ai', 'bin');
    const targetPath = path.join(targetDir, 'hs');

    await fs.promises.mkdir(targetDir, { recursive: true });
    await fs.promises
      .symlink(bundledCli, targetPath)
      .catch(async (error: any) => {
        if (error?.code !== 'EEXIST') {
          throw error;
        }
        await fs.promises.unlink(targetPath).catch(() => {});
        await fs.promises.symlink(bundledCli, targetPath);
      });

    await fs.promises.chmod(targetPath, 0o755);

    if (!(await this.tryHammerspoonCommand(targetPath))) {
      throw new Error(
        `${ERROR_MESSAGES.HAMMERSPOON_NOT_FOUND}. Failed to initialize bundled Hammerspoon CLI at ${targetPath}.`
      );
    }

    this.hammerspoonCliPath = targetPath;
    this.hammerspoonAvailable = true;
    process.env.PATH = `${targetDir}:${process.env.PATH ?? ''}`;
  }

  private resolveBundledHammerspoonCli(): string | null {
    const home = os.homedir();
    const appCandidates = [
      '/Applications/Hammerspoon.app',
      path.join(home, 'Applications', 'Hammerspoon.app'),
    ];

    for (const appPath of appCandidates) {
      const cliPaths = [
        path.join(appPath, 'Contents', 'Resources', 'extensions', 'hs', 'cli', 'hs'),
        path.join(appPath, 'Contents', 'Frameworks', 'hs', 'hs'),
      ];
      for (const cliPath of cliPaths) {
        if (fs.existsSync(cliPath)) {
          return cliPath;
        }
      }
    }

    return null;
  }

  private async installCliViaAppleScript(): Promise<void> {
    const script = `
      tell application "Hammerspoon"
        if not running then run
        delay 1
        try
          execute lua code "require('hs.ipc'); hs.ipc.cliInstall(); return hs.ipc.cliStatus()"
        on error errMsg number errNum
          return "ERROR:" & errNum & ":" & errMsg
        end try
      end tell
    `;

    try {
      const { stdout } = await execAsync(`osascript -e ${this.escapeForShell(script)}`, {
        timeout: 6000,
      });
      if (stdout && stdout.trim().startsWith('ERROR:')) {
        throw new Error(stdout.trim());
      }
    } catch (error) {
      console.warn('⚠️  [MacOSAutomation] Failed to run hs.ipc.cliInstall() via AppleScript:', error);
      const message = error instanceof Error ? error.message ?? '' : String(error ?? '');
      if (!this.appleScriptPromptShown && message.includes('hs.allowAppleScript')) {
        this.appleScriptPromptShown = true;
        await this.promptUserToEnableAppleScript();
      }
    }
  }

  private async ensureHammerspoonInitConfiguration(): Promise<void> {
    const home = os.homedir();
    const hammerspoonDir = path.join(home, '.hammerspoon');
    const initPath = path.join(hammerspoonDir, 'init.lua');
    const snippet = [
      "-- Added by Aglit AI desktop automation to ensure Hammerspoon CLI stays active",
      "pcall(function()",
      "  require('hs.ipc')",
      "  if not hs.ipc.cliStatus() then hs.ipc.cliInstall() end",
      "end)",
      '',
    ].join('\n');

    await fs.promises.mkdir(hammerspoonDir, { recursive: true });

    let contents = '';
    try {
      contents = await fs.promises.readFile(initPath, 'utf8');
    } catch {
      // no existing file
    }

    const normalized = contents.replace(/\r\n/g, '\n');
    const hasRequire = /require\s*\(?['"]hs\.ipc['"]\)?/m.test(normalized);
    const hasGuard = /hs\.ipc\.cliStatus\(\)/m.test(normalized);

    if (!hasRequire || !hasGuard) {
      const updated = snippet + normalized;
      await fs.promises.writeFile(initPath, updated, 'utf8');
      await this.reloadHammerspoonConfig();
    }
  }

  private async reloadHammerspoonConfig(): Promise<void> {
    const script = `tell application "Hammerspoon" to execute lua code "hs.reload()"`;
    try {
      await execAsync(`osascript -e ${this.escapeForShell(script)}`, { timeout: 4000 });
      await new Promise(resolve => setTimeout(resolve, 800));
    } catch (error) {
      console.warn('⚠️  [MacOSAutomation] Failed to reload Hammerspoon config:', error);
    }
  }

  private async promptUserToEnableAppleScript(): Promise<void> {
    const snippet =
      "hs.allowAppleScript(true)\nrequire('hs.ipc')\nif not hs.ipc.cliStatus() then hs.ipc.cliInstall() end\nif hs.consoleOnTop then hs.consoleOnTop(false) end\nif hs.closeConsole then hs.closeConsole() end\n";
    try {
      await execAsync(`printf %s ${this.escapeForShell(snippet)} | pbcopy`);
    } catch (error) {
      console.warn('⚠️  [MacOSAutomation] Unable to copy Hammerspoon helper snippet to clipboard:', error);
    }

    const openConsoleScript = `
      tell application "Hammerspoon"
        if not running then run
        activate
      end tell
      delay 0.5
      tell application "System Events"
        if exists process "Hammerspoon" then
          tell process "Hammerspoon"
            try
              keystroke "4" using {command down}
            end try
          end tell
        end if
      end tell
    `;

    try {
      await execAsync(`osascript -e ${this.escapeForShell(openConsoleScript)}`);
    } catch (error) {
      console.warn('⚠️  [MacOSAutomation] Unable to focus Hammerspoon console:', error);
    }

    const dialogScript = `
      display dialog "Hammerspoon needs AppleScript access so desktop automation can continue.\n\nThe required Lua snippet has been copied to your clipboard.\n\n1. Switch to the Hammerspoon Console.\n2. Press ⌘V to paste the snippet.\n3. Press Return and approve any prompts.\n\nClick Continue when finished." buttons {"Cancel", "Copy Again", "Continue"} default button "Continue" with icon note
    `;

    try {
      const { stdout } = await execAsync(`osascript -e ${this.escapeForShell(dialogScript)}`, {
        timeout: 60000,
      });
      if (stdout && stdout.includes('Copy Again')) {
        this.appleScriptPromptShown = false;
        await this.promptUserToEnableAppleScript();
      } else if (stdout && stdout.includes('Continue')) {
        await this.suppressHammerspoonConsole(true).catch(() => undefined);
      }
    } catch (error) {
      console.warn('⚠️  [MacOSAutomation] Unable to display Hammerspoon enablement dialog:', error);
    }
  }
}
