const {
  createChat,
  baseUrl,
  agentId,
  makeSessionId,
  enableAutoApproveTools,
  unwrapResult,
} = require('./shared');

async function runChatExample() {
  const sessionId = makeSessionId('chat');
  await enableAutoApproveTools(sessionId);

  const response = await createChat({
    baseUrl,
    executorAgentId: agentId,
    targetAgentId: agentId,
    initialText: 'Say hello from the SDK examples.',
    sessionId,
    reason: 'SDK examples: create chat',
  });

  const result = unwrapResult(response);
  return { sessionId: response.sessionId ?? sessionId, response: result };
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
