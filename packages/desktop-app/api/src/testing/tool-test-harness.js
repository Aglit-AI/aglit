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
 *     toolIds: ['p1_browser_session', 'p1_browser_action'],
 *   });
 *   const result = await harness.executeTool('p1_browser_session', { operation: 'navigate', url: 'https://example.com' }, agent.id);
 */
export class TestHarness {
    serverUrl;
    createdAgents = [];
    createdCustomTools = [];
    constructor(options = {}) {
        const port = options.port || process.env.SERVER_PORT || process.env.PORT || '49217';
        this.serverUrl = `http://localhost:${port}`;
    }
    get baseUrl() {
        return this.serverUrl;
    }
    /**
     * Check if the server is available and throw if not.
     */
    async ensureServerAvailable() {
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
    async checkServerHealth() {
        try {
            const response = await fetch(`${this.serverUrl}/health`, { method: 'GET' });
            return response.ok;
        }
        catch {
            return false;
        }
    }
    /**
     * Create a test agent with auto-approval for all specified tools.
     * If agent exists, it will be updated/overwritten.
     */
    async createTestAgent(config) {
        const agentId = config.id || `test-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
        // Build tool context overrides for auto-approval
        const toolIdToAgentSpecificToolContext = {};
        for (const toolId of config.toolIds) {
            toolIdToAgentSpecificToolContext[toolId] = { x_aglit_ai_requires_approval: false };
        }
        const agentConfig = {
            id: agentId,
            name: config.name,
            shortDescription: config.shortDescription || `Test agent: ${config.name}`,
            provider: config.provider,
            model: config.model,
            categories: config.categories,
            toolIds: config.toolIds,
            toolIdToAgentSpecificToolContext,
            systemPrompt: config.systemPrompt || 'You are a test agent. Keep responses concise.',
            hidden: config.hidden ?? true,
            memoryEnabled: config.memoryEnabled,
            securityConfig: config.securityConfig,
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
     * Delete an agent using the p1_agent tool via root-agent.
     */
    async deleteAgent(agentId) {
        try {
            const result = await this.executeTool('p1_agent', { action: 'delete', agentId }, 'root-agent', { timeout: 10000 } // Short timeout for cleanup
            );
            if (result.success) {
                console.log(`   Deleted test agent: ${agentId}`);
            }
            else {
                // Silently continue - agent will be overwritten on next create
            }
        }
        catch {
            // Silently continue - agent will be overwritten on next create
        }
    }
    /**
     * Clean up all agents created during the test.
     */
    async cleanup() {
        for (const agentId of this.createdAgents) {
            await this.deleteAgent(agentId);
        }
        this.createdAgents = [];
        for (const tool of this.createdCustomTools) {
            await this.deleteCustomTool(tool.toolId, tool.version);
        }
        this.createdCustomTools = [];
    }
    /**
     * Fetch the /user/tools API response (includes first-party tool summaries + custom tools).
     */
    async getUserTools() {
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
    async getChat(sessionId, options) {
        const result = await this.executeTool('p1_chat', {
            action: 'get',
            sessionId,
            agentId: options.agentId,
        }, 'root-agent', { timeout: 30000 });
        if (!result.success) {
            throw new Error(`Failed to get chat: ${result.error || 'Unknown error'}`);
        }
        // Extract the result from the tool response
        const data = result.rawResult?._meta?.result ?? result.rawResult;
        if (!data || data.operation !== 'get') {
            throw new Error(`Unexpected response from p1_chat: ${JSON.stringify(data)}`);
        }
        return data;
    }
    async deleteBrowserSessionResources(sessionId) {
        return await this.deleteSessionResources(`/browser-profiles/sessions/${encodeURIComponent(sessionId)}/resources`);
    }
    async deleteDesktopSessionResources(sessionId) {
        return await this.deleteSessionResources(`/desktop-app-profiles/sessions/${encodeURIComponent(sessionId)}/resources`);
    }
    async deleteTerminalSessionResources(sessionId) {
        return await this.deleteSessionResources(`/terminal-profiles/sessions/${encodeURIComponent(sessionId)}/resources`);
    }
    async deleteSessionResources(pathname) {
        const response = await fetch(`${this.serverUrl}${pathname}`, { method: 'DELETE' });
        if (!response.ok) {
            const text = await response.text();
            throw new Error(`Failed to delete session resources: HTTP ${response.status}: ${text}`);
        }
        return await response.json();
    }
    /**
     * Delete chat via p1_chat tool with action: 'delete'.
     * @param sessionId The session ID to delete
     * @param agentId The agent ID associated with the session
     */
    async deleteChat(sessionId, agentId) {
        try {
            const result = await this.executeTool('p1_chat', {
                action: 'delete',
                sessionId,
                agentId,
            }, 'root-agent', { timeout: 30000 });
            if (!result.success) {
                return false;
            }
            // Extract the result from the tool response
            const data = result.rawResult?._meta?.result ?? result.rawResult;
            return data?.deleted === true;
        }
        catch {
            return false;
        }
    }
    /**
     * Approve a pending tool execution (used by chat-based flows when approvals are enabled).
     */
    async approvePendingTool(params) {
        // Use p1_system tool with approve action
        const response = await fetch(`${this.serverUrl}/agents/${encodeURIComponent(params.agentId)}/tools/execute`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                toolName: 'p1_system',
                args: {
                    action: 'approve',
                    toolExecutionId: params.toolExecutionId,
                    tool: {
                        name: params.toolName,
                        resolvedId: params.toolName,
                        arguments: params.arguments ?? {},
                    },
                    targetSessionId: params.sessionId,
                },
                x_aglit_ai_tool_reason: 'Test: Approve pending tool',
            }),
        });
        if (!response.ok) {
            const text = await response.text();
            throw new Error(`Failed to approve pending tool: HTTP ${response.status}: ${text}`);
        }
        return await response.json();
    }
    /**
     * Create a custom tool via POST /user/tools. This creates metadata + initializes the tool directory.
     */
    async createCustomTool(payload) {
        const response = await fetch(`${this.serverUrl}/user/tools`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
        });
        if (!response.ok) {
            const text = await response.text();
            throw new Error(`Failed to create custom tool: HTTP ${response.status}: ${text}`);
        }
        const tool = await response.json();
        const toolId = tool?.id;
        if (typeof toolId === 'string' && toolId.trim()) {
            this.createdCustomTools.push({ toolId, version: 0 });
        }
        return tool;
    }
    /**
     * Write/update a file inside a tool directory via POST /system/write-tool-file.
     */
    async writeToolFile(params) {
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
    async deleteCustomTool(toolId, version) {
        try {
            const url = new URL(`${this.serverUrl}/user/tools/${encodeURIComponent(toolId)}`);
            if (version !== undefined) {
                url.searchParams.set('version', String(version));
            }
            const response = await fetch(url.toString(), { method: 'DELETE' });
            if (!response.ok) {
                return false;
            }
            const payload = await response.json().catch(() => null);
            return payload?.success === true;
        }
        catch {
            return false;
        }
    }
    /**
     * Execute a tool via the API.
     */
    async executeTool(toolName, args, agentId, options) {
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
                    .filter((chunk) => chunk?.type === 'text' && typeof chunk?.text === 'string')
                    .map((chunk) => chunk.text)
                    .join('\n');
            }
            else if (typeof toolResult?.text === 'string') {
                text = toolResult.text;
            }
            else if (typeof content === 'string') {
                text = content;
            }
            const isError = toolResult?.isError === true;
            const returnedSessionId = toolResult?._meta?.sessionId ?? sessionId;
            return {
                success: !isError,
                response: text,
                error: isError ? text : undefined,
                rawResult: toolResult,
                sessionId: returnedSessionId,
            };
        }
        catch (error) {
            clearTimeout(timeoutId);
            return { success: false, response: '', error: error.message };
        }
    }
    /**
     * Extract windowId from a tool result.
     */
    extractWindowId(result) {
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
    looksLikeProviderMisconfiguration(result) {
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
    parseStructuredResponse(responseText) {
        try {
            return JSON.parse(responseText);
        }
        catch {
            return null;
        }
    }
}
