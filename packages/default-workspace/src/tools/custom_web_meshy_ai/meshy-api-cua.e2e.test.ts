/**
 * CUA smoke for Meshy's REST API integration.
 *
 * This uses Aglit's user-visible tools as the proof path:
 * - p1_browser opens the authoritative Meshy Balance API docs.
 * - p1_terminal runs meshy-api-smoke.ts and shows the structured result.
 *
 * Run:
 *   MESHY_API_CUA_E2E=1 pnpm exec jest --config packages/desktop-app/api/jest.integration.config.js packages/default-workspace/src/tools/custom_web_meshy_ai/meshy-api-cua.e2e.test.ts --runInBand
 *
 * Defaults to Meshy's documented dummy test key, which does not consume credits.
 * To check the real account balance from MESHY_API_KEY/.env without generation:
 *   MESHY_API_CUA_E2E=1 MESHY_API_CUA_USE_REAL=1 pnpm exec jest --config packages/desktop-app/api/jest.integration.config.js packages/default-workspace/src/tools/custom_web_meshy_ai/meshy-api-cua.e2e.test.ts --runInBand
 */

import { TestHarness } from '@aglit-ai/testing';

const TEST_TIMEOUT_MS = 120_000;
const RUN_CUA = process.env.MESHY_API_CUA_E2E === '1';
const USE_REAL_KEY = process.env.MESHY_API_CUA_USE_REAL === '1';
const TEST_AGENT_ID = `meshy-api-cua-${Date.now().toString(36)}`;
const SMOKE_SCRIPT =
  'packages/default-workspace/src/tools/custom_web_meshy_ai/meshy-api-smoke.ts';

describe('Meshy API CUA smoke', () => {
  let harness: TestHarness;
  let serverAvailable = false;
  let agentId = '';

  beforeAll(async () => {
    jest.setTimeout(TEST_TIMEOUT_MS);
    harness = new TestHarness();
    serverAvailable = await harness.ensureServerAvailable();
    if (!serverAvailable) {
      console.log('Skipping Meshy API CUA smoke: dev server is not available.');
      return;
    }

    const agent = await harness.createTestAgent({
      id: TEST_AGENT_ID,
      name: 'Meshy API CUA Smoke',
      shortDescription: 'Runs Meshy API smoke tests through visible browser and terminal tools',
      toolIds: ['p1_browser', 'p1_terminal'],
      hidden: true,
    });
    agentId = agent.id;
  }, 60_000);

  afterAll(async () => {
    if (harness) {
      await harness.cleanup();
    }
  });

  it(
    'opens Meshy API docs and verifies the balance/list REST calls through p1_terminal',
    async () => {
      if (!RUN_CUA) {
        console.log('Skipping Meshy API CUA smoke. Set MESHY_API_CUA_E2E=1 to run.');
        return;
      }
      if (!serverAvailable || !agentId) {
        return;
      }

      const sessionId = `meshy-api-cua-${Date.now().toString(36)}`;
      const docsResult = await harness.executeTool(
        'p1_browser',
        {
          action: 'navigate',
          url: 'https://docs.meshy.ai/api/balance',
          openInBackground: true,
          background: true,
        },
        agentId,
        {
          sessionId,
          timeout: 60_000,
          reason: 'Open Meshy Balance API docs as visible proof for the API endpoint under test',
        }
      );

      if (!docsResult.success) {
        console.log(`Meshy docs navigation failed: ${docsResult.error || docsResult.response}`);
      } else {
        expect(harness.extractWindowId(docsResult)).toBeTruthy();
      }

      const keyFlag = USE_REAL_KEY ? '' : '--dummy';
      const command = [
        'node',
        '--experimental-strip-types',
        SMOKE_SCRIPT,
        keyFlag,
        '--balance',
        '--list',
        '--json',
      ]
        .filter(Boolean)
        .join(' ');

      const terminalResult = await harness.executeTool(
        'p1_terminal',
        {
          action: 'query',
          command,
        },
        agentId,
        {
          sessionId,
          timeout: 90_000,
          reason: 'Run Meshy REST smoke test without exposing the API key',
        }
      );

      if (!terminalResult.success) {
        throw new Error(terminalResult.error || terminalResult.response || 'p1_terminal failed');
      }

      const response = String(terminalResult.response || '');
      expect(response).toContain('"apiBaseUrl": "https://api.meshy.ai"');
      expect(response).toContain('"errors": []');
      expect(response).toContain(USE_REAL_KEY ? '"keyMode": "real"' : '"keyMode": "dummy"');
    },
    TEST_TIMEOUT_MS
  );
});

