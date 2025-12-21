const {
  executeTool,
  baseUrl,
  agentId,
  makeSessionId,
  enableAutoApproveTools,
  unwrapResult,
} = require('./shared');

async function runBrowserExample() {
  const sessionId = makeSessionId('browser');
  await enableAutoApproveTools(sessionId);

  const nav = await executeTool({
    baseUrl,
    agentId,
    request: {
      jsonrpc: '2.0',
      id: `nav-${sessionId}`,
      params: {
        name: 'p1_browser_session',
        arguments: {
          operation: 'navigate',
          url: 'https://example.com',
          x_aglit_ai_tool_reason: 'SDK examples: load example.com',
        },
      },
      context: { sessionId, agentId },
    },
  });

  const navResult = unwrapResult(nav);
  const windowId = navResult?.windowId;
  if (!windowId) {
    throw new Error('Failed to start browser session');
  }

  const js = await executeTool({
    baseUrl,
    agentId,
    request: {
      jsonrpc: '2.0',
      id: `js-${sessionId}`,
      params: {
        name: 'p1_browser_action',
        arguments: {
          operation: 'execute_javascript',
          windowId,
          code: 'document.title',
          x_aglit_ai_tool_reason: 'SDK examples: read page title',
        },
      },
      context: { sessionId, agentId },
    },
  });

  const jsResult = unwrapResult(js);
  return { windowId, title: jsResult?.result ?? navResult?.title ?? null };
}

if (require.main === module) {
  runBrowserExample()
    .then(res => {
      console.log('[browser] success', res);
    })
    .catch(err => {
      console.error('[browser] failed', err);
      process.exitCode = 1;
    });
}

module.exports = { runBrowserExample };
