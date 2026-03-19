'use strict';
Object.defineProperty(exports, '__esModule', { value: true });
exports.createChat = createChat;
const tools_execute_1 = require('./tools-execute');
async function createChat(params) {
  const requestId = `create-chat-${Date.now()}`;
  const sessionIdForLogs = params.sessionId ?? `sdk-${requestId}`;
  const targetAgentId = params.targetAgentId ?? params.executorAgentId;
  const enableAgentModeDefault =
    params.executorAgentId === 'root-agent' && targetAgentId === 'root-agent';
  const enableAgentMode = params.enableAgentMode ?? enableAgentModeDefault;
  const result = await (0, tools_execute_1.executeTool)({
    agentId: params.executorAgentId,
    request: {
      jsonrpc: '2.0',
      id: requestId,
      params: {
        name: 'p1_system_chat',
        arguments: {
          action: 'send_message',
          message: params.initialText,
          agent_id: targetAgentId,
          provider: params.provider,
          context: params.context,
          enable_agent_mode: enableAgentMode,
          attachments: params.attachments,
          x_aglit_ai_tool_reason: params.x_aglit_ai_tool_reason ?? 'SDK: createChat',
        },
      },
      context: { sessionId: sessionIdForLogs, agentId: params.executorAgentId },
    },
  });
  const toolSessionId = result.data?._meta?.sessionId ?? null;
  return { ...result, sessionId: typeof toolSessionId === 'string' ? toolSessionId : null };
}
