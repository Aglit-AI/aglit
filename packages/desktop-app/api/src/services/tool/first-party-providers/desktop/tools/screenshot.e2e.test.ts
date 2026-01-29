/**
 * E2E tests for Desktop Screenshot Tool (p1_desktop_screenshot)
 *
 * Prerequisites:
 *   - Dev server running locally (pnpm run dev)
 *   - Desktop automation available on the host OS
 *
 * Run with:
 *   pnpm exec jest --config packages/desktop-app/api/jest.integration.config.js packages/desktop-app/api/src/services/tool/first-party-providers/desktop/tools/screenshot.e2e.test.ts --runInBand
 */

import { TestHarness } from '@aglit-ai/testing';

const TEST_TIMEOUT_MS = 60000;
const TEST_AGENT_ID = 'test-desktop-screenshot';
const TEST_APP = (() => {
  if (process.platform === 'darwin') {
    return { appId: 'com.apple.TextEdit', appName: 'TextEdit' };
  }
  if (process.platform === 'win32') {
    return { appName: 'notepad.exe' };
  }
  return { appName: 'xterm' };
})();

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

describe('Desktop Screenshot Tool (p1_desktop_screenshot) E2E', () => {
  let harness: TestHarness;
  let serverAvailable = false;
  let agentId: string | null = null;

  beforeAll(async () => {
    jest.setTimeout(TEST_TIMEOUT_MS);
    harness = new TestHarness();
    serverAvailable = await harness.ensureServerAvailable();
    if (!serverAvailable) {
      throw new Error('Server not available - start with pnpm run dev.');
    }

    try {
      const agent = await harness.createTestAgent({
        id: TEST_AGENT_ID,
        name: 'Desktop Screenshot Test Agent',
        shortDescription: 'Test agent for desktop screenshot tool',
        provider: 'claude',
        toolIds: ['p1_desktop', 'p1_desktop', 'p1_desktop'],
        systemPrompt: 'You are a test agent.',
      });
      agentId = agent.id;
    } catch (error: any) {
      throw new Error(`Failed to create test agent: ${error?.message ?? error}`);
    }
  }, 30000);

  afterAll(async () => {
    if (harness) {
      await harness.cleanup();
    }
  });

  it(
    'captures a screenshot of a test app',
    async () => {
      if (!serverAvailable || !agentId) {
        throw new Error('Server or test agent unavailable');
      }

      const sessionId = `desktop-screenshot-${Date.now().toString(36)}`;
      const appArgs = TEST_APP.appId ? { appId: TEST_APP.appId } : { appName: TEST_APP.appName };

      const openResult = await harness.executeTool(
        'p1_desktop',
        { action: 'open', ...appArgs },
        agentId,
        { sessionId }
      );
      if (!openResult.success) {
        throw new Error(`Open failed: ${openResult.error || openResult.response}`);
      }

      await sleep(1500);

      const viewResult = await harness.executeTool(
        'p1_desktop',
        { action: 'view', ...appArgs },
        agentId,
        { sessionId }
      );
      if (!viewResult.success) {
        throw new Error(`View failed: ${viewResult.error || viewResult.response}`);
      }
      const windowId = harness.extractWindowId(viewResult);
      if (!windowId) {
        throw new Error('Missing windowId');
      }

      const resolvedAppId =
        openResult.rawResult?._meta?.appId ?? TEST_APP.appId ?? TEST_APP.appName;
      if (!resolvedAppId) {
        throw new Error('Missing resolved appId for screenshot');
      }
      const screenshotResult = await harness.executeTool(
        'p1_desktop',
        { action: 'screenshot', appId: resolvedAppId, windowId: Number(windowId) },
        agentId,
        { sessionId }
      );
      if (!screenshotResult.success) {
        throw new Error(
          `Screenshot failed: ${screenshotResult.error || screenshotResult.response}`
        );
      }
      expect(screenshotResult.response).toContain('Captured');

      await harness.executeTool(
        'p1_desktop',
        { action: 'close', appId: resolvedAppId },
        agentId,
        { sessionId }
      );
    },
    TEST_TIMEOUT_MS
  );
});
