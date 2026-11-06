const {
  executeTool,
  baseUrl,
  employeeId,
  makeSessionId,
  enableAutoApproveTools,
  unwrapResult,
} = require('./shared');

async function runAppExample() {
  const sessionId = makeSessionId('app');
  await enableAutoApproveTools(sessionId);

  const add = await executeTool({
    baseUrl,
    employeeId,
    request: {
      jsonrpc: '2.0',
      id: `todo-add-${sessionId}`,
      params: {
        name: 'p1_todo',
        arguments: {
          action: 'add',
          items: ['sdk example: verify system todo tool'],
          x_aglit_ai_tool_reason: 'SDK examples: add a todo',
        },
      },
      context: { sessionId, employeeId },
    },
  });

  const view = await executeTool({
    baseUrl,
    employeeId,
    request: {
      jsonrpc: '2.0',
      id: `todo-view-${sessionId}`,
      params: {
        name: 'p1_todo',
        arguments: {
          action: 'view',
          x_aglit_ai_tool_reason: 'SDK example: view todos',
        },
      },
      context: { sessionId, employeeId },
    },
  });

  return {
    added: unwrapResult(add),
    todos: unwrapResult(view),
  };
}

if (require.main === module) {
  runAppExample()
    .then(res => {
      console.log('[app] success', res);
    })
    .catch(err => {
      console.error('[app] failed', err);
      process.exitCode = 1;
    });
}

module.exports = { runAppExample };
