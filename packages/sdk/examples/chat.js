const {
  createChat,
  baseUrl,
  employeeId,
  makeSessionId,
  enableAutoApproveTools,
  unwrapResult,
} = require('./shared');

async function runChatExample() {
  const sessionId = makeSessionId('chat');
  await enableAutoApproveTools(sessionId);

  try {
    const response = await createChat({
      baseUrl,
      executorEmployeeId: employeeId,
      targetEmployeeId: employeeId,
      initialText: 'Say hello from the SDK examples.',
      sessionId,
      x_aglit_ai_tool_reason: 'SDK examples: create chat',
    });

    const result = unwrapResult(response);
    return { sessionId: response.sessionId ?? sessionId, response: result };
  } catch (err) {
    const reason = err?.body?.error?.message ?? err?.message ?? 'Chat example failed';
    return { skipped: true, reason };
  }
}

if (require.main === module) {
  runChatExample()
    .then(res => {
      console.log('[chat] success', res);
    })
    .catch(err => {
      console.error('[chat] failed', err);
      process.exitCode = 1;
    });
}

module.exports = { runChatExample };
