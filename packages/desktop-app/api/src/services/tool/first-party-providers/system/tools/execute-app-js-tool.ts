import type { CallToolResult } from '@aglit-ai/types';

import { BaseTool } from '../../base-tool';
import { readLocalSdkAuthorizationToken } from '../../../../sdk/local-sdk-authorization';
import type { ToolExecutionContext } from '../../../tool-provider-types';

const DEFAULT_TIMEOUT_MS = 30000;
const MAX_TIMEOUT_MS = 60000;
// Bridge server port (defaults to 49121, override with ELECTRON_BRIDGE_PORT).
const DEFAULT_BRIDGE_PORT = 49121;
const BRIDGE_PORT = Number(process.env.ELECTRON_BRIDGE_PORT || DEFAULT_BRIDGE_PORT);
const BRIDGE_HOST = '127.0.0.1';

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
 *
 * This tool works by calling the Electron bridge server which runs
 * in the Electron main process and has access to BrowserWindow.
 */
export class ExecuteAppJsTool extends BaseTool {
  get id(): string {
    return 'p1_system_execute_app_js';
  }

  get description(): string {
    return `Execute JavaScript code in the Aglit AI desktop app's renderer process for debugging and testing.

The code runs in the Electron renderer context with access to:
- window, document (full DOM access)
- React components and state (via React DevTools hooks if available)
- Zustand stores (if exposed via window.__ZUSTAND_STORES__)

Use cases:
- Inspect current app state
- Debug UI issues
- Test features programmatically
- Query DOM elements
- Click buttons and interact with UI
- Access React component state

Returns the result of the expression.`;
  }

  get shortDescription(): string {
    return 'Execute JavaScript in the desktop app for debugging';
  }

  get categories(): string[] {
    return ['System', 'Debug'];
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

    try {
      // Call the Electron bridge server to execute the JavaScript
      const response = await fetch(`http://${BRIDGE_HOST}:${BRIDGE_PORT}/bridge/execute-js`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-aglit-bridge-token': readLocalSdkAuthorizationToken() ?? '',
        },
        body: JSON.stringify({
          code,
          timeout: timeoutMs,
        }),
      });

      const result = (await response.json()) as { success?: boolean; error?: string; stack?: string; result?: unknown };

      if (!response.ok || result.success !== true) {
        return this.createErrorResult(
          `JavaScript execution error: ${result.error || 'Unknown error'}`,
          {
            windowId: 'system',
            stack: result.stack,
          }
        );
      }

      // Serialize the result safely
      let serializedResult: unknown;
      try {
        serializedResult = result.result;
      } catch {
        serializedResult = String(result.result);
      }

      const resultSummary =
        typeof serializedResult === 'object'
          ? JSON.stringify(serializedResult, null, 2)
          : String(serializedResult ?? 'undefined');

      return this.createSuccessResult(
        {
          result: serializedResult,
          executionTimeMs: Date.now(),
        },
        'system',
        `JavaScript executed successfully.\n\nResult:\n${resultSummary}`
      );
    } catch (error) {
      // Check if it's a connection error (bridge not available)
      if (error instanceof Error && error.message.includes('fetch')) {
        return this.createErrorResult(
          'Could not connect to Electron bridge. Make sure the desktop app is running.',
          { windowId: 'system' }
        );
      }

      return this.createErrorResult(
        `Failed to execute JavaScript: ${error instanceof Error ? error.message : String(error)}`,
        { windowId: 'system' }
      );
    }
  }
}
