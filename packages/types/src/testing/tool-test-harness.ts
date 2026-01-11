/**
 * Test harness for tool execution.
 * Uses IPC when running in Electron context (secure), falls back to HTTP for standalone tests.
 * Intended for internal E2E tests (web-and-app-tools, custom tools).
 */
import type { TypedToolId, ToolInput } from '../generated/tool-schemas';
import { buildChatApiUrl } from '../chat-api-client';
import { ChatApiEndpoint } from '../generated/chat-api-types';

// IPC invocation type for Electron
interface ElectronAPI {
  invoke: (channel: string, args: any) => Promise<any>;
}

// Detect Electron context (only available in browser/Electron, not in Node.js)
function getElectronAPI(): ElectronAPI | null {
  try {
    // Check if window exists and has electronAPI (browser/Electron context only)
    const globalObj = typeof globalThis !== 'undefined' ? globalThis : global;
    const win = (globalObj as any).window;
    if (!win) return null;

    const api = (win as any).electronAPI;
    if (api && typeof api.invoke === 'function') {
      return api as ElectronAPI;
    }
  } catch {
    // window doesn't exist or not accessible in this context
  }
  return null;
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
  sessionId?: string;
  timeout?: number;
}

export interface CreateCustomToolPayload {
  tool: Record<string, any>;
  testCases?: any[];
}

interface ToolResultPayload {
  content?: any;
  text?: string;
  isError?: boolean;
  _meta?: { sessionId?: string; [key: string]: unknown };
}

export class TestHarness {
  private baseUrl: string;
  private createdAgents: string[] = [];
  private createdCustomTools: Array<{ toolId: string; version?: number }> = [];

  constructor(options: { baseUrl?: string; port?: number | string } = {}) {
    const port = options.port || process.env.SERVER_PORT || process.env.PORT || '49217';
    this.baseUrl = options.baseUrl ?? `http://localhost:${port}`;
  }

  get apiBaseUrl(): string {
    return this.baseUrl;
  }

  async ensureServerAvailable(): Promise<boolean> {
    return this.checkServerHealth();
  }

  async checkServerHealth(): Promise<boolean> {
    try {
      const url = new URL('/system/health', this.baseUrl);
      const response = await fetch(url.toString(), { method: 'GET' });
      if (response.ok) {
        return true;
      }
      const legacy = await fetch(new URL('/health', this.baseUrl).toString(), { method: 'GET' });
      return legacy.ok;
    } catch {
      return false;
    }
  }

  async createTestAgent(config: TestAgentConfig): Promise<TestAgent> {
    const agentId = config.id || `test-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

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

    const result = await this.executeTool(
      'p1_agent' as TypedToolId,
      {
        action: 'create',
        ...agentConfig,
      } as ToolInput<TypedToolId>,
      'root-agent',
      { timeout: 30000 }
    );

    if (!result.success) {
      throw new Error(`Failed to create agent ${agentId}: ${result.error || result.response}`);
    }

    const createdAgentId =
      result.rawResult?._meta?.agentId ??
      result.rawResult?.agentId ??
      result.rawResult?._meta?.result?.agentId ??
      agentId;

    this.createdAgents.push(createdAgentId);
    return { id: createdAgentId, name: config.name };
  }

  async deleteAgent(agentId: string): Promise<void> {
    try {
      await this.executeTool(
        'p1_agent' as TypedToolId,
        { action: 'delete', agentId } as ToolInput<TypedToolId>,
        'root-agent',
        { timeout: 10000 }
      );
    } catch {
      // ignore cleanup errors
    }
  }

  async cleanup(): Promise<void> {
    for (const agentId of this.createdAgents) {
      await this.deleteAgent(agentId);
    }
    this.createdAgents = [];

    for (const tool of this.createdCustomTools) {
      await this.deleteCustomTool(tool.toolId, tool.version);
    }
    this.createdCustomTools = [];
  }

  async getUserTools(): Promise<any> {
    const response = await fetch(`${this.baseUrl}/user/tools`, { method: 'GET' });
    if (!response.ok) {
      const text = await response.text();
      throw new Error(`Failed to get user tools: HTTP ${response.status}: ${text}`);
    }
    return await response.json();
  }

  async createCustomTool(payload: CreateCustomToolPayload): Promise<any> {
    const response = await fetch(`${this.baseUrl}/user/tools`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });

    if (!response.ok) {
      const text = await response.text();
      throw new Error(`Failed to create custom tool: HTTP ${response.status}: ${text}`);
    }

    const tool: any = await response.json();
    const toolId = tool?.id;
    if (typeof toolId === 'string' && toolId.trim()) {
      this.createdCustomTools.push({ toolId, version: 0 });
    }
    return tool;
  }

  async writeToolFile(params: {
    toolId: string;
    filePath: string;
    content: string;
    makeExecutable?: boolean;
  }): Promise<any> {
    const response = await fetch(`${this.baseUrl}/system/write-tool-file`, {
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

  async deleteCustomTool(toolId: string, version?: number): Promise<boolean> {
    try {
      const url = new URL(`${this.baseUrl}/user/tools/${encodeURIComponent(toolId)}`);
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

  async executeTool<T extends TypedToolId>(
    toolName: T,
    args: ToolInput<T>,
    agentId: string,
    options?: ExecuteToolOptions
  ): Promise<ToolExecutionResult> {
    const sessionId = options?.sessionId ?? 'hidden';
    const timeout = options?.timeout ?? 60000;

    try {
      const argsWithReason = {
        ...(args as Record<string, unknown>),
        x_aglit_tool_reason: `Test: ${toolName}`,
      };

      // Try Electron IPC first (browser/Electron context)
      const electronAPI = getElectronAPI();
      if (electronAPI) {
        return await this.executeToolViaIPC(
          electronAPI,
          toolName,
          argsWithReason,
          agentId,
          sessionId,
          timeout
        );
      }

      // Node.js test context MUST use XPC/IPC
      // HTTP is not allowed for security reasons
      throw new Error(
        'Tool execution requires XPC/IPC - running in Node.js without Electron IPC available. ' +
        'Ensure you are running within Electron context or provide electronAPI via window.electronAPI'
      );
    } catch (error: any) {
      return { success: false, response: '', error: error.message };
    }
  }

  private async executeToolViaIPC(
    electronAPI: ElectronAPI,
    toolName: string,
    argsWithReason: any,
    agentId: string,
    sessionId: string,
    timeout: number
  ): Promise<ToolExecutionResult> {
    try {
      const response = await Promise.race([
        electronAPI.invoke('api', {
          method: 'POST',
          path: `/agents/${encodeURIComponent(agentId)}/tools/execute`,
          body: {
            params: {
              name: toolName,
              arguments: argsWithReason,
            },
            _meta: { sessionId },
          },
        }),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error(`IPC timeout after ${timeout}ms`)), timeout)
        ),
      ]);

      if (response?.error) {
        return {
          success: false,
          response: '',
          error: typeof response.error === 'string' ? response.error : JSON.stringify(response.error),
        };
      }

      const toolResult = response as ToolResultPayload | undefined;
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
    } catch (error: any) {
      return { success: false, response: '', error: error.message };
    }
  }

  async executeCustomTool(
    toolName: string,
    args: Record<string, unknown>,
    agentId: string,
    options?: ExecuteToolOptions
  ): Promise<ToolExecutionResult> {
    return this.executeTool(toolName as TypedToolId, args as ToolInput<TypedToolId>, agentId, options);
  }

  getProviderStreamUrl(agentId: string): string {
    return buildChatApiUrl({
      baseUrl: this.baseUrl,
      endpoint: ChatApiEndpoint.PROVIDER_STREAM,
      params: {},
      query: { agentId },
    });
  }
}
