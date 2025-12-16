/**
 * Shared test harness for integration tests that execute tools via the API.
 *
 * Usage:
 *   import { TestHarness } from '../helpers/tool-test-harness';
 *
 *   const harness = new TestHarness({ port: 49117 });
 *   await harness.ensureServerAvailable();
 *   const agent = await harness.createTestAgent({
 *     name: 'My Test Agent',
 *     toolIds: ['p1_browser_navigate', 'p1_browser_execute_javascript'],
 *   });
 *   const result = await harness.executeTool('p1_browser_navigate', { url: 'https://example.com' }, agent.id);
 */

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

export class TestHarness {
  private serverUrl: string;
  private createdAgents: string[] = [];

  constructor(options: { port?: number | string } = {}) {
    const port = options.port || process.env.SERVER_PORT || '49117';
    this.serverUrl = `http://localhost:${port}`;
  }

  /**
   * Check if the server is available and throw if not.
   */
  async ensureServerAvailable(): Promise<boolean> {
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
      const response = await fetch(`${this.serverUrl}/health`, { method: 'GET' });
      return response.ok;
    } catch {
      return false;
    }
  }

  /**
   * Create a test agent with auto-approval for all specified tools.
   * If agent exists, it will be updated/overwritten.
   */
  async createTestAgent(config: TestAgentConfig): Promise<TestAgent> {
    const agentId = config.id || `test-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

    // Build tool context overrides for auto-approval
    const toolIdToAgentSpecificToolContext: Record<string, { x_aglit_ai_requires_approval: boolean }> = {};
    for (const toolId of config.toolIds) {
      toolIdToAgentSpecificToolContext[toolId] = { x_aglit_ai_requires_approval: false };
    }

    const agentConfig = {
      id: agentId,
      name: config.name,
      shortDescription: config.shortDescription || `Test agent: ${config.name}`,
      provider: config.provider,
      model: config.model,
      toolIds: config.toolIds,
      toolIdToAgentSpecificToolContext,
      systemPrompt: config.systemPrompt || 'You are a test agent. Keep responses concise.',
      hidden: config.hidden ?? true,
    };

    const createResponse = await fetch(`${this.serverUrl}/agents`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(agentConfig),
    });

    if (!createResponse.ok) {
      const text = await createResponse.text();
      throw new Error(`Failed to create agent ${agentId}: ${text}`);
    }

    console.log(`   Created test agent: ${agentId}`);
    this.createdAgents.push(agentId);

    return { id: agentId, name: config.name };
  }

  /**
   * Delete an agent using the p1_system_delete_agent tool via root-agent.
   */
  async deleteAgent(agentId: string): Promise<void> {
    try {
      const result = await this.executeTool(
        'p1_system_delete_agent',
        { agentId },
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
  }

  /**
   * Execute a tool via the API.
   */
  async executeTool(
    toolName: string,
    args: Record<string, any>,
    agentId: string,
    options?: ExecuteToolOptions
  ): Promise<ToolExecutionResult> {
    // Use 'hidden' as the default sessionId to prevent tests from appearing in recent conversations
    const sessionId = options?.sessionId ?? 'hidden';
    const timeout = options?.timeout ?? 60000;

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeout);

    try {
      const response = await fetch(`${this.serverUrl}/agents/${agentId}/tools/execute`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          params: {
            name: toolName,
            arguments: {
              ...args,
              x_aglit_ai_tool_reason: `Test: ${toolName}`,
            },
          },
          _meta: { sessionId },
        }),
        signal: controller.signal,
      });

      clearTimeout(timeoutId);

      if (!response.ok) {
        const text = await response.text();
        return { success: false, response: '', error: `HTTP ${response.status}: ${text}` };
      }

      const payload = await response.json();

      // Handle JSON-RPC error response
      if (payload?.error) {
        return {
          success: false,
          response: '',
          error: payload.error.message || JSON.stringify(payload.error),
        };
      }

      // Extract the actual result from JSON-RPC response
      const toolResult = payload?.result ?? payload;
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
      clearTimeout(timeoutId);
      return { success: false, response: '', error: error.message };
    }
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
}
