/**
 * Test harness for web-and-app-tools E2E tests.
 *
 * Wraps the SDK's executeTool for XPC/IPC-based tool execution.
 *
 * Usage:
 *   import { TestHarness } from '../testing/tool-test-harness';
 *
 *   const harness = new TestHarness();
 *   await harness.ensureServerAvailable();
 *   const result = await harness.executeCustomTool('custom_youtube', { action: 'open' }, 'root-agent');
 */

import * as os from 'os';
import * as path from 'path';

// Setup IPC environment for dev mode
if (process.env.NODE_ENV !== 'production') {
  const devUserData = process.env.AGLIT_USER_DATA_PATH ?? path.join(os.homedir(), '.aglit-ai-dev');
  process.env.AGLIT_USER_DATA_PATH = devUserData;

  const devIpcDir = process.env.AGLIT_SDK_IPC_DIR ?? path.join(devUserData, 'ipc');
  process.env.AGLIT_SDK_IPC_DIR = devIpcDir;

  process.env.AGLIT_SDK_IPC_CONFIG_PATH =
    process.env.AGLIT_SDK_IPC_CONFIG_PATH ?? path.join(devIpcDir, 'sdk-ipc.json');
}

// Dynamic import to ensure env is set first
const sdkModule = await import('@aglit-ai/sdk');
const { executeTool: sdkExecuteTool } = sdkModule;

export interface ToolExecutionResult {
  success: boolean;
  response: string;
  error?: string;
  data?: Record<string, unknown>;
  rawResult?: Record<string, unknown>;
}

export interface ExecuteToolOptions {
  sessionId?: string;
  timeout?: number;
}

export class TestHarness {
  private serverUrl: string;

  constructor(serverUrl?: string) {
    const port = process.env.SERVER_PORT || process.env.PORT || '49217';
    this.serverUrl = serverUrl || `http://localhost:${port}`;
  }

  /**
   * Check if the server is available.
   */
  async ensureServerAvailable(): Promise<boolean> {
    console.log(`Checking server at ${this.serverUrl}...`);
    const maxAttempts = 5;
    const delayMs = 1000;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      const available = await this.checkServerHealth();
      if (available) {
        return true;
      }
      if (attempt < maxAttempts) {
        await new Promise(resolve => setTimeout(resolve, delayMs));
      }
    }
    console.log('Server not available - start with: pnpm run dev');
    return false;
  }

  /**
   * Check server health without throwing.
   */
  async checkServerHealth(): Promise<boolean> {
    try {
      const response = await fetch(`${this.serverUrl}/system/health`, { method: 'GET' });
      if (response.ok) {
        return true;
      }
      const legacy = await fetch(`${this.serverUrl}/health`, { method: 'GET' });
      return legacy.ok;
    } catch {
      return false;
    }
  }

  /**
   * Execute a custom tool via XPC/IPC.
   */
  async executeCustomTool(
    toolName: string,
    args: Record<string, unknown>,
    agentId: string,
    options?: ExecuteToolOptions
  ): Promise<ToolExecutionResult> {
    const sessionId = options?.sessionId ?? 'e2e-test';
    const timeout = options?.timeout ?? 120000;

    const argsWithReason = {
      ...args,
      x_aglit_tool_reason: args.x_aglit_tool_reason ?? `Test: ${toolName}`,
    };

    try {
      const sdkResult = await Promise.race([
        sdkExecuteTool({
          agentId,
          request: {
            params: {
              name: toolName,
              arguments: argsWithReason,
            },
            _meta: { sessionId },
          },
          timeoutMs: timeout,
        }),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error(`Tool execution timed out after ${timeout}ms`)), timeout)
        ),
      ]);

      const payload = sdkResult.data;

      // Handle JSON-RPC error response
      if (payload?.error) {
        return {
          success: false,
          response: '',
          error: (payload.error as any).message || JSON.stringify(payload.error),
        };
      }

      // Extract result
      const toolResult = (payload?.result ?? payload) as Record<string, unknown> | undefined;
      const content = toolResult?.content;
      let text = '';

      if (Array.isArray(content)) {
        text = content
          .filter((chunk: any) => chunk?.type === 'text' && typeof chunk?.text === 'string')
          .map((chunk: any) => chunk.text)
          .join('\n');
      } else if (typeof (toolResult as any)?.text === 'string') {
        text = (toolResult as any).text;
      } else if (typeof content === 'string') {
        text = content;
      }

      const isError = (toolResult as any)?.isError === true;

      // Try to parse structured data from _meta.result
      let data: Record<string, unknown> | undefined;
      const metaResult = (toolResult as any)?._meta?.result;
      if (metaResult && typeof metaResult === 'object') {
        data = metaResult;
      } else if (text) {
        try {
          data = JSON.parse(text);
        } catch {
          // Not JSON, that's fine
        }
      }

      return {
        success: !isError && (data?.success !== false),
        response: text,
        error: isError ? text : undefined,
        data,
        rawResult: toolResult as Record<string, unknown>,
      };
    } catch (error) {
      return {
        success: false,
        response: '',
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  /**
   * Execute a first-party tool via XPC/IPC.
   */
  async executeTool(
    toolName: string,
    args: Record<string, unknown>,
    agentId: string,
    options?: ExecuteToolOptions
  ): Promise<ToolExecutionResult> {
    return this.executeCustomTool(toolName, args, agentId, options);
  }
}
