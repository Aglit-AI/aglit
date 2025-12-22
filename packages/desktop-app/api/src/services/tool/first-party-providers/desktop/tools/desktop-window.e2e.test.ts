/**
 * E2E tests for Desktop Window Tool (p1_desktop_window list/get_displays)
 *
 * Prerequisites:
 *   - Dev server running locally (pnpm run dev)
 *   - macOS environment
 *
 * Run with:
 *   pnpm exec jest --config tests/integration/jest.config.js packages/desktop-app/api/src/services/tool/first-party-providers/desktop/tools/desktop-window.e2e.test.ts --runInBand
 */

import { TestHarness } from '../../../../../../../../../tests/integration/helpers/tool-test-harness';

const TEST_TIMEOUT_MS = 60000;
const TEST_AGENT_ID = 'test-desktop-window';
const TEXTEDIT_APP_ID = 'com.apple.TextEdit';

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

describe('Desktop Window Tool (p1_desktop_window) E2E', () => {
  let harness: TestHarness;
  let serverAvailable = false;
  let agentId: string | null = null;

  beforeAll(async () => {
    jest.setTimeout(TEST_TIMEOUT_MS);
    harness = new TestHarness();
    serverAvailable = await harness.ensureServerAvailable();
    if (!serverAvailable) {
      console.log('⚠️ Server not available - tests will be skipped (run pnpm run dev)');
      return;
    }

    try {
      const agent = await harness.createTestAgent({
        id: TEST_AGENT_ID,
        name: 'Desktop Window Test Agent',
        shortDescription: 'Test agent for desktop window tool',
        provider: 'claude',
        toolIds: ['p1_desktop_app', 'p1_desktop_window'],
        systemPrompt: 'You are a test agent.',
      });
      agentId = agent.id;
    } catch (error: any) {
      console.log(`⚠️ Failed to create test agent: ${error?.message ?? error}`);
    }
  }, 30000);

  afterAll(async () => {
    if (harness) {
      await harness.cleanup();
    }
  });

  it('lists windows for TextEdit and returns displays', async () => {
    if (!serverAvailable || !agentId) return;

    const sessionId = `desktop-window-${Date.now().toString(36)}`;

    await harness.executeTool(
      'p1_desktop_app',
      { action: 'open', appId: TEXTEDIT_APP_ID },
      agentId,
      { sessionId }
    );

    await sleep(1500);

    const listResult = await harness.executeTool(
      'p1_desktop_window',
      { action: 'list', appId: TEXTEDIT_APP_ID },
      agentId,
      { sessionId }
    );
    expect(listResult.success).toBe(true);
    const windows = listResult.rawResult?._meta?.result?.windows ?? [];
    expect(Array.isArray(windows)).toBe(true);
    expect(windows.length).toBeGreaterThan(0);

    const displaysResult = await harness.executeTool(
      'p1_desktop_window',
      { action: 'get_displays', appId: 'desktop' },
      agentId,
      { sessionId }
    );
    expect(displaysResult.success).toBe(true);
    const displays = displaysResult.rawResult?._meta?.result?.displays ?? [];
    expect(Array.isArray(displays)).toBe(true);

    await harness.executeTool(
      'p1_desktop_app',
      { action: 'close', appId: TEXTEDIT_APP_ID },
      agentId,
      { sessionId }
    );
  }, TEST_TIMEOUT_MS);
});
