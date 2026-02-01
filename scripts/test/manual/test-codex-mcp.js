process.env.AGLIT_SUPPRESS_STDIO_LOGS = '1';
process.env.AGLIT_LOG_LEVEL = 'debug';
const path = require('path');
const { ProviderProcessManagerService } = require('./packages/desktop-app/api/dist/services/provider/provider-process-manager-service.js');
const { ProviderInvocationRouter } = require('./packages/desktop-app/api/dist/services/provider/provider-invocation-router.js');
const { PathManager } = require('./packages/desktop-app/api/dist/utils/path-manager.js');
(async () => {
  try {
    const router = new ProviderInvocationRouter();
    const sessionPath = path.join(process.env.HOME, '.aglit-ai', 'agents', 'root-agent', 'sessions', 'mcp-test-'+Date.now());
    const request = {
      provider: 'codex',
      agentId: 'root-agent',
      sessionId: 'mcp-test-'+Date.now(),
      sessionPath,
      prompt: 'Say hi',
      workingDirectory: process.cwd(),
    };
    const handle = await router.startHostInvocation(request);
    console.log('Handle created:', handle.streamId);
    await handle.waitForCompletion();
  } catch (error) {
    console.error('Error during test:', error);
  }
})();
