/**
 * E2E tests for printer tool via p1_device (device=printers).
 *
 * Prerequisites:
 *   - Dev server running locally (pnpm run dev)
 *   - Set RUN_PRINTERS_E2E=true to enable the test
 *
 * Run with:
 *   RUN_PRINTERS_E2E=true pnpm exec jest --config packages/desktop-app/api/jest.integration.config.js packages/desktop-app/api/src/services/tool/first-party-providers/printers/tools/printers-tool.e2e.test.ts --runInBand
 */

import { TestHarness } from '@aglit-ai/testing';

const TEST_TIMEOUT_MS = 30000;
const TEST_AGENT_ID = 'test-printers-tool';

const shouldRunE2E = process.env.RUN_PRINTERS_E2E === 'true';
const describePrinters = shouldRunE2E ? describe : describe.skip;

const parsePayloadFromText = (response: string): Record<string, any> | null => {
  const start = response.indexOf('{');
  const end = response.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) {
    return null;
  }
  try {
    return JSON.parse(response.slice(start, end + 1));
  } catch {
    return null;
  }
};

const extractPayload = (result: {
  response: string;
  rawResult?: any;
}): Record<string, any> | null => {
  const fromText = parsePayloadFromText(result.response || '');
  if (fromText) {
    return fromText;
  }

  const rawText = Array.isArray(result.rawResult?.content)
    ? result.rawResult.content
        .filter((chunk: any) => chunk?.type === 'text' && typeof chunk?.text === 'string')
        .map((chunk: any) => chunk.text)
        .join('\n')
    : '';

  return parsePayloadFromText(rawText);
};

describePrinters('Printers tool (p1_device printers) E2E', () => {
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
        name: 'Printers Tool Test Agent',
        shortDescription: 'Test agent for p1_device printers',
        provider: 'claude',
        toolIds: ['p1_device'],
        systemPrompt: 'You are a test agent.',
      });
      agentId = agent.id;
    } catch (error: any) {
      console.log(`⚠️ Failed to create test agent: ${error?.message ?? error}`);
    }
  }, 20000);

  afterAll(async () => {
    if (harness) {
      await harness.cleanup();
    }
  });

  it(
    'lists printers',
    async () => {
      if (!serverAvailable || !agentId) return;

      const listResult = await harness.executeTool(
        'p1_device',
        { device: 'printers', action: 'list_printers', args: { includeOffline: true } },
        agentId,
        { sessionId: `printers-list-${Date.now().toString(36)}` }
      );

      if (!listResult.success) {
        console.log('⚠️ list_printers failed:', listResult.response);
      }
      expect(listResult.success).toBe(true);

      const payload = extractPayload(listResult);
      expect(payload?.action).toBe('list_printers');

      const printers = Array.isArray(payload?.printers) ? payload.printers : [];
      console.log(`Printers discovered: ${printers.length}`);
    },
    TEST_TIMEOUT_MS
  );
});
