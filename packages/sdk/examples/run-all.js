const { runTerminalExample } = require('./terminal');
const { runBrowserExample } = require('./browser');
const { runAppExample } = require('./app');
const { runChatExample } = require('./chat');
const { runOpenAIExample } = require('./openai-sdk');
const { runMcpExample } = require('./mcp');
const { baseUrl, agentId } = require('./shared');

async function run() {
  console.log('Using baseUrl:', baseUrl, 'agentId:', agentId);

  const terminal = await runTerminalExample();
  console.log('[run-all] terminal ok', terminal);

  const browser = await runBrowserExample();
  console.log('[run-all] browser ok', browser);

  const app = await runAppExample();
  console.log('[run-all] app ok', app);

  const openai = await runOpenAIExample();
  if (openai?.skipped) {
    console.log('[run-all] openai skipped', openai.reason ?? '');
  } else {
    console.log('[run-all] openai ok', openai);
  }

  const mcp = await runMcpExample();
  if (mcp?.skipped) {
    console.log('[run-all] mcp skipped', mcp.reason ?? '');
  } else {
    console.log('[run-all] mcp ok', mcp);
  }

  const chat = await runChatExample();
  console.log('[run-all] chat ok', chat);
}

if (require.main === module) {
  run().catch(err => {
    console.error('[run-all] failed', err);
    process.exitCode = 1;
  });
}

module.exports = { run };
