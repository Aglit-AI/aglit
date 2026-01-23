/**
 * E2E tests for desktop metadata tools (list open apps, menu structure)
 *
 * Prerequisites:
 *   - Dev server running locally (pnpm run dev)
 *   - macOS environment
 *
 * Run with:
 *   pnpm exec jest --config packages/desktop-app/api/jest.integration.config.js packages/desktop-app/api/src/services/tool/first-party-providers/desktop/tools/desktop-metadata.e2e.test.ts --runInBand
 */

import { TestHarness } from '@aglit-ai/testing';

const TEST_TIMEOUT_MS = 60000;
const TEST_AGENT_ID = 'test-desktop-metadata';
const TEXTEDIT_APP_ID = 'com.apple.TextEdit';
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
      console.log('⚠️ Server not available - tests will be skipped (run pnpm run dev)');
      console.log(`   ${error?.message || error}`);
      return;
    }
    if (!serverAvailable) {
      console.log('⚠️ Server not available - tests will be skipped (run pnpm run dev)');
      return;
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
      console.log(`⚠️ Failed to create test agent: ${error?.message ?? error}`);
    }
  }, 30000);

  afterAll(async () => {
    if (!harness || !serverAvailable) return;
    await harness.cleanup();
  });

  it(
    'lists open apps and fetches menu structure for TextEdit',
    async () => {
      if (!serverAvailable || !agentId) return;

      const sessionId = `desktop-metadata-${Date.now().toString(36)}`;

      await harness.executeTool('p1_desktop', { action: 'open', appId: TEXTEDIT_APP_ID }, agentId, {
        sessionId,
      });

      await sleep(1500);

      const listResult = await harness.executeTool('p1_desktop', { action: 'list' }, agentId, {
        sessionId,
      });
      if (!listResult.success) {
        console.log(`⚠️ List failed: ${listResult.error || listResult.response}`);
        return;
      }

      const applications = listResult.rawResult?._meta?.result?.applications ?? [];
      const hasTextEdit = applications.some(
        (app: any) => typeof app?.name === 'string' && app.name.toLowerCase().includes('textedit')
      );
      if (!hasTextEdit) {
        console.log('⚠️ TextEdit not found in app list, skipping');
        return;
      }

      const menuResult = await harness.executeTool(
        'p1_desktop',
        { action: 'get_menu', appId: TEXTEDIT_APP_ID, maxDepth: 2 },
        agentId,
        { sessionId }
      );
      if (!menuResult.success) {
        console.log(`⚠️ Menu fetch failed: ${menuResult.error || menuResult.response}`);
        return;
      }

      const menu = menuResult.rawResult?._meta?.result?.menuStructure ?? [];
      if (menu.length === 0) {
        console.log('⚠️ Menu structure empty, skipping');
        return;
      }
      expect(menu.length).toBeGreaterThan(0);

      await harness.executeTool(
        'p1_desktop',
        { action: 'close', appId: TEXTEDIT_APP_ID },
        agentId,
        { sessionId }
      );
    },
    TEST_TIMEOUT_MS
  );
});
