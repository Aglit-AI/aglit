/**
 * E2E tests for Desktop Window Tool (p1_desktop_window list/get_displays)
 *
 * Prerequisites:
 *   - Dev server running locally (pnpm run dev)
 *   - Desktop automation available on the host OS
 *
 * Run with:
 *   pnpm exec jest --config packages/desktop-app/api/jest.integration.config.js packages/desktop-app/api/src/services/tool/first-party-providers/desktop/tools/desktop-window.e2e.test.ts --runInBand
 */

import { TestHarness } from '@aglit-ai/testing';

const TEST_TIMEOUT_MS = 60000;
const TOOL_TIMEOUT_MS = 20000;
const TEST_AGENT_ID = 'test-desktop-window';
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

describe('Desktop Window Tool (p1_desktop_window) E2E', () => {
  let harness: TestHarness;
  let serverAvailable = false;
  let agentId: string | null = null;

  const executeDesktopTool = async (
    sessionId: string,
    args: { action: string; [key: string]: any }
  ) => {
    if (!agentId) {
      throw new Error('Test agent unavailable');
    }
    const result = await harness.executeTool('p1_desktop', args, agentId, {
      sessionId,
      timeout: TOOL_TIMEOUT_MS,
    });
    if (!result.success) {
      throw new Error(
        `Desktop tool failed (${args.action}): ${result.error || result.response}`
      );
    }
    return result;
  };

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
        name: 'Desktop Window Test Agent',
        shortDescription: 'Test agent for desktop window tool',
        provider: 'claude',
        toolIds: ['p1_desktop', 'p1_desktop'],
        systemPrompt: 'You are a test agent.',
      });
      agentId = agent.id;
    } catch (error: any) {
      throw new Error(`Failed to create test agent: ${error?.message ?? error}`);
    }
  }, 60000);

  afterAll(async () => {
    if (harness) {
      await harness.cleanup();
    }
  });

  it(
    'lists windows for a test app and returns displays',
    async () => {
      if (!serverAvailable || !agentId) {
        throw new Error('Server or test agent unavailable');
      }

      const sessionId = `desktop-window-${Date.now().toString(36)}`;

      const appArgs = TEST_APP.appId ? { appId: TEST_APP.appId } : { appName: TEST_APP.appName };
      const openResult = await executeDesktopTool(sessionId, {
        action: 'open',
        ...appArgs,
      });

      await sleep(1500);

      const resolvedAppId =
        openResult.rawResult?._meta?.appId ?? TEST_APP.appId ?? TEST_APP.appName;
      if (!resolvedAppId) {
        throw new Error('Missing resolved appId after open');
      }
      const listResult = await executeDesktopTool(sessionId, {
        action: 'list',
        appId: resolvedAppId,
      });
      const windows = listResult.rawResult?._meta?.result?.windows ?? [];
      expect(Array.isArray(windows)).toBe(true);
      expect(windows.length).toBeGreaterThan(0);

      const displaysResult = await executeDesktopTool(sessionId, {
        action: 'get_displays',
        appId: 'desktop',
      });
      const displays = displaysResult.rawResult?._meta?.result?.displays ?? [];
      expect(Array.isArray(displays)).toBe(true);
      expect(displays.length).toBeGreaterThan(0);

      await executeDesktopTool(sessionId, {
        action: 'close',
        appId: resolvedAppId,
      });
    },
    TEST_TIMEOUT_MS
  );
});
