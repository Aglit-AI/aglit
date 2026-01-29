/**
 * E2E tests for desktop metadata tools (list open apps, menu structure)
 *
 * Prerequisites:
 *   - Dev server running locally (pnpm run dev)
 *   - Desktop automation available on the host OS
 *
 * Run with:
 *   pnpm exec jest --config packages/desktop-app/api/jest.integration.config.js packages/desktop-app/api/src/services/tool/first-party-providers/desktop/tools/desktop-metadata.e2e.test.ts --runInBand
 */

import { TestHarness } from '@aglit-ai/testing';

const TEST_TIMEOUT_MS = 60000;
const TEST_AGENT_ID = 'test-desktop-metadata';
const TEST_APP = (() => {
  if (process.platform === 'darwin') {
    return { appId: 'com.apple.TextEdit', appName: 'TextEdit' };
  }
  if (process.platform === 'win32') {
    return { appName: 'notepad.exe' };
  }
  return { appName: 'xterm' };
})();
const SERVER_CHECK_TIMEOUT_MS = 15000;
const CREATE_AGENT_TIMEOUT_MS = 12000;

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

describe('Desktop metadata tools E2E', () => {
  let harness: TestHarness;
  let serverAvailable = false;
  let agentId: string | null = null;

  beforeAll(async () => {
    jest.setTimeout(TEST_TIMEOUT_MS);
    harness = new TestHarness();
    try {
      serverAvailable = await Promise.race([
        harness.ensureServerAvailable(),
        new Promise<boolean>((_, reject) =>
          setTimeout(
            () => reject(new Error(`Server check timed out after ${SERVER_CHECK_TIMEOUT_MS}ms`)),
            SERVER_CHECK_TIMEOUT_MS
          )
        ),
      ]);
    } catch (error: any) {
      serverAvailable = false;
      throw new Error(
        `Server not available - start with pnpm run dev. ${error?.message || error}`
      );
    }
    if (!serverAvailable) {
      throw new Error('Server not available - start with pnpm run dev.');
    }

    try {
      const agent = await Promise.race([
        harness.createTestAgent({
          id: TEST_AGENT_ID,
          name: 'Desktop Metadata Test Agent',
          shortDescription: 'Test agent for desktop metadata tools',
          provider: 'claude',
          toolIds: ['p1_desktop', 'p1_desktop', 'p1_desktop'],
          systemPrompt: 'You are a test agent.',
        }),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('Timed out creating agent')), CREATE_AGENT_TIMEOUT_MS)
        ),
      ]);
      agentId = agent.id;
    } catch (error: any) {
      throw new Error(`Failed to create test agent: ${error?.message ?? error}`);
    }
  }, 30000);

  afterAll(async () => {
    if (!harness || !serverAvailable) return;
    await harness.cleanup();
  });

  it(
    'lists open apps and fetches menu structure for a test app',
    async () => {
      if (!serverAvailable || !agentId) {
        throw new Error('Server or test agent unavailable');
      }

      const sessionId = `desktop-metadata-${Date.now().toString(36)}`;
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

      const listResult = await harness.executeTool('p1_desktop', { action: 'list' }, agentId, {
        sessionId,
      });
      if (!listResult.success) {
        throw new Error(`List failed: ${listResult.error || listResult.response}`);
      }

      const applications =
        listResult.rawResult?._meta?.apps ??
        listResult.rawResult?._meta?.applications ??
        listResult.rawResult?._meta?.result?.applications ??
        [];
      const rawExpected = (TEST_APP.appName ?? TEST_APP.appId ?? '').toLowerCase();
      const expectedBase = rawExpected.replace(/\.exe$/, '');
      const hasApp = applications.some((app: any) => {
        if (typeof app?.name !== 'string') return false;
        const name = app.name.toLowerCase();
        return (expectedBase && name.includes(expectedBase)) || (rawExpected && name.includes(rawExpected));
      });
      expect(hasApp).toBe(true);

      const resolvedAppId =
        openResult.rawResult?._meta?.appId ?? TEST_APP.appId ?? TEST_APP.appName;
      if (!resolvedAppId) {
        throw new Error('Missing resolved appId for menu fetch');
      }
      const menuResult = await harness.executeTool(
        'p1_desktop',
        { action: 'get_menu', appId: resolvedAppId, maxDepth: 2 },
        agentId,
        { sessionId }
      );
      if (!menuResult.success) {
        throw new Error(`Menu fetch failed: ${menuResult.error || menuResult.response}`);
      }

      const menu = menuResult.rawResult?._meta?.result?.menuStructure ?? [];
      expect(menu.length).toBeGreaterThan(0);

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
