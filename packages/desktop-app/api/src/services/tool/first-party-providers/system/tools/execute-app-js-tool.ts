import type { CallToolResult } from '@aglit-ai/types';
import { BrowserWindow } from 'electron';

import { BaseTool } from '../../base-tool';
import type { ToolExecutionContext } from '../../../tool-provider-types';

const DEFAULT_TIMEOUT_MS = 30000;
const MAX_TIMEOUT_MS = 60000;
const MAX_CONSOLE_LOGS = 100;

interface ConsoleLogEntry {
  level: 'log' | 'warn' | 'error' | 'info' | 'debug';
  message: string;
  timestamp: number;
}

/**
 * Execute JavaScript in the Aglit AI desktop app's renderer process.
 * This tool allows the LLM to debug, inspect state, and test features
 * by running arbitrary JavaScript in the Electron renderer context.
 *
 * The code has access to:
 * - window, document (DOM)
 * - React DevTools if available
 * - Zustand stores if exposed via window.__ZUSTAND_STORES__
 * - All global variables in the renderer
 */
export class ExecuteAppJsTool extends BaseTool {
  private consoleLogs: ConsoleLogEntry[] = [];
  private consoleHandler: ((event: any, level: number, message: string) => void) | null = null;
  private attachedWebContents: Electron.WebContents | null = null;

  get id(): string {
    return 'p1_system_execute_app_js';
  }

  get description(): string {
    return `Execute JavaScript code in the Aglit AI desktop app's renderer process for debugging and testing.

The code runs in the Electron renderer context with access to:
- window, document (full DOM access)
- React components and state (via React DevTools hooks if available)
- Zustand stores (if exposed via window.__ZUSTAND_STORES__)
- Console output is captured and returned

Use cases:
- Inspect current app state
- Debug UI issues
- Test features programmatically
- Query DOM elements
- Access React component state

Returns the result of the expression and any console logs generated during execution.`;
  }

  get shortDescription(): string {
    return 'Execute JavaScript in the desktop app for debugging';
  }

  get categories(): string[] {
    return ['System', 'Debug'];
  }

  get autoExecute(): boolean {
    // Requires approval since it can execute arbitrary code
    return false;
  }

  private getMainWindow(): BrowserWindow | null {
    const windows = BrowserWindow.getAllWindows();
    // Find the main window (not destroyed, not a dev tools window)
    const mainWindow = windows.find(
      win => !win.isDestroyed() && !win.webContents.getURL().includes('devtools')
    );
    return mainWindow || null;
  }

  private attachConsoleListener(webContents: Electron.WebContents): void {
    // Clear previous logs
    this.consoleLogs = [];

    // Remove any existing listener
    this.detachConsoleListener();

    this.attachedWebContents = webContents;
    this.consoleHandler = (_event: any, level: number, message: string) => {
      const levelMap: Record<number, ConsoleLogEntry['level']> = {
        0: 'debug',
        1: 'log',
        2: 'warn',
        3: 'error',
        4: 'info',
      };

      if (this.consoleLogs.length < MAX_CONSOLE_LOGS) {
        this.consoleLogs.push({
          level: levelMap[level] || 'log',
          message,
          timestamp: Date.now(),
        });
      }
    };

    webContents.on('console-message', this.consoleHandler);
  }

  private detachConsoleListener(): void {
    if (this.attachedWebContents && this.consoleHandler) {
      try {
        this.attachedWebContents.removeListener('console-message', this.consoleHandler);
      } catch {
        // Ignore if already removed or destroyed
      }
    }
    this.attachedWebContents = null;
    this.consoleHandler = null;
  }

  async execute(
    args: Record<string, unknown>,
    _context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const code = args.code;
    if (typeof code !== 'string' || code.trim().length === 0) {
      return this.createErrorResult('code parameter is required and must be a non-empty string', {
        windowId: 'system',
      });
    }

    const timeoutMs = Math.min(
      Math.max(Number(args.timeout) || DEFAULT_TIMEOUT_MS, 1000),
      MAX_TIMEOUT_MS
    );

    const mainWindow = this.getMainWindow();
    if (!mainWindow) {
      return this.createErrorResult(
        'No main window found. The desktop app may not be fully initialized.',
        { windowId: 'system' }
      );
    }

    const webContents = mainWindow.webContents;
    if (!webContents || webContents.isDestroyed()) {
      return this.createErrorResult('Main window webContents is not available or destroyed', {
        windowId: 'system',
      });
    }

    // Attach console listener to capture logs during execution
    this.attachConsoleListener(webContents);

    try {
      // Wrap the code to capture both result and any errors
      const wrappedCode = `
        (async () => {
          try {
            const __result__ = await (async () => { ${code} })();
            return { success: true, result: __result__ };
          } catch (e) {
            return { success: false, error: e.message, stack: e.stack };
          }
        })()
      `;

      // Execute with timeout
      const resultPromise = webContents.executeJavaScript(wrappedCode, true);
      const timeoutPromise = new Promise((_, reject) =>
        setTimeout(() => reject(new Error(`Execution timed out after ${timeoutMs}ms`)), timeoutMs)
      );

      const result = (await Promise.race([resultPromise, timeoutPromise])) as {
        success: boolean;
        result?: unknown;
        error?: string;
        stack?: string;
      };

      // Detach console listener
      this.detachConsoleListener();

      // Collect console logs
      const consoleLogs = [...this.consoleLogs];
      this.consoleLogs = [];

      if (!result.success) {
        return this.createErrorResult(`JavaScript execution error: ${result.error}`, {
          windowId: 'system',
          stack: result.stack,
          consoleLogs,
        });
      }

      // Serialize the result safely
      let serializedResult: unknown;
      try {
        // Try to serialize - handles circular references
        serializedResult = JSON.parse(JSON.stringify(result.result));
      } catch {
        // If serialization fails, convert to string representation
        serializedResult = String(result.result);
      }

      const resultSummary =
        typeof serializedResult === 'object'
          ? JSON.stringify(serializedResult, null, 2)
          : String(serializedResult ?? 'undefined');

      const consoleOutput =
        consoleLogs.length > 0
          ? `\n\nConsole output (${consoleLogs.length} entries):\n${consoleLogs
              .map(log => `[${log.level}] ${log.message}`)
              .join('\n')}`
          : '';

      return this.createSuccessResult(
        {
          result: serializedResult,
          consoleLogs,
          executionTimeMs: Date.now(),
        },
        'system',
        `JavaScript executed successfully.\n\nResult:\n${resultSummary}${consoleOutput}`
      );
    } catch (error) {
      this.detachConsoleListener();
      const consoleLogs = [...this.consoleLogs];
      this.consoleLogs = [];

      return this.createErrorResult(
        `Failed to execute JavaScript: ${error instanceof Error ? error.message : String(error)}`,
        {
          windowId: 'system',
          consoleLogs,
        }
      );
    }
  }
}
