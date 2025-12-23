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
export declare class TestHarness {
    private serverUrl;
    private createdAgents;
    private createdCustomTools;
    constructor(options?: {
        port?: number | string;
    });
    get baseUrl(): string;
    /**
     * Check if the server is available and throw if not.
     */
    ensureServerAvailable(): Promise<boolean>;
    /**
     * Check server health without throwing.
     */
    checkServerHealth(): Promise<boolean>;
    /**
     * Create a test agent with auto-approval for all specified tools.
     * If agent exists, it will be updated/overwritten.
     */
    createTestAgent(config: TestAgentConfig): Promise<TestAgent>;
    /**
     * Delete an agent using the p1_agent tool via root-agent.
     */
    deleteAgent(agentId: string): Promise<void>;
    /**
     * Clean up all agents created during the test.
     */
    cleanup(): Promise<void>;
    /**
     * Fetch the /user/tools API response (includes first-party tool summaries + custom tools).
     */
    getUserTools(): Promise<any>;
    /**
     * Fetch chat payload via p1_chat tool with action: 'get'.
     * @param sessionId The session ID to fetch
     * @param options.agentId Required agent ID for the chat session
     */
    getChat(sessionId: string, options: {
        agentId: string;
    }): Promise<GetChatResponse>;
    deleteBrowserSessionResources(sessionId: string): Promise<any>;
    deleteDesktopSessionResources(sessionId: string): Promise<any>;
    deleteTerminalSessionResources(sessionId: string): Promise<any>;
    private deleteSessionResources;
    /**
     * Delete chat via p1_chat tool with action: 'delete'.
     * @param sessionId The session ID to delete
     * @param agentId The agent ID associated with the session
     */
    deleteChat(sessionId: string, agentId: string): Promise<boolean>;
    /**
     * Approve a pending tool execution (used by chat-based flows when approvals are enabled).
     */
    approvePendingTool(params: {
        agentId: string;
        toolExecutionId: string;
        toolName: string;
        arguments?: Record<string, any>;
        sessionId?: string;
    }): Promise<any>;
    /**
     * Create a custom tool via POST /user/tools. This creates metadata + initializes the tool directory.
     */
    createCustomTool(payload: CreateCustomToolPayload): Promise<any>;
    /**
     * Write/update a file inside a tool directory via POST /system/write-tool-file.
     */
    writeToolFile(params: {
        toolId: string;
        filePath: string;
        content: string;
        makeExecutable?: boolean;
    }): Promise<any>;
    /**
     * Delete a custom tool (or a specific version) via DELETE /user/tools/:toolId?version=.
     * When version is provided and it's the last version, this removes metadata + directory.
     */
    deleteCustomTool(toolId: string, version?: number): Promise<boolean>;
    /**
     * Execute a tool via the API.
     */
    executeTool(toolName: string, args: Record<string, any>, agentId: string, options?: ExecuteToolOptions): Promise<ToolExecutionResult>;
    /**
     * Extract windowId from a tool result.
     */
    extractWindowId(result: ToolExecutionResult): string | undefined;
    /**
     * Check if a result looks like a provider misconfiguration (missing API key, etc.)
     */
    looksLikeProviderMisconfiguration(result: ToolExecutionResult): boolean;
    /**
     * Parse JSON from a response text, returning null if invalid.
     */
    parseStructuredResponse(responseText: string): any;
}
