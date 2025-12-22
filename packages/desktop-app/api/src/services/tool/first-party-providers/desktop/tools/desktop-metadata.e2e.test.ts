/**
 * E2E tests for desktop metadata tools (list open apps, menu structure)
 *
 * Prerequisites:
 *   - Dev server running locally (pnpm run dev)
 *   - macOS environment
 *
 * Run with:
 *   pnpm exec jest --config tests/integration/jest.config.js packages/desktop-app/api/src/services/tool/first-party-providers/desktop/tools/desktop-metadata.e2e.test.ts --runInBand
 */

import { TestHarness } from '../../../../../../../../../tests/integration/helpers/tool-test-harness';

const TEST_TIMEOUT_MS = 60000;
const TEST_AGENT_ID = 'test-desktop-metadata';
const TEXTEDIT_APP_ID = 'com.apple.TextEdit';

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

describe('Desktop metadata tools E2E', () => {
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
        name: 'Desktop Metadata Test Agent',
        shortDescription: 'Test agent for desktop metadata tools',
        provider: 'claude',
        toolIds: [
          'p1_desktop_app',
          'p1_desktop_list_open_applications',
          'p1_desktop_menu_structure',
        ],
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

  it('lists open apps and fetches menu structure for TextEdit', async () => {
    if (!serverAvailable || !agentId) return;

    const sessionId = `desktop-metadata-${Date.now().toString(36)}`;

    await harness.executeTool(
      'p1_desktop_app',
      { action: 'open', appId: TEXTEDIT_APP_ID },
      agentId,
      { sessionId }
    );

    await sleep(1500);

    const listResult = await harness.executeTool(
      'p1_desktop_list_open_applications',
      {},
      agentId,
      { sessionId }
    );
    expect(listResult.success).toBe(true);

    const applications = listResult.rawResult?._meta?.result?.applications ?? [];
    const hasTextEdit = applications.some(
      (app: any) =>
        typeof app?.name === 'string' && app.name.toLowerCase().includes('textedit')
    );
    expect(hasTextEdit).toBe(true);

    const menuResult = await harness.executeTool(
      'p1_desktop_menu_structure',
      { appId: TEXTEDIT_APP_ID, maxDepth: 2 },
      agentId,
      { sessionId }
    );
    expect(menuResult.success).toBe(true);

    const menu = menuResult.rawResult?._meta?.result?.menuStructure ?? [];
    expect(menu.length).toBeGreaterThan(0);

    await harness.executeTool(
      'p1_desktop_app',
      { action: 'close', appId: TEXTEDIT_APP_ID },
      agentId,
      { sessionId }
    );
  }, TEST_TIMEOUT_MS);
});
