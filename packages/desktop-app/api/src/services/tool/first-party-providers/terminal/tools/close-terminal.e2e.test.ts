/**
 * E2E tests for Terminal Close Tool (p1_terminal_session)
 *
 * Tests closing terminal sessions and close_all_for_session functionality.
 *
 * Prerequisites:
 *   - Dev server running locally (pnpm run dev)
 *
 * Run with:
 *   pnpm exec jest --config tests/integration/jest.config.js packages/desktop-app/api/src/services/tool/first-party-providers/terminal/tools/close-terminal.e2e.test.ts --runInBand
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

const TEST_TOOL_IDS = ['p1_terminal_session'] as const;

const TEST_AGENT_ID = 'test-terminal-close';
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
      name: 'Test Terminal Close',
      shortDescription: 'Test agent for terminal close tool',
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
  return `close-term-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

describe('Terminal Close Tool (p1_terminal_session) E2E', () => {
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

  it('should open and close a single terminal session', async () => {
    if (!serverAvailable || !agentCreated) return;

    const sessionId = generateSessionId();

    // Open terminal
    console.log('   Opening terminal...');
    const openResult = await executeToolAPI(
      TEST_AGENT_ID,
      'p1_terminal_session',
      { action: 'open', x_aglit_ai_tool_reason: 'Open for close test' },
      { sessionId }
    );

    expect(openResult.success).toBe(true);
    const windowId = openResult.rawResult?._meta?.windowId;
    expect(windowId).toBeTruthy();
    console.log(`   Terminal opened: ${windowId}`);

    await sleep(1000);

    // Close terminal
    console.log('   Closing terminal...');
    const closeResult = await executeToolAPI(
      TEST_AGENT_ID,
      'p1_terminal_session',
      { action: 'close', windowId, reason: 'Test close', x_aglit_ai_tool_reason: 'Close test' },
      { sessionId }
    );

    expect(closeResult.success).toBe(true);
    expect(closeResult.rawResult?._meta?.sessionClosed).toBe(true);
    console.log('   ✅ Terminal closed');
  }, TEST_TIMEOUT_MS);

  it('should close all terminals for a session using close_all_for_session', async () => {
    if (!serverAvailable || !agentCreated) return;

    const sessionId = generateSessionId();
    const terminalIds: string[] = [];

    // Open multiple terminals
    console.log('   Opening 3 terminals...');
    for (let i = 0; i < 3; i++) {
      const openResult = await executeToolAPI(
        TEST_AGENT_ID,
        'p1_terminal_session',
        { action: 'open', x_aglit_ai_tool_reason: `Open terminal ${i + 1}` },
        { sessionId }
      );

      expect(openResult.success).toBe(true);
      const windowId = openResult.rawResult?._meta?.windowId;
      if (windowId) {
        terminalIds.push(windowId);
        console.log(`   Terminal ${i + 1}: ${windowId}`);
      }
      await sleep(500);
    }

    expect(terminalIds.length).toBe(3);

    // Close all for session
    console.log('   Closing all terminals for session...');
    const closeResult = await executeToolAPI(
      TEST_AGENT_ID,
      'p1_terminal_session',
      {
        action: 'close',
        close_all_for_session: true,
        session_id: sessionId,
        reason: 'Test close all',
        x_aglit_ai_tool_reason: 'Close all for session test',
      },
      { sessionId }
    );

    expect(closeResult.success).toBe(true);
    expect(closeResult.response).toContain('Closed all terminals for session');
    console.log('   ✅ All terminals closed');
  }, TEST_TIMEOUT_MS);

  it('should clean up terminal session resources via API', async () => {
    if (!serverAvailable || !agentCreated) return;

    const sessionId = generateSessionId();

    // Open terminals
    for (let i = 0; i < 2; i++) {
      await executeToolAPI(
        TEST_AGENT_ID,
        'p1_terminal_session',
        { action: 'open', x_aglit_ai_tool_reason: `Open terminal ${i + 1}` },
        { sessionId }
      );
      await sleep(500);
    }

    // Close session resources via API
    console.log('   Closing session resources via API...');
    const closeResponse = await fetch(
      `${SERVER_URL}/terminal-profiles/sessions/${encodeURIComponent(sessionId)}/resources`,
      { method: 'DELETE' }
    );

    const closeData = await closeResponse.json();
    expect(closeResponse.ok).toBe(true);
    console.log(`   ✅ Closed ${closeData.closedCount ?? 0} terminal resources`);
  }, TEST_TIMEOUT_MS);
});
