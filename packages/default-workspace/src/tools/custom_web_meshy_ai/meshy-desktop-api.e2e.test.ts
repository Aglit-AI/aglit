/**
 * E2E smoke for custom_web_meshy_ai through the desktop API p1_custom path.
 *
 * Run:
 *   MESHY_DESKTOP_API_E2E=1 pnpm exec jest --config packages/desktop-app/api/jest.integration.config.js packages/default-workspace/src/tools/custom_web_meshy_ai/meshy-desktop-api.e2e.test.ts --runInBand
 *
 * This is read-only: it checks schema availability, account balance, and task listing through
 * the deployed 3P Meshy proxy. It does not create Meshy tasks or spend credits.
 */

import { TestHarness } from '@aglit-ai/testing';

const RUN_E2E = process.env.MESHY_DESKTOP_API_E2E === '1';
const TEST_TIMEOUT_MS = 120_000;

type ToolResultLike = {
  rawResult?: any;
  response: string;
};

function stripExecutionIdSuffix(text: string): string {
  return text.replace(/\n+\[Tool Execution ID: [^\]]+\]\s*$/, '');
}

function parseToolResultJson(result: ToolResultLike): any {
  const rawContent = result.rawResult?.content?.[0];
  const textToParse =
    rawContent?.type === 'text' && rawContent.text ? rawContent.text : result.response;
  const parsed = JSON.parse(stripExecutionIdSuffix(textToParse));
  if (typeof parsed === 'string') {
    const trimmed = stripExecutionIdSuffix(parsed);
    try {
      return JSON.parse(trimmed);
    } catch {
      return trimmed;
    }
  }
  return parsed;
}

function normalizeParsedResult(value: any): any {
  if (typeof value !== 'string') return value;
  const direct = stripExecutionIdSuffix(value);
  try {
    return JSON.parse(direct);
  } catch {
    return direct;
  }
}

function unwrapCustomToolResult(result: ToolResultLike): any {
  const parsed = normalizeParsedResult(parseToolResultJson(result));
  return normalizeParsedResult(parsed?.result ?? parsed);
}

describe('custom_web_meshy_ai desktop API e2e', () => {
  let harness: TestHarness;
  let serverAvailable = false;
  let agentId = '';
  const sessionId = `meshy-desktop-api-e2e-${Date.now().toString(36)}`;

  beforeAll(async () => {
    jest.setTimeout(TEST_TIMEOUT_MS);
    harness = new TestHarness();
    serverAvailable = await harness.ensureServerAvailable({
      throwOnFailure: RUN_E2E,
      timeoutMs: 5_000,
      attempts: 2,
    });
    if (!RUN_E2E || !serverAvailable) return;

    const agent = await harness.createTestAgent({
      name: 'meshy_desktop_api_e2e',
      toolIds: ['p1_custom', 'p1_system'],
      hidden: true,
    });
    agentId = agent.id;
  }, TEST_TIMEOUT_MS);

  afterAll(async () => {
    await harness?.cleanup();
  });

  it(
    'exposes Meshy actions and runs read-only proxy actions through p1_custom',
    async () => {
      if (!RUN_E2E) {
        console.log('Skipping Meshy desktop API e2e. Set MESHY_DESKTOP_API_E2E=1 to run.');
        return;
      }
      if (!serverAvailable || !agentId) return;

      const schema = await harness.executeCustomTool(
        'p1_custom',
        { action: 'get_schema', x_aglit_tool_name: 'custom_web_meshy_ai' },
        agentId,
        {
          timeout: 60_000,
          sessionId,
          reason: 'E2E schema check for Meshy custom tool through desktop API',
        }
      );
      if (!schema.success) {
        throw new Error(schema.error || schema.response || 'Meshy schema request failed');
      }

      const schemaText = schema.response || JSON.stringify(schema.rawResult || {});
      for (const action of ['meshy_check_balance', 'meshy_text_to_image', 'meshy_list_tasks']) {
        expect(schemaText).toContain(action);
      }

      const balanceResult = await harness.executeCustomTool(
        'p1_custom',
        {
          action: 'invoke',
          x_aglit_tool_name: 'custom_web_meshy_ai',
          payload: { action: 'meshy_check_balance' },
        },
        agentId,
        {
          timeout: 90_000,
          sessionId,
          reason: 'E2E Meshy balance through desktop API and 3P proxy',
        }
      );
      if (!balanceResult.success) {
        throw new Error(balanceResult.error || balanceResult.response || 'Meshy balance failed');
      }
      const balance = unwrapCustomToolResult(balanceResult);
      expect(balance?.success).toBe(true);
      expect(typeof balance?.data?.balance).toBe('number');

      const listResult = await harness.executeCustomTool(
        'p1_custom',
        {
          action: 'invoke',
          x_aglit_tool_name: 'custom_web_meshy_ai',
          payload: {
            action: 'meshy_list_tasks',
            task_type: 'text-to-3d',
            page_num: 1,
            page_size: 3,
          },
        },
        agentId,
        {
          timeout: 90_000,
          sessionId,
          reason: 'E2E Meshy task list through desktop API and 3P proxy',
        }
      );
      if (!listResult.success) {
        throw new Error(listResult.error || listResult.response || 'Meshy task list failed');
      }
      const tasks = unwrapCustomToolResult(listResult);
      expect(tasks?.success).toBe(true);
      expect(tasks?.action).toBe('meshy_list_tasks');
      expect(Array.isArray(tasks?.data)).toBe(true);
    },
    TEST_TIMEOUT_MS
  );
});
