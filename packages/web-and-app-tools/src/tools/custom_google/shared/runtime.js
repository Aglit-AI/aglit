"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.sleep = exports.resolveSessionId = exports.resolveAgentId = void 0;
exports.runTool = runTool;
exports.unwrapToolResult = unwrapToolResult;
const node_path_1 = __importDefault(require("node:path"));
const DEFAULT_DEV_PORT = '49217';
const DEFAULT_PROD_PORT = '49117';
let cachedExecuteTool = null;
const resolveExecuteTool = () => {
    if (cachedExecuteTool) {
        return cachedExecuteTool;
    }
    const candidates = [
        '@aglit-ai/sdk',
        node_path_1.default.join(__dirname, 'sdk', 'tools-execute.js'),
    ];
    let lastError;
    for (const candidate of candidates) {
        try {
            const mod = require(candidate);
            if (typeof mod.executeTool === 'function') {
                cachedExecuteTool = mod.executeTool;
                return cachedExecuteTool;
            }
            lastError = new Error(`executeTool export missing in ${candidate}`);
        }
        catch (error) {
            lastError = error;
        }
    }
    const message = lastError instanceof Error ? lastError.message : String(lastError);
    throw new Error(`Failed to load Aglit SDK for tool execution: ${message}`);
};
const buildBaseUrls = () => {
    const serverPort = process.env.SERVER_PORT ||
        process.env.PORT ||
        process.env.AGLIT_SERVER_PORT ||
        process.env.AGLIT_DESKTOP_SERVER_PORT ||
        DEFAULT_DEV_PORT;
    const baseHost = process.env.AGLIT_HOST || '[::1]';
    const candidates = [
        process.env.AGLIT_DESKTOP_BASE_URL,
        process.env.AGLIT_BASE_URL,
        process.env.AGLIT_API_URL,
        `http://${baseHost}:${serverPort}`,
        serverPort !== DEFAULT_PROD_PORT ? `http://${baseHost}:${DEFAULT_PROD_PORT}` : null,
    ];
    return candidates.filter((value) => !!value && value.trim().length > 0);
};
const resolveAgentId = () => {
    return process.env.AGLIT_AGENT_ID || process.env.AGENT_ID || 'root-agent';
};
exports.resolveAgentId = resolveAgentId;
const resolveSessionId = (fallbackPrefix) => {
    const fromEnv = process.env.AGLIT_SESSION_ID || process.env.SESSION_ID || process.env.SESSION;
    if (fromEnv && fromEnv.trim()) {
        return fromEnv.trim();
    }
    return `${fallbackPrefix}-${Date.now().toString(36)}`;
};
exports.resolveSessionId = resolveSessionId;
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
async function runTool(request) {
    const agentId = request.agentId || (0, exports.resolveAgentId)();
    const sessionId = request.sessionId || (0, exports.resolveSessionId)('web-app-tool');
    const baseUrls = buildBaseUrls();
    if (baseUrls.length === 0) {
        throw new Error('No API base URL available for tool execution.');
    }
    const executeTool = resolveExecuteTool();
    const toolArgs = {
        ...request.args,
        x_aglit_tool_reason: request.reason,
    };
    const payload = {
        jsonrpc: '2.0',
        id: buildRequestId('tool'),
        params: {
            name: request.toolName,
            arguments: toolArgs,
        },
        context: { agentId, sessionId },
    };
    const apiKey = resolveApiKey();
    let lastError;
    for (const baseUrl of baseUrls) {
        try {
            const result = await executeTool({
                baseUrl,
                agentId,
                headers: apiKey ? { 'x-api-key': apiKey } : undefined,
                request: payload,
            });
            return result;
        }
        catch (error) {
            lastError = error;
        }
    }
    throw lastError || new Error('Failed to execute tool across all base URLs.');
}
function unwrapToolResult(response) {
    const result = response?.data?.result ?? response?.result ?? null;
    if (!result)
        return null;
    if (result._meta && typeof result._meta === 'object') {
        return { ...result, ...result._meta };
    }
    return result;
}
const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));
exports.sleep = sleep;
