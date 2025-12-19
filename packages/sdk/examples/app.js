const {
  executeTool,
  baseUrl,
  agentId,
  makeSessionId,
  enableAutoApproveTools,
  unwrapResult,
} = require('./shared');

async function runAppExample() {
  const sessionId = makeSessionId('app');
  await enableAutoApproveTools(sessionId);

  try {
    const result = await executeTool({
      baseUrl,
      agentId,
      request: {
        jsonrpc: '2.0',
        id: `app-${sessionId}`,
        params: {
          name: 'p1_app_execute_applescript',
          arguments: {
            script: 'return "sdk-ok"',
            x_aglit_ai_tool_reason: 'SDK examples: test AppleScript runner',
          },
        },
        context: { sessionId, agentId },
      },
    });

    const data = unwrapResult(result);
    return { output: data?.result ?? data };
  } catch (err) {
    if (err?.body?.error?.message?.includes('Tool not found')) {
      return { skipped: true, reason: err.body.error.message };
    }
    throw err;
  }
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
