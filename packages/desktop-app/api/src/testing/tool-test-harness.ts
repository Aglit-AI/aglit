/**
 * Shared test harness for integration tests that execute tools via the API.
 *
 * Usage:
 *   import { TestHarness } from './tool-test-harness';
 *
 *   const harness = new TestHarness();
 *   await harness.ensureServerAvailable();
 *   const agent = await harness.createTestAgent({
 *     name: 'My Test Agent',
 *     toolIds: ['p1_browser', 'p1_terminal'],
 *   });
 *
 *   // Typed execution - args are validated at compile time
 *   const result = await harness.executeTool('p1_browser', { action: 'navigate', url: 'https://example.com' }, agent.id);
 *
 *   // For tools without schemas, use the untyped overload
 *   const result2 = await harness.executeToolUntyped('custom_tool', { foo: 'bar' }, agent.id);
 */

import os from 'os';
import path from 'path';
import fs from 'fs';
import { spawn, type ChildProcess } from 'child_process';

import { executeTool as sdkExecuteTool, type ToolResultWithMeta } from '@aglit-ai/sdk';
import type { TypedToolId, ToolInput } from '@aglit-ai/types';

if (process.env.NODE_ENV !== 'production') {
  const devUserData = process.env.AGLIT_USER_DATA_PATH ?? path.join(os.homedir(), '.aglit-ai-dev');
  process.env.AGLIT_USER_DATA_PATH = devUserData;

  const devIpcDir = process.env.AGLIT_SDK_IPC_DIR ?? path.join(devUserData, 'ipc');
  process.env.AGLIT_SDK_IPC_DIR = devIpcDir;

  process.env.AGLIT_SDK_IPC_CONFIG_PATH =
    process.env.AGLIT_SDK_IPC_CONFIG_PATH ?? path.join(devIpcDir, 'sdk-ipc.json');
}
export interface ToolExecutionResult {
  success: boolean;
  response: string;
  error?: string;
  rawResult?: any;
  sessionId?: string;
}

export interface TestAgentConfig {
  id?: string;
  name: string;
  shortDescription?: string;
  provider?: 'gemini' | 'claude' | 'codex' | 'qwen';
  model?: string;
  toolIds: string[];
  systemPrompt?: string;
  hidden?: boolean;
  memoryEnabled?: boolean;
  categories?: string[];
  securityConfig?: Record<string, any>;
}

export interface TestAgent {
  id: string;
  name: string;
}

export interface ExecuteToolOptions {
  /**
   * Session ID for the tool execution.
   * Defaults to 'hidden' which prevents the session from appearing in recent conversations.
   */
  sessionId?: string;
  timeout?: number;
}

export interface CreateCustomToolPayload {
  tool: Record<string, any>;
  testCases?: any[];
}

/**
 * Response from p1_chat with action: 'get'.
 * Contains the conversation payload.
 */
export interface GetChatResponse {
  success: boolean;
  operation: 'get';
  conversation: {
    id: string;
    agentId: string;
    agentName: string;
    sessionPath: string;
    startTime: string;
    lastActivity: string;
    title: string;
    messages: Array<{
      role: 'user' | 'assistant' | 'system';
      content: string;
      timestamp: string;
      [key: string]: any;
    }>;
    toolExecutions: Array<{
      id: string;
      toolName: string;
      arguments: Record<string, any>;
      result: Record<string, any>;
      isError: boolean;
      timestamp: string;
      [key: string]: any;
    }>;
    [key: string]: any;
  };
}

/**
 * Response from p1_chat with action: 'delete'.
 */
export interface DeleteChatResponse {
  success: boolean;
  operation: 'delete';
  deleted: boolean;
}

export type TestHarnessMode = 'app' | 'sandboxed';

export class TestHarness {
  private serverUrl: string;
  private createdAgents: string[] = [];
  private createdCustomTools: Array<{ toolId: string; version?: number }> = [];
  private readonly mode: TestHarnessMode;
  private serverProcess?: ChildProcess;
  private sandboxedUserDataPath?: string;

  constructor(options: { port?: number | string; mode?: TestHarnessMode } = {}) {
    this.mode = options.mode ?? 'app';
    const port = options.port || process.env.SERVER_PORT || process.env.PORT || '49217';
    this.serverUrl = `http://localhost:${port}`;
  }

  get baseUrl(): string {
    return this.serverUrl;
  }

  /**
   * Check if the server is available and throw if not.
   */
  async ensureServerAvailable(): Promise<boolean> {
    if (this.mode === 'sandboxed') {
      const started = await this.startSandboxedServer();
      if (started) {
        return true;
      }
    }

    console.log(`Checking server at ${this.serverUrl}...`);
    const available = await this.checkServerHealth();
    if (!available) {
      console.log('Server not available - start with: pnpm run dev');
    }
    return available;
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
   * Create a test agent with auto-approval for all specified tools.
   * If agent exists, it will be updated/overwritten.
   * Uses p1_agent tool via root-agent for agent creation.
   */
  async createTestAgent(config: TestAgentConfig): Promise<TestAgent> {
    const agentId = config.id || `test-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

    // Build tool context overrides for auto-approval
    const toolIdToAgentSpecificToolContext: Record<string, { requires_approval: boolean }> = {};
    for (const toolId of config.toolIds) {
      toolIdToAgentSpecificToolContext[toolId] = { requires_approval: false };
    }

    const agentConfig = {
      id: agentId,
      name: config.name,
      shortDescription: config.shortDescription || `Test agent: ${config.name}`,
      providerSettings: {
        chatProvider: config.provider,
        chatModel: config.model,
      },
      categories: config.categories,
      toolIds: config.toolIds,
      toolIdToAgentSpecificToolContext,
      systemPrompt: config.systemPrompt || 'You are a test agent. Keep responses concise.',
      hidden: config.hidden ?? true,
      memoryEnabled: config.memoryEnabled,
      securityConfig: config.securityConfig,
    };

    // Use p1_agent tool to create the agent
    const result = await this.executeTool(
      'p1_agent',
      {
        action: 'create',
        ...agentConfig,
      },
      'root-agent',
      { timeout: 30000 }
    );

    if (!result.success) {
      throw new Error(`Failed to create agent ${agentId}: ${result.error || result.response}`);
    }

    // Extract the actual agent ID from the response (the tool generates its own ID)
    const createdAgentId =
      result.rawResult?._meta?.agentId ??
      result.rawResult?.agentId ??
      result.rawResult?._meta?.result?.agentId ??
      agentId;

    // Verify the agent was created by fetching it
    const verifyResult = await this.executeTool(
      'p1_agent',
      { action: 'get', agentId: createdAgentId },
      'root-agent',
      { timeout: 10000 }
    );

    if (!verifyResult.success) {
      throw new Error(`Agent created but not found: ${createdAgentId}`);
    }

    console.log(`   Created test agent: ${createdAgentId}`);
    this.createdAgents.push(createdAgentId);

    return { id: createdAgentId, name: config.name };
  }

  /**
   * Delete an agent using the p1_agent tool via root-agent.
   */
  async deleteAgent(agentId: string): Promise<void> {
    try {
      const result = await this.executeTool(
        'p1_agent',
        { action: 'delete', agentId },
        'root-agent',
        { timeout: 10000 } // Short timeout for cleanup
      );
      if (result.success) {
        console.log(`   Deleted test agent: ${agentId}`);
      } else {
        // Silently continue - agent will be overwritten on next create
      }
    } catch {
      // Silently continue - agent will be overwritten on next create
    }
  }

  /**
   * Clean up all agents created during the test.
   */
  async cleanup(): Promise<void> {
    for (const agentId of this.createdAgents) {
      await this.deleteAgent(agentId);
    }
    this.createdAgents = [];

    for (const tool of this.createdCustomTools) {
      await this.deleteCustomTool(tool.toolId, tool.version);
    }
    this.createdCustomTools = [];

    await this.stopSandboxedServer();
  }

  /**
   * Fetch the /user/tools API response (includes first-party tool summaries + custom tools).
   */
  async getUserTools(): Promise<any> {
    const response = await fetch(`${this.serverUrl}/user/tools`, { method: 'GET' });
    if (!response.ok) {
      const text = await response.text();
      throw new Error(`Failed to get user tools: HTTP ${response.status}: ${text}`);
    }
    return await response.json();
  }

  /**
   * Fetch chat payload via p1_chat tool with action: 'get'.
   * @param sessionId The session ID to fetch
   * @param options.agentId Required agent ID for the chat session
   */
  async getChat(sessionId: string, options: { agentId: string }): Promise<GetChatResponse> {
    const result = await this.executeTool(
      'p1_chat',
      {
        action: 'get',
        sessionId,
        agentId: options.agentId,
      },
      'root-agent',
      { timeout: 30000 }
    );

    if (!result.success) {
      throw new Error(`Failed to get chat: ${result.error || 'Unknown error'}`);
    }

    // Extract the result from the tool response
    const data = result.rawResult?._meta?.result ?? result.rawResult;
    if (!data) {
      throw new Error('Unexpected empty response from p1_chat');
    }

    if (data.operation === 'get') {
      return data as GetChatResponse;
    }

    if (data.action === 'get' && data.conversation) {
      return { ...(data as any), operation: 'get' } as GetChatResponse;
    }

    throw new Error(`Unexpected response from p1_chat: ${JSON.stringify(data)}`);
  }

  async deleteBrowserSessionResources(sessionId: string): Promise<any> {
    return await this.deleteSessionResources(
      `/browser-profiles/sessions/${encodeURIComponent(sessionId)}/resources`
    );
  }

  async deleteDesktopSessionResources(sessionId: string): Promise<any> {
    return await this.deleteSessionResources(
      `/desktop-app-profiles/sessions/${encodeURIComponent(sessionId)}/resources`
    );
  }

  async deleteTerminalSessionResources(sessionId: string): Promise<any> {
    return await this.deleteSessionResources(
      `/terminal-profiles/sessions/${encodeURIComponent(sessionId)}/resources`
    );
  }

  private async deleteSessionResources(pathname: string): Promise<any> {
    try {
      const response = await fetch(`${this.serverUrl}${pathname}`, { method: 'DELETE' });
      if (!response.ok) {
        // 404 is acceptable for cleanup - resource may not exist
        if (response.status === 404) {
          return { success: true, message: 'Resource not found (already cleaned up)' };
        }
        const text = await response.text();
        throw new Error(`Failed to delete session resources: HTTP ${response.status}: ${text}`);
      }
      return await response.json();
    } catch (error: any) {
      // Swallow errors during cleanup - resource may not exist
      if (error.message?.includes('404') || error.message?.includes('not found')) {
        return { success: true, message: 'Resource not found (already cleaned up)' };
      }
      throw error;
    }
  }

  /**
   * Delete chat via p1_chat tool with action: 'delete'.
   * @param sessionId The session ID to delete
   * @param agentId The agent ID associated with the session
   */
  async deleteChat(sessionId: string, agentId: string): Promise<boolean> {
    try {
      const result = await this.executeTool(
        'p1_chat',
        {
          action: 'delete',
          sessionId,
          agentId,
        },
        'root-agent',
        { timeout: 30000 }
      );

      if (!result.success) {
        return false;
      }

      // Extract the result from the tool response
      const data = result.rawResult?._meta?.result ?? result.rawResult;
      return data?.deleted === true;
    } catch {
      return false;
    }
  }

  /**
   * Approve a pending tool execution (used by chat-based flows when approvals are enabled).
   */
  async approvePendingTool(params: {
    agentId: string;
    toolExecutionId: string;
    toolName: string;
    arguments?: Record<string, any>;
    sessionId?: string;
    manualActionId?: string;
  }): Promise<any> {
    if (this.mode === 'sandboxed') {
      const response = await this.executeToolViaHttp(
        'p1_system',
        {
          action: 'approve',
          toolExecutionId: params.toolExecutionId,
          tool: {
            name: params.toolName,
            resolvedId: params.toolName,
            arguments: params.arguments ?? {},
          },
          targetSessionId: params.sessionId,
          ...(params.manualActionId ? { manualActionId: params.manualActionId } : {}),
          x_aglit_tool_reason: 'Test: Approve pending tool',
        },
        params.agentId,
        params.sessionId ?? 'hidden'
      );
      return response.rawResult;
    }

    // Use p1_system tool with approve action
    const result = await sdkExecuteTool({
      agentId: params.agentId,
      request: {
        params: {
          name: 'p1_system',
          arguments: {
            action: 'approve',
            toolExecutionId: params.toolExecutionId,
            tool: {
              name: params.toolName,
              resolvedId: params.toolName,
              arguments: params.arguments ?? {},
            },
            targetSessionId: params.sessionId,
            ...(params.manualActionId ? { manualActionId: params.manualActionId } : {}),
            x_aglit_tool_reason: 'Test: Approve pending tool',
          },
        },
        ...(params.sessionId ? { _meta: { sessionId: params.sessionId } } : {}),
      },
    });

    return result.data;
  }

  /**
   * Create a custom tool via POST /user/tools. This creates metadata + initializes the tool directory.
   */
  async createCustomTool(payload: CreateCustomToolPayload): Promise<any> {
    const response = await fetch(`${this.serverUrl}/user/tools`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });

    if (!response.ok) {
      const text = await response.text();
      throw new Error(`Failed to create custom tool: HTTP ${response.status}: ${text}`);
    }

    const tool: any = await response.json();
    const toolId = (tool as any)?.id;
    if (typeof toolId === 'string' && toolId.trim()) {
      this.createdCustomTools.push({ toolId, version: 0 });
    }
    return tool;
  }

  /**
   * Write/update a file inside a tool directory via POST /system/write-tool-file.
   */
  async writeToolFile(params: {
    toolId: string;
    filePath: string;
    content: string;
    makeExecutable?: boolean;
  }): Promise<any> {
    const response = await fetch(`${this.serverUrl}/system/write-tool-file`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        toolId: params.toolId,
        filePath: params.filePath,
        content: params.content,
        makeExecutable: params.makeExecutable ?? false,
      }),
    });

    if (!response.ok) {
      const text = await response.text();
      throw new Error(`Failed to write tool file: HTTP ${response.status}: ${text}`);
    }

    return await response.json();
  }

  /**
   * Delete a custom tool (or a specific version) via DELETE /user/tools/:toolId?version=.
   * When version is provided and it's the last version, this removes metadata + directory.
   */
  async deleteCustomTool(toolId: string, version?: number): Promise<boolean> {
    try {
      const url = new URL(`${this.serverUrl}/user/tools/${encodeURIComponent(toolId)}`);
      if (version !== undefined) {
        url.searchParams.set('version', String(version));
      }

      const response = await fetch(url.toString(), { method: 'DELETE' });
      if (!response.ok) {
        return false;
      }
      const payload: any = await response.json().catch(() => null);
      return payload?.success === true;
    } catch {
      return false;
    }
  }

  /**
   * Execute a typed first-party tool via the API.
   * Args are validated at compile time based on the tool's schema.
   *
   * For custom tools or tools without schemas, use executeToolUntyped().
   *
   * @example
   * const result = await harness.executeTool('p1_browser', { action: 'navigate', url: 'https://example.com' }, agentId);
   */
  async executeTool<T extends TypedToolId>(
    toolName: T,
    args: ToolInput<T>,
    agentId: string,
    options?: ExecuteToolOptions
  ): Promise<ToolExecutionResult> {
    // Use 'hidden' session ID by default to prevent test tool calls from cluttering
    // the recent conversations list. Tests that need persistent sessions should
    // explicitly provide a sessionId.
    const sessionId = options?.sessionId ?? 'hidden';
    if (this.mode === 'sandboxed') {
      return this.executeToolViaHttp(toolName, args as Record<string, unknown>, agentId, sessionId);
    }
    const timeout = options?.timeout ?? 60000;

    let timeoutId: NodeJS.Timeout | undefined;

    try {
      const timeoutPromise = new Promise<never>((_, reject) => {
        timeoutId = setTimeout(() => {
          reject(new Error(`Tool execution timed out after ${timeout}ms`));
        }, timeout);
      });

      // Cast to Record to allow adding reason property (not in schema types)
      const argsWithReason = {
        ...(args as Record<string, unknown>),
        x_aglit_tool_reason: `Test: ${toolName}`,
      };

      const sdkResultPromise = sdkExecuteTool({
        agentId,
        request: {
          params: {
            name: toolName,
            arguments: argsWithReason,
          },
          _meta: { sessionId },
        },
      });

      const sdkResult = await Promise.race([sdkResultPromise, timeoutPromise]);

      if (timeoutId) {
        clearTimeout(timeoutId);
      }

      const payload = sdkResult.data;

      // Handle JSON-RPC error response
      if (payload?.error) {
        return {
          success: false,
          response: '',
          error: payload.error.message || JSON.stringify(payload.error),
        };
      }

      // Extract the actual result from JSON-RPC response
      const toolResult = (payload?.result ?? payload) as ToolResultWithMeta | undefined;
      const content = toolResult?.content;
      let text = '';

      // Parse content array
      if (Array.isArray(content)) {
        text = content
          .filter((chunk: any) => chunk?.type === 'text' && typeof chunk?.text === 'string')
          .map((chunk: any) => chunk.text)
          .join('\n');
      } else if (typeof toolResult?.text === 'string') {
        text = toolResult.text;
      } else if (typeof content === 'string') {
        text = content;
      }

      const isError = toolResult?.isError === true;
      const returnedSessionId: string | undefined =
        (toolResult?._meta?.sessionId as string | undefined) ?? sessionId;

      return {
        success: !isError,
        response: text,
        error: isError ? text : undefined,
        rawResult: toolResult,
        sessionId: returnedSessionId,
      };
    } catch (error: any) {
      if (timeoutId) {
        clearTimeout(timeoutId);
      }
      return { success: false, response: '', error: error.message };
    }
  }

  /**
   * Execute a custom tool without type checking.
   * Use this for user-created custom tools or tools without schemas.
   * For first-party tools, use executeTool() to get compile-time validation.
   */
  async executeCustomTool(
    toolName: string,
    args: Record<string, unknown>,
    agentId: string,
    options?: ExecuteToolOptions
  ): Promise<ToolExecutionResult> {
    return this.executeTool(
      toolName as TypedToolId,
      args as ToolInput<TypedToolId>,
      agentId,
      options
    );
  }

  /**
   * Extract windowId from a tool result.
   */
  extractWindowId(result: ToolExecutionResult): string | undefined {
    const meta = result.rawResult?._meta;
    const windowId = meta?.windowId ?? meta?.metadata?.windowId ?? result.rawResult?.windowId;
    if (typeof windowId === 'string' && windowId.trim().length > 0) {
      return windowId.trim();
    }
    return undefined;
  }

  /**
   * Check if a result looks like a provider misconfiguration (missing API key, etc.)
   */
  looksLikeProviderMisconfiguration(result: ToolExecutionResult): boolean {
    const haystack = `${result.error ?? ''} ${result.response ?? ''}`.toLowerCase();
    if (!haystack.trim()) {
      return false;
    }

    const patterns = [
      'provider finished without returning',
      'provider exited with code',
      'api key',
      'authentication',
      'unauthorized',
      'rate limit',
      'quota',
      'access denied',
      'not configured',
      'provider error',
      'missing api key',
      'no provider available',
      'fetch failed',
      'connection refused',
      'cannot connect',
      'econnrefused',
    ];

    return patterns.some(pattern => haystack.includes(pattern));
  }

  /**
   * Parse JSON from a response text, returning null if invalid.
   */
  parseStructuredResponse(responseText: string): any {
    try {
      return JSON.parse(responseText);
    } catch {
      return null;
    }
  }

  private async executeToolViaHttp(
    toolName: string,
    args: Record<string, unknown>,
    agentId: string,
    sessionId: string
  ): Promise<ToolExecutionResult> {
    const argsWithReason = {
      ...args,
      x_aglit_tool_reason: `Test: ${toolName}`,
    };

    const response = await fetch(
      `${this.serverUrl}/agents/${encodeURIComponent(agentId)}/tools/execute`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          params: {
            name: toolName,
            arguments: argsWithReason,
          },
          _meta: { sessionId },
        }),
      }
    );

    if (!response.ok) {
      const text = await response.text();
      return { success: false, response: '', error: `HTTP ${response.status}: ${text}` };
    }

    const payload = await response.json();
    if (payload?.error) {
      return {
        success: false,
        response: '',
        error: payload.error.message || JSON.stringify(payload.error),
      };
    }

    const toolResult = (payload?.result ?? payload) as ToolResultWithMeta | undefined;
    const content = toolResult?.content;
    let text = '';

    if (Array.isArray(content)) {
      text = content
        .filter((chunk: any) => chunk?.type === 'text' && typeof chunk?.text === 'string')
        .map((chunk: any) => chunk.text)
        .join('\n');
    } else if (typeof toolResult?.text === 'string') {
      text = toolResult.text;
    } else if (typeof content === 'string') {
      text = content;
    }

    const isError = toolResult?.isError === true;
    const returnedSessionId: string | undefined =
      (toolResult?._meta?.sessionId as string | undefined) ?? sessionId;

    return {
      success: !isError,
      response: text,
      error: isError ? text : undefined,
      rawResult: toolResult,
      sessionId: returnedSessionId,
    };
  }

  private async startSandboxedServer(): Promise<boolean> {
    if (this.serverProcess) {
      return this.checkServerHealth();
    }

    const alreadyRunning = await this.checkServerHealth();
    if (alreadyRunning) {
      return true;
    }

    const rootDir = path.resolve(__dirname, '..', '..', '..', '..', '..');
    const port = this.serverUrl.split(':').pop() || '49217';
    const tempPath = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-sandboxed-'));
    this.sandboxedUserDataPath = tempPath;

    const command = process.platform === 'win32' ? 'npx.cmd' : 'npx';
    const child = spawn(
      command,
      ['tsx', 'packages/desktop-app/api/src/standalone/sandboxed-test-server.ts'],
      {
        cwd: rootDir,
        env: {
          ...process.env,
          SERVER_PORT: port,
          PORT: port,
          AGLIT_USER_DATA_PATH: tempPath,
          AGLIT_TEST_SERVER_MODE: 'sandboxed',
          NODE_ENV: 'test',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      }
    );

    this.serverProcess = child;

    if (process.env.AGLIT_TEST_SERVER_LOGS === '1') {
      child.stdout.on('data', data => process.stdout.write(`[sandboxed-server] ${data}`));
      child.stderr.on('data', data => process.stderr.write(`[sandboxed-server] ${data}`));
    }

    const ready = await this.waitForServerHealth(20000, 250);
    if (!ready) {
      await this.stopSandboxedServer();
    }
    return ready;
  }

  private async stopSandboxedServer(): Promise<void> {
    if (!this.serverProcess) {
      if (this.sandboxedUserDataPath) {
        try {
          fs.rmSync(this.sandboxedUserDataPath, { recursive: true, force: true });
        } catch {
          // ignore cleanup errors
        }
        this.sandboxedUserDataPath = undefined;
      }
      return;
    }

    const child = this.serverProcess;
    this.serverProcess = undefined;

    await new Promise<void>(resolve => {
      child.once('exit', () => resolve());
      if (!child.killed) {
        child.kill('SIGTERM');
      } else {
        resolve();
      }
    });

    if (this.sandboxedUserDataPath) {
      try {
        fs.rmSync(this.sandboxedUserDataPath, { recursive: true, force: true });
      } catch {
        // ignore cleanup errors
      }
      this.sandboxedUserDataPath = undefined;
    }
  }

  private async waitForServerHealth(timeoutMs: number, intervalMs: number): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (await this.checkServerHealth()) {
        return true;
      }
      await new Promise(resolve => setTimeout(resolve, intervalMs));
    }
    return false;
  }
}
