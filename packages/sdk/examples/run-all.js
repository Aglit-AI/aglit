const { runTerminalExample } = require('./terminal');
const { runBrowserExample } = require('./browser');
const { runAppExample } = require('./app');
const { runChatExample } = require('./chat');
const { baseUrl, agentId } = require('./shared');

async function run() {
  console.log('Using baseUrl:', baseUrl, 'agentId:', agentId);

  const terminal = await runTerminalExample();
  console.log('[run-all] terminal ok', terminal);

  const browser = await runBrowserExample();
  console.log('[run-all] browser ok', browser);

  const app = await runAppExample();
  console.log('[run-all] app ok', app);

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
