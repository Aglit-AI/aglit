/**
 * E2E tests for the p1_desktop resolve_app action and exact app-name matching.
 *
 * Prerequisites:
 *   - Dev server running locally (pnpm run dev)
 *   - Desktop automation available on the host OS
 *   - Set RUN_DESKTOP_RESOLVE_APP_E2E=true to enable the test
 *
 * Run with:
 *   pnpm exec jest --config packages/desktop-app/api/jest.integration.config.js packages/desktop-app/api/src/services/tool/first-party-providers/desktop/tools/resolve-app.e2e.test.ts --runInBand
 */

import { TestHarness } from '@aglit-ai/testing';

const TEST_TIMEOUT_MS = 90000;
const TEST_AGENT_ID = 'test-desktop-resolve-app';
const shouldRunE2E =
  process.platform === 'darwin' && process.env.RUN_DESKTOP_RESOLVE_APP_E2E === 'true';
const describeDesktop = shouldRunE2E ? describe : describe.skip;

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

const RESOLVE_CASES = [
  { appName: 'Finder', expectedAppId: 'com.apple.finder', shouldOpen: false },
  { appName: 'System Settings', expectedAppId: 'com.apple.systemsettings', shouldOpen: true },
];

describeDesktop('Desktop resolve_app E2E', () => {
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

    const agent = await harness.createTestAgent({
      id: TEST_AGENT_ID,
      name: 'Desktop Resolve App Test Agent',
      shortDescription: 'Test agent for p1_desktop resolve_app',
      provider: 'claude',
      toolIds: ['p1_desktop'],
      systemPrompt: 'You are a test agent.',
    });
    agentId = agent.id;
  }, 30000);

  afterAll(async () => {
    if (harness) {
      await harness.cleanup();
    }
  });

  it(
    'resolves exact app ids for common macOS apps and rejects partial names',
    async () => {
      if (!serverAvailable || !agentId) {
        throw new Error('Server or test agent unavailable');
      }

      const sessionId = `desktop-resolve-app-${Date.now().toString(36)}`;

      for (const testCase of RESOLVE_CASES) {
        if (testCase.shouldOpen) {
          const openResult = await harness.executeTool(
            'p1_desktop',
            { action: 'open', appName: testCase.appName },
            agentId,
            { sessionId }
          );
          if (!openResult.success) {
            throw new Error(
              `Open failed for ${testCase.appName}: ${openResult.error || openResult.response}`
            );
          }
          await sleep(1200);
        }

        const resolveResult = await harness.executeTool(
          'p1_desktop',
          { action: 'resolve_app', appName: testCase.appName },
          agentId,
          { sessionId }
        );
        if (!resolveResult.success) {
          throw new Error(
            `resolve_app failed for ${testCase.appName}: ${resolveResult.error || resolveResult.response}`
          );
        }

        const meta = resolveResult.rawResult?._meta ?? {};
        expect(meta.appName).toBe(testCase.appName);
        expect(meta.appId).toBe(testCase.expectedAppId);
        expect(Array.isArray(meta.windows)).toBe(true);
        expect(meta.windows.length).toBeGreaterThan(0);
      }

      const partialResult = await harness.executeTool(
        'p1_desktop',
        { action: 'resolve_app', appName: 'Settings' },
        agentId,
        { sessionId }
      );
      expect(partialResult.success).toBe(false);
      expect(`${partialResult.error || partialResult.response || ''}`).toContain(
        'No application matched'
      );

      const partialViewResult = await harness.executeTool(
        'p1_desktop',
        { action: 'view', appName: 'Settings' },
        agentId,
        { sessionId }
      );
      expect(partialViewResult.success).toBe(false);
      expect(`${partialViewResult.error || partialViewResult.response || ''}`).toContain(
        'No application matched appName "Settings"'
      );
    },
    TEST_TIMEOUT_MS
  );
});
