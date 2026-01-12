// SDK is copied to ./sdk by sync script, import from there
// eslint-disable-next-line @typescript-eslint/no-var-requires
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const ipcClient = require('./sdk/ipc-client.js');
const { callLocalSdkIpc } = ipcClient;
// Browser operations can take a while - use 60 second timeout
const IPC_TIMEOUT_MS = 60000;
export const resolveAgentId = () => {
    return process.env.AGLIT_AGENT_ID || process.env.AGENT_ID || 'root-agent';
};
// Generate a random session ID for this process (persists across calls within same run)
const processSessionId = `tool-${Date.now().toString(36)}-${Math.random().toString(16).slice(2, 8)}`;
export const resolveSessionId = (_fallbackPrefix) => {
    const fromEnv = process.env.AGLIT_SESSION_ID || process.env.SESSION_ID || process.env.SESSION;
    if (fromEnv && fromEnv.trim()) {
        return fromEnv.trim();
    }
    // Use a unique session ID per process to avoid sharing browser windows between tools
    return processSessionId;
};
const resolveApiKey = () => {
    const key = process.env.PUBLIC_CHAT_API_KEY ||
        process.env.AGLIT_CHAT_API_KEY ||
        process.env.AGLIT_API_KEY ||
        '';
    return key.trim().length > 0 ? key.trim() : undefined;
};
const buildRequestId = (prefix) => {
    return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(16).slice(2, 8)}`;
};
export async function runTool(request) {
    const agentId = request.agentId || resolveAgentId();
    const sessionId = request.sessionId || resolveSessionId('web-app-tool');
    // Build properly typed arguments with required x_aglit_tool_reason
    const toolArgs = {
        ...request.args,
        x_aglit_tool_reason: request.reason,
    };
    const apiKey = resolveApiKey();
    const timeoutMs = request.timeoutMs ?? IPC_TIMEOUT_MS;
    const body = {
        jsonrpc: '2.0',
        id: buildRequestId('tool'),
        params: {
            name: request.toolName,
            arguments: toolArgs,
        },
        context: { agentId, sessionId },
    };
    console.error(`[runTool] Calling ${request.toolName} with timeout ${timeoutMs}ms`);
    try {
        const result = await callLocalSdkIpc({
            method: 'POST',
            path: `/agents/${encodeURIComponent(agentId)}/tools/execute`,
            body,
            headers: apiKey ? { 'x-api-key': apiKey } : undefined,
        }, { timeoutMs });
        console.error(`[runTool] ${request.toolName} completed`);
        return { data: result };
    }
    catch (error) {
        console.error(`[runTool] ${request.toolName} error:`, error instanceof Error ? error.message : String(error));
        throw error;
    }
}
export function unwrapToolResult(response) {
    const result = response?.data?.result ?? response?.result ?? null;
    if (!result)
        return null;
    if (result._meta && typeof result._meta === 'object') {
        return { ...result, ...result._meta };
    }
    return result;
}
export const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));
