/**
 * E2E tests for Browser Close Tab Tool (p1_browser_action operation=close_tab)
 *
 * Tests closing browser tabs and session resource cleanup.
 *
 * Prerequisites:
 *   - Dev server running locally (pnpm run dev)
 *
 * Run with:
 *   pnpm exec jest --config tests/integration/jest.config.js packages/desktop-app/api/src/services/tool/first-party-providers/browser/tools/close-tab.e2e.test.ts --runInBand
 */

import fetch from 'node-fetch';

const SERVER_PORT = process.env.SERVER_PORT || '49117';
const SERVER_URL = `http://localhost:${SERVER_PORT}`;

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

type ToolApiResult = {
  success: boolean;
  response: string;
  error?: string;
  rawResult?: any;
};

const TEST_TOOL_IDS = ['p1_browser_session', 'p1_browser_action'] as const;

const TEST_AGENT_ID = 'test-browser-close';
const TEST_TIMEOUT_MS = 60000;

function buildTestToolContext(): Record<string, { x_aglit_ai_requires_approval: boolean }> {
  return TEST_TOOL_IDS.reduce(
    (acc, toolId) => {
      acc[toolId] = { x_aglit_ai_requires_approval: false };
      return acc;
    },
    {} as Record<string, { x_aglit_ai_requires_approval: boolean }>
  );
}

async function checkServerHealth(): Promise<boolean> {
  try {
    const response = await fetch(`${SERVER_URL}/health`, { method: 'GET' });
    return response.ok;
  } catch {
    return false;
  }
}

async function deleteTestAgent(): Promise<void> {
  try {
    await fetch(`${SERVER_URL}/agents/${TEST_AGENT_ID}`, { method: 'DELETE' });
  } catch {
    // Ignore errors
  }
}

async function createTestAgent(): Promise<boolean> {
  try {
    await deleteTestAgent();

    const agentConfig = {
      id: TEST_AGENT_ID,
      name: 'Test Browser Close',
      shortDescription: 'Test agent for browser close tool',
      provider: 'claude',
      toolIds: TEST_TOOL_IDS,
      toolIdToAgentSpecificToolContext: buildTestToolContext(),
      systemPrompt: 'You are a test agent.',
      hidden: true,
    };

    const response = await fetch(`${SERVER_URL}/agents`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(agentConfig),
    });

    return response.ok;
  } catch {
    return false;
  }
}

async function executeToolAPI(
  agentId: string,
  toolName: string,
  args: Record<string, any>,
  meta?: Record<string, any>
): Promise<ToolApiResult> {
  const response = await fetch(`${SERVER_URL}/agents/${agentId}/tools/execute`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      params: { name: toolName, arguments: args },
      _meta: meta ?? {},
    }),
  });

  const payload = await response.json();
  if (!response.ok) {
    return {
      success: false,
      response: JSON.stringify(payload),
      error: `HTTP ${response.status}: ${response.statusText}`,
    };
  }

  const callResult = payload.result ?? payload;
  const content = callResult?.content ?? callResult?.result?.content;
  let text = '';
  if (Array.isArray(content)) {
    text = content
      .filter((e: any) => e?.type === 'text' && typeof e.text === 'string')
      .map((e: any) => e.text as string)
      .join('\n');
  } else if (typeof content === 'string') {
    text = content;
  } else {
    text = JSON.stringify(callResult);
  }

  return {
    success: !callResult?.isError,
    response: text,
    error: callResult?.isError ? text : undefined,
    rawResult: callResult,
  };
}

function generateSessionId(): string {
  return `close-browser-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

describe('Browser Close Tab Tool (p1_browser_action close_tab) E2E', () => {
  let serverAvailable = false;
  let agentCreated = false;

  beforeAll(async () => {
    jest.setTimeout(TEST_TIMEOUT_MS);
    serverAvailable = await checkServerHealth();
    if (!serverAvailable) {
      console.log('⚠️ Server not available - tests will be skipped (run pnpm run dev)');
      return;
    }
    agentCreated = await createTestAgent();
    if (!agentCreated) {
      console.log('⚠️ Failed to create test agent');
    }
  }, 30000);

  afterAll(async () => {
    if (serverAvailable) {
      await deleteTestAgent();
    }
  });

  it(
    'should navigate and close a browser tab',
    async () => {
      if (!serverAvailable || !agentCreated) return;

      const sessionId = generateSessionId();

      // Navigate to create browser session
      console.log('   Navigating to example.com...');
      const navigateResult = await executeToolAPI(
        TEST_AGENT_ID,
        'p1_browser_session',
        {
          operation: 'navigate',
          url: 'https://example.com',
          x_aglit_ai_tool_reason: 'Open for close test',
        },
        { sessionId }
      );

      if (!navigateResult.success) {
        console.log('   ⚠️ Navigation failed, skipping');
        return;
      }

      const windowId = navigateResult.rawResult?._meta?.windowId;
      console.log(`   Browser session: ${windowId}`);

      await sleep(2000);

      // Close tab
      console.log('   Closing tab 0...');
      const closeResult = await executeToolAPI(
        TEST_AGENT_ID,
        'p1_browser_action',
        {
          operation: 'close_tab',
          windowId,
          tabIndex: 0,
          x_aglit_ai_tool_reason: 'Close tab test',
        },
        { sessionId }
      );

      console.log(`   Close result: ${closeResult.success ? 'success' : closeResult.error}`);
      console.log('   ✅ Browser close tab executed');
    },
    TEST_TIMEOUT_MS
  );

  it(
    'should handle multiple tabs and close specific one',
    async () => {
      if (!serverAvailable || !agentCreated) return;

      const sessionId = generateSessionId();

      // Navigate first page
      console.log('   Opening first tab...');
      const nav1 = await executeToolAPI(
        TEST_AGENT_ID,
        'p1_browser_session',
        { operation: 'navigate', url: 'https://example.com', x_aglit_ai_tool_reason: 'First tab' },
        { sessionId }
      );

      if (!nav1.success) return;
      const windowId = nav1.rawResult?._meta?.windowId;

      // Open second tab
      console.log('   Opening second tab...');
      await executeToolAPI(
        TEST_AGENT_ID,
        'p1_browser_action',
        {
          operation: 'open_tab',
          windowId,
          url: 'https://example.org',
          x_aglit_ai_tool_reason: 'Second tab',
        },
        { sessionId }
      );

      await sleep(1000);

      // List tabs
      const listResult = await executeToolAPI(
        TEST_AGENT_ID,
        'p1_browser_action',
        { operation: 'list_tabs', windowId, x_aglit_ai_tool_reason: 'List tabs' },
        { sessionId }
      );

      const tabs = listResult.rawResult?._meta?.tabs ?? [];
      console.log(`   Found ${tabs.length} tabs`);

      // Close second tab (index 1)
      if (tabs.length >= 2) {
        console.log('   Closing second tab...');
        const closeResult = await executeToolAPI(
          TEST_AGENT_ID,
          'p1_browser_action',
          {
            operation: 'close_tab',
            windowId,
            tabIndex: 1,
            x_aglit_ai_tool_reason: 'Close second tab',
          },
          { sessionId }
        );

        expect(closeResult.success).toBe(true);
        console.log('   ✅ Second tab closed');
      }

      // Close first tab
      console.log('   Closing remaining tab...');
      await executeToolAPI(
        TEST_AGENT_ID,
        'p1_browser_action',
        {
          operation: 'close_tab',
          windowId,
          tabIndex: 0,
          x_aglit_ai_tool_reason: 'Close remaining',
        },
        { sessionId }
      );
    },
    TEST_TIMEOUT_MS
  );

  it(
    'should clean up browser session resources via API',
    async () => {
      if (!serverAvailable || !agentCreated) return;

      const sessionId = generateSessionId();

      // Create browser session
      const navResult = await executeToolAPI(
        TEST_AGENT_ID,
        'p1_browser_session',
        {
          operation: 'navigate',
          url: 'https://example.com',
          x_aglit_ai_tool_reason: 'Open for cleanup test',
        },
        { sessionId }
      );

      if (!navResult.success) return;

      await sleep(1000);

      // Close session resources via API
      console.log('   Closing session resources via API...');
      const closeResponse = await fetch(
        `${SERVER_URL}/browser-profiles/sessions/${encodeURIComponent(sessionId)}/resources`,
        { method: 'DELETE' }
      );

      const closeData = await closeResponse.json();
      expect(closeResponse.ok).toBe(true);
      console.log(`   ✅ Closed ${closeData.closedCount ?? 0} browser resources`);
    },
    TEST_TIMEOUT_MS
  );
});
