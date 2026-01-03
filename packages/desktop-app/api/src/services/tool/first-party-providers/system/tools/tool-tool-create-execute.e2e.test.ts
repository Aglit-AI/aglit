/**
 * Integration test that creates a custom shell tool ("say") and executes it.
 * Also validates the tool appears in GET /user/tools and can be invoked via
 * a chat session created with p1_system_create_chat.
 *
 * Prerequisites:
 *   - Desktop dev server running locally (pnpm run dev)
 *
 * Run with:
 *   pnpm exec jest --config packages/desktop-app/api/jest.integration.config.js packages/desktop-app/api/src/services/tool/first-party-providers/system/tools/tool-tool-create-execute.e2e.test.ts --runInBand
 */

import { TestHarness } from '../../../../../testing/tool-test-harness';

type Provider = 'gemini' | 'claude' | 'codex' | 'qwen';

let harness: TestHarness;
let serverAvailable = false;
let toolId: string;
let toolName: string;

const CHAT_TEST_PROVIDER: Provider =
  (process.env.CHAT_TEST_PROVIDER as Provider | undefined) ?? 'gemini';
const CHAT_TEST_MODEL: string | undefined =
  process.env.CHAT_TEST_MODEL ?? (CHAT_TEST_PROVIDER === 'gemini' ? 'gemini-2.5-flash' : undefined);

function makeToolId(): string {
  // Must be parseable by backend tool ID router: "custom_<name>"
  const nonce = `${Date.now()}_${Math.random().toString(16).slice(2)}`.replace(/[^a-z0-9_]/gi, '');
  return `custom_say_e2e_${nonce.toLowerCase()}`;
}

function makeSayScript(): string {
  // Uses macOS `say` (audible) + prints to stdout (assertable).
  // Long-flag parsing with graceful ignore for unknown args like --reason.
  return `#!/usr/bin/env bash
set -euo pipefail

if ! command -v say >/dev/null 2>&1; then
  echo "Missing required macOS 'say' command in PATH" >&2
  exit 127
fi

text=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --text)
      text="\${2-}"
      shift 2
      ;;
    --text=*)
      text="\${1#*=}"
      shift
      ;;
    *)
      shift
      ;;
  esac
done

if [[ -z "$text" ]]; then
  echo "Missing required --text argument" >&2
  exit 2
fi

say "$text"
printf "SAY: %s\\n" "$text"
`;
}

describe('Custom tool create + execute E2E', () => {
  beforeAll(async () => {
    harness = new TestHarness();
    serverAvailable = await harness.ensureServerAvailable();

    if (!serverAvailable) {
      return;
    }

    toolId = makeToolId();
    toolName = `Say (E2E) ${new Date().toISOString()}`;

    const created = await harness.createCustomTool({
      tool: {
        id: toolId,
        name: toolName,
        description: 'Speaks the provided text (macOS say) and echoes it to stdout.',
        categories: ['Shell'],
        type: 'script',
        providerId: 'custom',
        inputSchema: {
          type: 'object',
          properties: {
            text: { type: 'string', description: 'Text to say' },
          },
          required: ['text'],
        },
        outputSchema: {
          type: 'object',
          properties: {
            said: { type: 'string' },
          },
          required: ['said'],
        },
        body: {
          kind: 'code',
          filePath: 'main.sh',
          language: 'bash',
          documentation: 'macOS say + stdout echo tool for E2E testing',
        },
      },
      testCases: [],
    });

    expect(created?.id).toBe(toolId);

    const toolsPayload: any = await harness.getUserTools();
    const customTools: any[] = Array.isArray(toolsPayload?.customTools)
      ? toolsPayload.customTools
      : [];
    expect(customTools.some(tool => tool?.id === toolId)).toBe(true);

    await harness.writeToolFile({
      toolId,
      filePath: 'main.sh',
      content: makeSayScript(),
      makeExecutable: true,
    });
  }, 60000);

  afterAll(async () => {
    if (!serverAvailable) return;
    await harness.cleanup();
  });

  it('should create a custom tool and execute it successfully', async () => {
    if (!serverAvailable) {
      throw new Error(`Server not available. Start with "pnpm run dev" to run this test.`);
    }

    const agent = await harness.createTestAgent({
      id: `test-custom-tool-${toolId}`,
      name: `Test Custom Tool (${toolId})`,
      shortDescription: 'Test agent for custom tool create/execute',
      toolIds: [toolId],
    });

    const message = `hello from e2e ${Date.now()}`;
    const execResult = await harness.executeCustomTool(toolId, { text: message }, agent.id, {
      timeout: 30000,
    });

    if (!execResult.success) {
      throw new Error(execResult.error ?? execResult.response ?? 'Custom tool execution failed');
    }

    expect(execResult.response).toContain(`SAY: ${message}`);
    expect(execResult.rawResult?._meta?.exitCode).toBe(0);
  }, 90000);

  it('should let an agent call the say tool from chat when prompted', async () => {
    if (!serverAvailable) {
      throw new Error(`Server not available. Start with "pnpm run dev" to run this test.`);
    }

    const agent = await harness.createTestAgent({
      id: `test-chat-say-${toolId}`,
      name: `Test Chat Say (${toolId})`,
      shortDescription: 'Test agent that can only use the custom say tool',
      provider: CHAT_TEST_PROVIDER,
      model: CHAT_TEST_MODEL,
      toolIds: [toolId],
      systemPrompt:
        'You are a test agent. You have exactly one tool available: a custom "say" tool.\n' +
        'When the user asks you to "say" something, you MUST call the tool once with the full phrase as `text`.\n' +
        'After running the tool, respond with the tool output.',
    });

    const createChatResult = await harness.executeCustomTool(
      'p1_chat',
      {
        initial_text: 'say hello world',
        agent_id: agent.id,
        enable_agent_mode: true,
      },
      'root-agent'
    );

    if (!createChatResult.success) {
      throw new Error(
        createChatResult.error ?? createChatResult.response ?? 'Failed to create chat via tool'
      );
    }

    const chatId: string | undefined =
      (createChatResult.rawResult?._meta?.sessionId as string | undefined) ??
      (createChatResult.sessionId as string | undefined);

    if (!chatId) {
      throw new Error(
        `Create chat tool did not return sessionId: ${JSON.stringify(createChatResult.rawResult)}`
      );
    }

    const timeoutMs = 90000;
    const start = Date.now();
    let lastPayload: any = null;
    const approvedExecutionIds = new Set<string>();

    while (Date.now() - start < timeoutMs) {
      lastPayload = await harness.getChat(chatId, { agentId: agent.id });
      const messages: any[] = Array.isArray(lastPayload?.conversation?.messages)
        ? lastPayload.conversation.messages
        : [];

      const toolExecutions = messages.flatMap(msg =>
        Array.isArray(msg?.toolExecutions) ? msg.toolExecutions : []
      );

      const sayExecutions = toolExecutions.filter(te => te?.toolName === toolId);
      for (const execution of sayExecutions) {
        const execId = execution?.id;
        const status = execution?.status;
        if (
          typeof execId === 'string' &&
          (status === 'pending' || status === 'running') &&
          !approvedExecutionIds.has(execId)
        ) {
          approvedExecutionIds.add(execId);
          try {
            await harness.approvePendingTool({
              agentId: agent.id,
              toolExecutionId: execId,
              toolName: toolId,
              arguments: { text: 'hello world' },
              sessionId: chatId,
            });
          } catch {
            // Best-effort: agent may already have auto-approval enabled.
          }
        }
      }

      const hasCompletedSay = sayExecutions.some(
        te => te?.status === 'completed' || te?.status === 'success'
      );

      if (hasCompletedSay) {
        const outputJoined = sayExecutions
          .map(te => te?.result ?? te?.output ?? te?.response ?? '')
          .filter(Boolean)
          .join('\n');
        expect(outputJoined.toLowerCase()).toContain('say: hello world');
        return;
      }

      await new Promise(resolve => setTimeout(resolve, 1000));
    }

    throw new Error(
      `Timed out waiting for agent to execute ${toolId}.\n\n` +
        `Last chat payload: ${JSON.stringify(lastPayload, null, 2)}`
    );
  }, 120000);
});
