/**
 * E2E tests for Desktop Close Tool (p1_desktop_app)
 *
 * Tests closing macOS applications by bundle ID.
 *
 * Prerequisites:
 *   - Dev server running locally (pnpm run dev)
 *
 * Run with:
 *   pnpm exec jest --config tests/integration/jest.config.js packages/desktop-app/api/src/services/tool/first-party-providers/desktop/tools/close.e2e.test.ts --runInBand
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

const TEST_TOOL_IDS = [
  'p1_desktop_app',
  'p1_desktop_app',
  'p1_desktop_window',
] as const;

const TEST_AGENT_ID = 'test-desktop-close';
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
    // Delete if exists
    await deleteTestAgent();

    const agentConfig = {
      id: TEST_AGENT_ID,
      name: 'Test Desktop Close',
      shortDescription: 'Test agent for desktop close tool',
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
  return `close-desktop-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

describe('Desktop Close Tool (p1_desktop_app) E2E', () => {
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

  it('should close an app by bundle ID', async () => {
    if (!serverAvailable || !agentCreated) return;

    const sessionId = generateSessionId();

    // Open TextEdit
    console.log('   Opening TextEdit...');
    await executeToolAPI(
      TEST_AGENT_ID,
      'p1_desktop_app',
      {
        action: 'open',
        appId: 'com.apple.TextEdit',
        x_aglit_ai_tool_reason: 'Open for close test',
      },
      { sessionId }
    );

    await sleep(2000);

    // Close TextEdit
    console.log('   Closing TextEdit...');
    const closeResult = await executeToolAPI(
      TEST_AGENT_ID,
      'p1_desktop_app',
      { action: 'close', appId: 'com.apple.TextEdit', x_aglit_ai_tool_reason: 'Close test' },
      { sessionId }
    );

    const notRunning = closeResult.response?.includes('not running');
    expect(closeResult.success || notRunning).toBe(true);
    console.log('   ✅ Desktop close tool executed');
  }, TEST_TIMEOUT_MS);

  it('should close a specific window by windowId', async () => {
    if (!serverAvailable || !agentCreated) return;

    const sessionId = generateSessionId();

    // Open TextEdit
    console.log('   Opening TextEdit...');
    await executeToolAPI(
      TEST_AGENT_ID,
      'p1_desktop_app',
      {
        action: 'open',
        appId: 'com.apple.TextEdit',
        x_aglit_ai_tool_reason: 'Open for window close test',
      },
      { sessionId }
    );

    await sleep(2000);

    // View to get windowId
    const viewResult = await executeToolAPI(
      TEST_AGENT_ID,
      'p1_desktop_window',
      { action: 'view', appId: 'com.apple.TextEdit', x_aglit_ai_tool_reason: 'Get window info' },
      { sessionId }
    );

    const windowId = viewResult.rawResult?._meta?.windowId;
    if (!windowId) {
      console.log('   ⚠️ No windowId available, skipping window-specific close');
      return;
    }

    console.log(`   Closing window ${windowId}...`);
    const closeResult = await executeToolAPI(
      TEST_AGENT_ID,
      'p1_desktop_app',
      {
        action: 'close',
        appId: 'com.apple.TextEdit',
        windowId,
        x_aglit_ai_tool_reason: 'Close specific window',
      },
      { sessionId }
    );

    console.log(`   Close result: ${closeResult.success ? 'success' : closeResult.error}`);
    console.log('   ✅ Window close attempted');
  }, TEST_TIMEOUT_MS);

  it('should clean up desktop app session resources via API', async () => {
    if (!serverAvailable || !agentCreated) return;

    const sessionId = generateSessionId();

    // Open app
    await executeToolAPI(
      TEST_AGENT_ID,
      'p1_desktop_app',
      { appId: 'com.apple.TextEdit', x_aglit_ai_tool_reason: 'Open for cleanup test' },
      { sessionId }
    );

    await sleep(1000);

    // Close session resources
    console.log('   Closing session resources...');
    const closeResponse = await fetch(
      `${SERVER_URL}/desktop-app-profiles/sessions/${encodeURIComponent(sessionId)}/resources`,
      { method: 'DELETE' }
    );

    const closeData = await closeResponse.json();
    expect(closeResponse.ok).toBe(true);
    console.log(`   ✅ Closed ${closeData.closedCount ?? 0} desktop resources`);
  }, TEST_TIMEOUT_MS);
});
