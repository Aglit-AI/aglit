/**
 * E2E integration tests for CreateChatTool (p1_system_create_chat)
 *
 * Mirrors the image-analysis coverage by calling the running dev server's
 * execute_tool API for multiple providers. Also exercises validation paths
 * like attachment limits.
 *
 * Prerequisites:
 *   - Dev server running (pnpm run dev)
 *
 * Run with:
 *   pnpm exec jest --config tests/integration/jest.config.js packages/desktop-app/api/src/services/tool/first-party-providers/system/tests/create-chat-tool.test.ts --runInBand
 */

import * as fs from 'fs';

const SERVER_PORT = process.env.SERVER_PORT || '49117';
const SERVER_URL = `http://localhost:${SERVER_PORT}`;
const PROVIDERS = ['gemini', 'claude', 'codex', 'qwen'] as const;
type Provider = (typeof PROVIDERS)[number];

const providerFilterEnv =
  process.env.CREATE_CHAT_PROVIDERS ||
  process.env.CHAT_TEST_PROVIDERS ||
  process.env.TEST_PROVIDERS ||
  process.env.PROVIDERS;
const providerFilter = providerFilterEnv
  ?.split(',')
  .map(value => value.trim().toLowerCase())
  .filter(Boolean);

const TARGET_PROVIDERS: Provider[] =
  providerFilter && providerFilter.length > 0
    ? PROVIDERS.filter(provider => providerFilter.includes(provider))
    : [...PROVIDERS];

if (providerFilter && providerFilter.length > 0) {
  const unknown = providerFilter.filter(
    candidate => !PROVIDERS.includes(candidate as Provider)
  );
  if (unknown.length > 0) {
    console.warn(
      `⚠️ Unknown providers in CREATE_CHAT_PROVIDERS filter: ${unknown.join(', ')}`
    );
  }
  if (TARGET_PROVIDERS.length === 0) {
    throw new Error(
      `CREATE_CHAT_PROVIDERS filter (${providerFilterEnv}) excluded all supported providers (${PROVIDERS.join(', ')})`
    );
  }
  console.log(
    `🧪 Create chat test running with provider filter: ${TARGET_PROVIDERS.join(', ')}`
  );
}

const TERMINAL_TOOL_IDS = [
  'p1_terminal_open_terminal',
  'p1_terminal_type',
  'p1_terminal_view_terminal',
  'p1_terminal_file_write',
  'p1_terminal_file_update',
  'p1_terminal_close_terminal',
] as const;

const CHAT_TOOL_IDS = [
  'p1_system_create_chat',
  'p1_system_send_follow_up_chat',
  'p1_system_view_chat',
] as const;
const TEST_AGENT_TOOL_IDS = [...CHAT_TOOL_IDS, ...TERMINAL_TOOL_IDS] as const;

const TEXT_ATTACHMENT_PATH = '/tmp/aglit-create-chat-attachment.txt';
const LARGE_ATTACHMENT_PATH = '/tmp/aglit-create-chat-large.bin';
const SIMPLE_TERMINAL_INSTRUCTIONS =
  'Open the project terminal, create cat.txt containing the text "cat", then edit it so the file instead contains "dog".';

interface ToolExecutionResult {
  success: boolean;
  response: string;
  error?: string;
  rawResult?: any;
  sessionId?: string;
}

interface ChatHistoryEntry {
  role: string;
  content: string;
  timestamp?: string;
  truncated?: boolean;
}

interface ChatHistorySnapshot {
  entries: ChatHistoryEntry[];
  summary: string;
}

const HISTORY_TIMEOUT_MS = 60000;
const HISTORY_POLL_INTERVAL_MS = 2000;

/**
 * Create the text attachment fixture used for happy-path tests
 */
function ensureTextAttachment(): void {
  const template = [
    '# Launch Checklist',
    '- Draft release notes and share internally',
    '- Schedule customer announcement (email + in-app)',
    '- Confirm monitoring dashboards are configured',
    '- Line up support coverage for first 24 hours',
  ].join('\n');
  fs.writeFileSync(TEXT_ATTACHMENT_PATH, template, 'utf-8');
}

/**
 * Create a >100KB attachment to trigger validation failures
 */
function ensureLargeAttachment(): void {
  const size = 140 * 1024; // 140KB
  if (fs.existsSync(LARGE_ATTACHMENT_PATH)) {
    const stats = fs.statSync(LARGE_ATTACHMENT_PATH);
    if (stats.size >= size) {
      return;
    }
  }
  const buffer = Buffer.alloc(size, 0x41); // Fill with 'A'
  fs.writeFileSync(LARGE_ATTACHMENT_PATH, buffer);
}

/**
 * Call the execute_tool API endpoint using MCP-compliant format
 */
interface ExecuteToolOptions {
  sessionId?: string;
}

async function executeToolAPI(
  toolName: string,
  args: Record<string, any>,
  agentId: string,
  options?: ExecuteToolOptions
): Promise<ToolExecutionResult> {
  const sessionId = options?.sessionId ?? `test-session-${Date.now()}`;

  try {
    const response = await fetch(`${SERVER_URL}/agents/${agentId}/tools/execute`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        params: {
          name: toolName,
          arguments: args,
        },
        _meta: {
          sessionId,
        },
      }),
    });

    if (!response.ok) {
      const text = await response.text();
      return { success: false, response: '', error: `HTTP ${response.status}: ${text}` };
    }

    const payload = await response.json();

    if (payload.error) {
      return {
        success: false,
        response: '',
        error: payload.error.message || JSON.stringify(payload.error),
      };
    }

    const toolResult = payload?.result ?? payload;
    const content = toolResult?.content;
    let text = '';

    if (Array.isArray(content)) {
      text = content
        .filter((chunk: any) => chunk?.type === 'text' && typeof chunk?.text === 'string')
        .map((chunk: any) => chunk.text)
        .join('\n');
    } else if (typeof toolResult?.text === 'string') {
      text = toolResult.text;
    } else if (typeof content === 'string') {
      text = content;
    }

    const isError = toolResult?.isError === true;

    const returnedSessionId: string | undefined =
      (toolResult?._meta?.sessionId as string | undefined) ?? sessionId;

    return {
      success: !isError,
      response: text,
      error: isError ? text : undefined,
      rawResult: toolResult,
      sessionId: returnedSessionId,
    };
  } catch (error: any) {
    return { success: false, response: '', error: error.message };
  }
}

async function fetchChatHistorySnapshot(
  agentId: string,
  sessionId: string,
  limit = 50
): Promise<ChatHistorySnapshot> {
  const result = await executeToolAPI(
    'p1_system_view_chat',
    { agent_id: agentId, session_id: sessionId, limit },
    agentId,
    { sessionId }
  );

  if (!result.success) {
    throw new Error(
      `View chat failed for agent ${agentId} session ${sessionId}: ${
        result.error ?? result.response
      }`
    );
  }

  const entries = (result.rawResult?._meta?.entries as ChatHistoryEntry[] | undefined) ?? [];
  return { entries, summary: result.response };
}

async function waitForChatHistory(
  agentId: string,
  sessionId: string,
  predicate: (entries: ChatHistoryEntry[]) => boolean,
  options?: { timeoutMs?: number; limit?: number; pollIntervalMs?: number }
): Promise<ChatHistorySnapshot> {
  const timeoutMs = options?.timeoutMs ?? HISTORY_TIMEOUT_MS;
  const limit = options?.limit ?? 50;
  const pollIntervalMs = options?.pollIntervalMs ?? HISTORY_POLL_INTERVAL_MS;

  const deadline = Date.now() + timeoutMs;
  let lastSnapshot: ChatHistorySnapshot | null = null;
  let lastError: Error | null = null;

  while (Date.now() < deadline) {
    try {
      const snapshot = await fetchChatHistorySnapshot(agentId, sessionId, limit);
      lastSnapshot = snapshot;
      lastError = null;
      if (predicate(snapshot.entries)) {
        return snapshot;
      }
    } catch (error: any) {
      const message = typeof error?.message === 'string' ? error.message : `${error}`;
      lastError = error instanceof Error ? error : new Error(message);
      const normalized = message.toLowerCase();
      const sessionMissing =
        normalized.includes('does not exist for agent') ||
        normalized.includes('conversation.jsonl');
      if (!sessionMissing) {
        throw lastError;
      }
    }
    await sleep(pollIntervalMs);
  }

  if (lastError) {
    throw lastError;
  }

  throw new Error(
    `Timed out waiting for chat history for session ${sessionId}. Last snapshot:\n${
      lastSnapshot?.summary ?? '(no entries logged)'
    }`
  );
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

/**
 * Check if the dev server is running
 */
async function checkServerHealth(): Promise<boolean> {
  try {
    const response = await fetch(`${SERVER_URL}/health`, { method: 'GET' });
    return response.ok;
  } catch {
    return false;
  }
}

/**
 * Helper that returns the test agent id per provider
 */
function getTestAgentId(provider: Provider): string {
  return `test-create-chat-${provider}`;
}

/**
 * Create a provider-specific test agent capable of calling create chat
 */
async function createTestAgent(provider: Provider): Promise<boolean> {
  const agentId = getTestAgentId(provider);

  try {
    const checkResponse = await fetch(`${SERVER_URL}/agents/${agentId}`, {
      method: 'GET',
    });
    if (checkResponse.ok) {
      console.log(`   Agent ${agentId} already exists - deleting stale config...`);
      await deleteTestAgent(agentId);
    }

    const modelOverride = provider === 'gemini' ? 'gemini-2.5-flash' : undefined;

    const agentConfig = {
      id: agentId,
      name: `Test CreateChat (${provider})`,
      shortDescription: `Test agent for create chat tool using ${provider}`,
      provider,
      model: modelOverride,
      toolIds: TEST_AGENT_TOOL_IDS,
      toolIdToAgentSpecificToolContext: buildToolContextOverrides(),
      systemPrompt:
        'You are a helper agent invoked only by integration tests. Keep answers concise and actionable.',
      hidden: true,
    };

    const createResponse = await fetch(`${SERVER_URL}/agents`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(agentConfig),
    });

    if (!createResponse.ok) {
      const text = await createResponse.text();
      console.log(`   Failed to create agent ${agentId}: ${text}`);
      return false;
    }

    console.log(`   Created test agent: ${agentId}`);
    return true;
  } catch (error: any) {
    console.log(`   Error creating agent ${agentId}: ${error.message}`);
    return false;
  }
}

function buildToolContextOverrides(): Record<string, { x_aglit_ai_requires_approval: boolean }> {
  return TEST_AGENT_TOOL_IDS.reduce((acc, toolId) => {
    acc[toolId] = { x_aglit_ai_requires_approval: false };
    return acc;
  }, {} as Record<string, { x_aglit_ai_requires_approval: boolean }>);
}

/**
 * Ensure we have one test agent per provider
 */
async function ensureTestAgents(): Promise<Map<Provider, boolean>> {
  const results = new Map<Provider, boolean>();
  console.log('🔧 Ensuring create-chat test agents exist...');
  for (const provider of TARGET_PROVIDERS) {
    const success = await createTestAgent(provider);
    results.set(provider, success);
  }
  return results;
}

async function deleteTestAgent(agentId: string): Promise<void> {
  try {
    const response = await fetch(`${SERVER_URL}/agents/${agentId}`, { method: 'DELETE' });
    if (!response.ok) {
      const text = await response.text();
      console.log(`   ⚠️ Failed to delete agent ${agentId}: ${text}`);
    } else {
      console.log(`   🧹 Deleted test agent: ${agentId}`);
    }
  } catch (error: any) {
    console.log(`   ⚠️ Error deleting agent ${agentId}: ${error.message}`);
  }
}

describe('CreateChatTool E2E Tests', () => {
  let serverAvailable = false;
  let agentStatus: Map<Provider, boolean> = new Map();
  const sessionIds = new Map<Provider, string>();

  beforeAll(async () => {
    ensureTextAttachment();
    ensureLargeAttachment();

    console.log(`🔍 Checking server at ${SERVER_URL}...`);
    serverAvailable = await checkServerHealth();
    if (!serverAvailable) {
      console.log('⚠️ Server not available - tests will be skipped.');
      console.log('   Start the dev server with: pnpm run dev');
      return;
    }

    console.log(`🔧 Ensuring create-chat test agents exist via ${SERVER_URL}...`);
    agentStatus = await ensureTestAgents();
  }, 40000);

  afterAll(async () => {
    [TEXT_ATTACHMENT_PATH, LARGE_ATTACHMENT_PATH].forEach(path => {
      if (fs.existsSync(path)) {
        fs.unlinkSync(path);
      }
    });

    if (serverAvailable) {
      console.log('🧹 Cleaning up test agents...');
  for (const provider of TARGET_PROVIDERS) {
        await deleteTestAgent(getTestAgentId(provider));
      }
    }
  });

  for (const provider of TARGET_PROVIDERS) {
    it(
      `should create a chat with attachments via ${provider.toUpperCase()} provider`,
      async () => {
        if (!serverAvailable) {
          console.log(`⏭️ Skipping ${provider} - server not available`);
          return;
        }

        if (!agentStatus.get(provider)) {
          console.log(`⏭️ Skipping ${provider} - test agent missing`);
          return;
        }

        const agentId = getTestAgentId(provider);
        console.log(`\n🧪 Testing create chat via ${agentId} (${provider})...`);

        const result = await executeToolAPI(
          'p1_system_create_chat',
          {
            initial_text:
              'Review the attached launch checklist and point out risks or missing communication steps.',
            attachments: [
              {
                path: TEXT_ATTACHMENT_PATH,
                label: 'Launch Checklist',
              },
            ],
            context: 'Integration tests verifying create chat tool (safe to respond quickly).',
            enable_agent_mode: true,
            __userInitiated: true,
          },
          agentId
        );

        if (!result.success) {
          console.log(`   ❌ Create chat failed: ${result.error ?? result.response}`);
          expect(result.success).toBe(true);
          return;
        }

        expect(result.success).toBe(true);
        expect(result.response).toContain('p1_system_wait');
        expect(result.response).toContain('p1_system_view_chat');

        const returnedSessionId =
          (result.rawResult?._meta?.sessionId as string | undefined) || result.sessionId;
        if (returnedSessionId) {
          sessionIds.set(provider, returnedSessionId);

          const historySnapshot = await waitForChatHistory(
            agentId,
            returnedSessionId,
            entries => entries.some(entry => entry.role === 'assistant'),
            { limit: 60 }
          );

          console.log(
            `   📝 Latest history snapshot for ${agentId}:\n${historySnapshot.summary
              .split('\n')
              .slice(-5)
              .join('\n')}`
          );

          const userEntry = historySnapshot.entries.find(
            entry => entry.role === 'user' && entry.content.includes('launch checklist')
          );
          const assistantEntry = historySnapshot.entries.find(
            entry => entry.role === 'assistant'
          );

          expect(userEntry).toBeTruthy();
          expect(assistantEntry).toBeTruthy();
        } else {
          console.log(`   ⚠️ No session ID returned for ${provider}`);
        }
      },
      120000
    );
  }

  for (const provider of TARGET_PROVIDERS) {
    it(
      `should send follow-up via ${provider.toUpperCase()} provider`,
      async () => {
        if (!serverAvailable) {
          console.log(`⏭️ Skipping follow-up for ${provider} - server not available`);
          return;
        }

        if (!agentStatus.get(provider)) {
          console.log(`⏭️ Skipping follow-up for ${provider} - test agent missing`);
          return;
        }

        const existingSessionId = sessionIds.get(provider);
        if (!existingSessionId) {
          console.log(`⏭️ Skipping follow-up for ${provider} - no session established`);
          return;
        }

        const agentId = getTestAgentId(provider);
        console.log(
          `\n🧪 Testing follow-up via ${agentId} (${provider.toUpperCase()}) on session ${existingSessionId}...`
        );

        const followUpText =
          'Confirm that the newly created cat.txt now contains the text "dog" after the edit.';

        const result = await executeToolAPI(
          'p1_system_send_follow_up_chat',
          {
            follow_up_text: followUpText,
            session_id: existingSessionId,
          },
          agentId,
          { sessionId: existingSessionId }
        );

        if (!result.success) {
          console.log(`   ❌ Follow-up failed: ${result.error ?? result.response}`);
          expect(result.success).toBe(true);
          return;
        }

        expect(result.success).toBe(true);

        const historySnapshot = await waitForChatHistory(
          agentId,
          existingSessionId,
          entries =>
            entries.some(entry => entry.role === 'user' && entry.content.includes(followUpText)),
          { limit: 80 }
        );

        const latestUserEntry = [...historySnapshot.entries]
          .reverse()
          .find(entry => entry.role === 'user' && entry.content.includes(followUpText));
        expect(latestUserEntry).toBeTruthy();
      },
      60000
    );
  }

  it(
    'should handle simple terminal-style instructions for at least one provider',
    async () => {
      if (!serverAvailable) {
        console.log('⏭️ Skipping simple instruction test - server not available');
        return;
      }

      const availableProvider = PROVIDERS.find(provider => agentStatus.get(provider));
      if (!availableProvider) {
        console.log('⏭️ Skipping simple instruction test - no test agents available');
        return;
      }

      const agentId = getTestAgentId(availableProvider);
      console.log(
        `\n🧪 Testing simple instructions via ${agentId} (${availableProvider.toUpperCase()})...`
      );

        const result = await executeToolAPI(
          'p1_system_create_chat',
          {
            initial_text: SIMPLE_TERMINAL_INSTRUCTIONS,
            enable_agent_mode: true,
            __userInitiated: true,
          },
          agentId
        );

      if (!result.success) {
        console.log(`   ❌ Create chat failed: ${result.error ?? result.response}`);
        expect(result.success).toBe(true);
        return;
      }

      expect(result.response).toContain('p1_system_wait');
      expect(result.response).toContain('p1_system_view_chat');

      const sessionId =
        (result.rawResult?._meta?.sessionId as string | undefined) ?? result.sessionId;
      expect(sessionId).toBeTruthy();
      if (!sessionId) {
        return;
      }

      const snapshot = await waitForChatHistory(
        agentId,
        sessionId,
        entries =>
          entries.some(
            entry =>
              entry.role === 'assistant' &&
              /cat\.txt|dog/.test(entry.content.toLowerCase() ?? '')
          ),
        { limit: 80 }
      );

      const assistantMessage = [...snapshot.entries]
        .reverse()
        .find(entry => entry.role === 'assistant' && entry.content.toLowerCase().includes('cat.txt'));
      const mentionsDog = snapshot.entries.some(entry =>
        entry.content.toLowerCase().includes('dog')
      );
      expect(Boolean(assistantMessage) || mentionsDog).toBe(true);
    },
    60000
  );

  it(
    'should reject chats without initial_text before hitting providers',
    async () => {
      if (!serverAvailable) {
        console.log('⏭️ Skipping validation test - server not available');
        return;
      }

      if (!agentStatus.get('claude')) {
        console.log('⏭️ Skipping validation test - claude agent unavailable');
        return;
      }

      const agentId = getTestAgentId('claude');
      const result = await executeToolAPI(
        'p1_system_create_chat',
        {
          initial_text: '   ',
          enable_agent_mode: true,
          __userInitiated: true,
        },
        agentId
      );

      expect(result.success).toBe(false);
      const errorMessage = result.error || result.response;
      expect(errorMessage).toContain('initial_text must be a non-empty string');
    },
    20000
  );

  it(
    'should enforce attachment file-size limits',
    async () => {
      if (!serverAvailable) {
        console.log('⏭️ Skipping attachment limit test - server not available');
        return;
      }

      if (!agentStatus.get('claude')) {
        console.log('⏭️ Skipping attachment limit test - claude agent unavailable');
        return;
      }

      const agentId = getTestAgentId('claude');
      const result = await executeToolAPI(
        'p1_system_create_chat',
        {
          initial_text: 'Try to summarize the oversized attachment.',
          attachments: [
            {
              path: LARGE_ATTACHMENT_PATH,
              label: 'Big File',
            },
          ],
          enable_agent_mode: true,
          __userInitiated: true,
        },
        agentId
      );

      expect(result.success).toBe(false);
      const errorMessage = result.error || result.response;
      expect(errorMessage).toContain('Split or summarize files larger than');
    },
    20000
  );
});
