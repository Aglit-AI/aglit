"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.createChat = createChat;
const tools_execute_1 = require("./tools-execute");
async function createChat(params) {
    const requestId = `create-chat-${Date.now()}`;
    const sessionIdForLogs = params.sessionId ?? `sdk-${requestId}`;
    const result = await (0, tools_execute_1.executeTool)({
        baseUrl: params.baseUrl,
        agentId: params.executorAgentId,
        request: {
            jsonrpc: '2.0',
            id: requestId,
            params: {
                name: 'p1_system_chat',
                arguments: {
                    action: 'send_message',
                    message: params.initialText,
                    agent_id: params.targetAgentId ?? params.executorAgentId,
                    provider: params.provider,
                    context: params.context,
                    enable_agent_mode: params.enableAgentMode ?? false,
                    attachments: params.attachments,
                    x_aglit_tool_reason: params.x_aglit_tool_reason ?? 'SDK: createChat',
                },
            },
            context: { sessionId: sessionIdForLogs, agentId: params.executorAgentId },
        },
    });
    const toolSessionId = result.data?._meta?.sessionId ?? null;
    return { ...result, sessionId: typeof toolSessionId === 'string' ? toolSessionId : null };
}
