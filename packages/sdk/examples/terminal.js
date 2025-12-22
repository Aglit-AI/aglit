const {
  executeTool,
  baseUrl,
  agentId,
  makeSessionId,
  enableAutoApproveTools,
  unwrapResult,
} = require('./shared');

async function runTerminalExample() {
  const sessionId = makeSessionId('terminal');
  await enableAutoApproveTools(sessionId);

  const open = await executeTool({
    baseUrl,
    agentId,
    request: {
      jsonrpc: '2.0',
      id: `open-${sessionId}`,
      params: {
        name: 'p1_terminal_session',
        arguments: {
          action: 'open',
          reason: 'SDK example: open terminal',
          x_aglit_ai_tool_reason: 'SDK examples: open terminal',
        },
      },
      context: { sessionId, agentId },
    },
  });

  const openResult = unwrapResult(open);
  const windowId = openResult?.windowId;
  if (!windowId) {
    throw new Error('Failed to open terminal session');
  }

  const type = await executeTool({
    baseUrl,
    agentId,
    request: {
      jsonrpc: '2.0',
      id: `type-${sessionId}`,
      params: {
        name: 'p1_terminal_session',
        arguments: {
          action: 'type',
          windowId,
          text: 'echo hello-from-sdk',
          submit_command: true,
          reason: 'SDK example: run echo',
          x_aglit_ai_tool_reason: 'SDK examples: run echo in terminal',
        },
      },
      context: { sessionId, agentId },
    },
  });

  const typeResult = unwrapResult(type);
  const output = typeResult?.output ?? typeResult?.content ?? '';

  return { windowId, output };
}

if (require.main === module) {
  runTerminalExample()
    .then(res => {
      console.log('[terminal] success', res);
    })
    .catch(err => {
      console.error('[terminal] failed', err);
      process.exitCode = 1;
    });
}

module.exports = { runTerminalExample };
