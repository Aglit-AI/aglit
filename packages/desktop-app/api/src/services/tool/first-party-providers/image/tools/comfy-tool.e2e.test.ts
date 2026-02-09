/**
 * E2E test for p1_comfy (ComfyUI runtime control).
 *
 * Prerequisites:
 *   - Dev server running locally (pnpm run dev)
 *
 * Run:
 *   - Status only (default):
 *     pnpm exec jest --config packages/desktop-app/api/jest.integration.config.js \
 *       packages/desktop-app/api/src/services/tool/first-party-providers/image/tools/comfy-tool.e2e.test.ts \
 *       --runInBand
 *
 *   - Install/start runtime checks:
 *     P1_COMFY_E2E_RUN_INSTALL_START=1 pnpm exec jest --config packages/desktop-app/api/jest.integration.config.js \
 *       packages/desktop-app/api/src/services/tool/first-party-providers/image/tools/comfy-tool.e2e.test.ts \
 *       --runInBand
 */

import { TestHarness, ToolExecutionResult } from '@aglit-ai/testing';

const TEST_TIMEOUT_MS = 60 * 60 * 1000;
const TEST_AGENT_ID = 'test-p1-comfy-e2e';

const RUN_INSTALL_START = process.env.P1_COMFY_E2E_RUN_INSTALL_START === '1';

function extractToolData(harness: TestHarness, result: ToolExecutionResult): any {
  return (
    result.rawResult?._meta?.result ?? harness.parseStructuredResponse(result.response) ?? null
  );
}

describe('p1_comfy E2E', () => {
  let harness: TestHarness;
  let serverAvailable = false;
  let agentId: string | null = null;
  let resolvedPort: number | null = null;

  const configuredPort = process.env.P1_COMFY_E2E_PORT;

  const pickFreePort = async (): Promise<number> => {
    const net = require('net');
    return await new Promise((resolve, reject) => {
      const server = net.createServer();
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        const address = server.address();
        server.close(() => resolve(address.port));
      });
    });
  };

  const baseArgs = () => ({
    port: resolvedPort ?? Number(configuredPort || 8188),
  });

  beforeAll(async () => {
    jest.setTimeout(TEST_TIMEOUT_MS);
    harness = new TestHarness();

    serverAvailable = await harness.ensureServerAvailable();
    if (!serverAvailable) {
      console.log('Server not available - p1_comfy e2e will be skipped (run pnpm run dev)');
      return;
    }

    const agent = await harness.createTestAgent({
      id: TEST_AGENT_ID,
      name: 'P1 Comfy E2E Test Agent',
      shortDescription: 'Validates p1_comfy install/status/start flow',
      provider: 'claude',
      toolIds: ['p1_comfy'],
      systemPrompt: 'You are a test agent.',
    });
    agentId = agent.id;

    resolvedPort = configuredPort ? Number(configuredPort) : await pickFreePort();
  }, 120_000);

  afterAll(async () => {
    if (harness) {
      await harness.cleanup();
    }
  });

  it(
    'returns runtime status',
    async () => {
      if (!serverAvailable || !agentId) return;

      const result = await harness.executeCustomTool(
        'p1_comfy',
        { action: 'status', ...baseArgs() },
        agentId,
        { sessionId: `p1-comfy-status-${Date.now().toString(36)}`, timeout: 120_000 }
      );

      expect(result.success).toBe(true);
      const data = extractToolData(harness, result);
      expect(data?.action).toBe('status');
      expect(typeof data?.status?.installed).toBe('boolean');
      expect(typeof data?.status?.running).toBe('boolean');
      expect(typeof data?.status?.healthy).toBe('boolean');
    },
    TEST_TIMEOUT_MS
  );

  (RUN_INSTALL_START ? it : it.skip)(
    'installs (if needed) and starts ComfyUI runtime',
    async () => {
      if (!serverAvailable || !agentId) return;

      const sessionId = `p1-comfy-install-start-${Date.now().toString(36)}`;

      const installResult = await harness.executeCustomTool(
        'p1_comfy',
        { action: 'install', ...baseArgs() },
        agentId,
        { sessionId, timeout: 600_000 }
      );
      expect(installResult.success).toBe(true);

      const startResult = await harness.executeCustomTool(
        'p1_comfy',
        { action: 'start', ...baseArgs(), startupTimeoutMs: 180_000 },
        agentId,
        { sessionId, timeout: 300_000 }
      );
      expect(startResult.success).toBe(true);

      const statusResult = await harness.executeCustomTool(
        'p1_comfy',
        { action: 'status', ...baseArgs() },
        agentId,
        { sessionId, timeout: 120_000 }
      );
      expect(statusResult.success).toBe(true);
      const statusData = extractToolData(harness, statusResult);
      expect(statusData?.status?.running).toBe(true);
      expect(statusData?.status?.healthy).toBe(true);
    },
    TEST_TIMEOUT_MS
  );
});
