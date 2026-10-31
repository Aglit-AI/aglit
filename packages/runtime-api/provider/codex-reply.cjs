"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.isSuccessfulCodexReplyToolCall = isSuccessfulCodexReplyToolCall;
/** Only the owned MCP server's original successful reply receipt ends a turn.
 * Provider prose, skipped replies and another server's output grant no completion. */
function isSuccessfulCodexReplyToolCall(item, agentId) {
    const args = item.arguments;
    const result = item.result;
    return item.server === `aglit-${agentId.replace(/[^a-zA-Z0-9_-]/g, '-')}` &&
        ((item.tool === 'p1_system' && args?.action === 'respond_to_user') ||
            (item.tool === 'p1_system__respond_to_user' &&
                (args?.action === undefined || args.action === 'respond_to_user'))) &&
        item.status === 'completed' && !item.error && result?.isError !== true &&
        result?._meta?.x_aglit_tool_skipped_for_user_message !== true &&
        !result?._meta?.x_aglit_user_msg && Array.isArray(result?.content) &&
        result.content.some((block) => block.type === 'text' && block.text?.split('\n')[0] === 'Response delivered to the user.');
}
