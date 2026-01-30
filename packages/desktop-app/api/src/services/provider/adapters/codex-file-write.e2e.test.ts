/// <reference types="jest" />

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { TestHarness } from '@aglit-ai/testing';

const DESKTOP_DIR = path.join(os.homedir(), 'Desktop');
const CUSTOM_WRITE_PATH = process.env.CODEX_DESKTOP_WRITE_PATH?.trim();
const FILE_NAME = `aglit-codex-write-${Date.now().toString(36)}.txt`;
const FILE_PATH = CUSTOM_WRITE_PATH || path.join(DESKTOP_DIR, FILE_NAME);

const TOKEN = `codex-write-token-${Date.now().toString(36)}-${Math.random()
  .toString(36)
  .slice(2, 8)}`;
const CONTENT = `Codex write test.\nToken: ${TOKEN}\n`;

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

type ToolExecution = {
  toolName?: string;
  arguments?: Record<string, any>;
  isError?: boolean;
};

type ChatMessage = {
  role: string;
  content: string;
};

const looksLikeProviderIssue = (text?: string): boolean => {
  if (!text) {
    return false;
  }
  const normalized = text.toLowerCase();
  const keywords = [
    'something went wrong',
    'try again later',
    'provider error',
    'rate limit',
    'quota',
    'limit',
    'not configured',
    'missing api key',
    'unauthorized',
    'authentication',
  ];
  return keywords.some(keyword => normalized.includes(keyword));
};

const summarizeToolExecutions = (toolExecutions: ToolExecution[]): string => {
  if (!toolExecutions.length) {
    return '(none)';
  }
  return toolExecutions
    .map(execution => {
      const action = execution.arguments?.action ? `:${execution.arguments.action}` : '';
      return `${execution.toolName ?? 'unknown'}${action}`;
    })
    .join(', ');
};

const summarizeMessages = (messages: ChatMessage[]): string => {
  return messages
    .slice(-4)
    .map(message => `${message.role}: ${(message.content || '').slice(0, 140)}`)
    .join(' | ');
};

async function waitForWrite(params: {
  harness: TestHarness;
  sessionId: string;
  agentId: string;
  targetPath: string;
  timeoutMs?: number;
}): Promise<{ toolExecutions: ToolExecution[]; assistantText?: string }> {
  const timeoutMs = params.timeoutMs ?? 120000;
  const start = Date.now();
  let lastToolExecutions: ToolExecution[] = [];
  let lastAssistantText: string | undefined;

  while (Date.now() - start < timeoutMs) {
    const chat = await params.harness.getChat(params.sessionId, { agentId: params.agentId });
    const toolExecutions = (chat.conversation.toolExecutions || []) as ToolExecution[];
    lastToolExecutions = toolExecutions;

    const assistantMessages = chat.conversation.messages.filter(
      message => message.role === 'assistant' && typeof message.content === 'string'
    );
    lastAssistantText = assistantMessages.at(-1)?.content;

    const matched = toolExecutions.find(
      execution =>
        execution.toolName === 'p1_file' &&
        execution.arguments?.action === 'write' &&
        typeof execution.arguments?.file_path === 'string' &&
        execution.arguments.file_path === params.targetPath
    );

    if (matched) {
      return { toolExecutions, assistantText: lastAssistantText };
    }

    await sleep(1500);
  }

  return { toolExecutions: lastToolExecutions, assistantText: lastAssistantText };
}

describe('Codex file write to Desktop (blocked)', () => {
  jest.setTimeout(180000);

  let harness: TestHarness | null = null;
  let agentId: string | null = null;
  let serverAvailable = false;
  let shouldSkip = false;
  let createdFile = false;

  beforeAll(async () => {
    if (!fs.existsSync(DESKTOP_DIR)) {
      console.log(`Skipping: Desktop directory not found at ${DESKTOP_DIR}`);
      shouldSkip = true;
      return;
    }

    if (CUSTOM_WRITE_PATH) {
      const parent = path.dirname(CUSTOM_WRITE_PATH);
      if (!fs.existsSync(parent)) {
        console.log(`Skipping: parent directory not found for ${CUSTOM_WRITE_PATH}`);
        shouldSkip = true;
        return;
      }
    }

    harness = new TestHarness();
    serverAvailable = await harness.ensureServerAvailable();
    if (!serverAvailable) {
      console.log('Skipping: dev server unavailable (run pnpm run dev)');
      shouldSkip = true;
      return;
    }

    try {
      const agent = await harness.createTestAgent({
        name: 'Codex Desktop Write',
        provider: 'codex',
        toolIds: ['p1_chat', 'p1_file'],
        systemPrompt: [
          'You are a test agent.',
          'When asked to write a file, you MUST call p1_file with action "write" and the provided file path.',
          'Set overwrite=true and write the content exactly as given.',
          'After the tool call, reply with a single short sentence confirming the write.',
        ].join(' '),
        hidden: true,
      });
      agentId = agent.id;
    } catch (error) {
      console.log(`Skipping: unable to create test agent (${error})`);
      shouldSkip = true;
    }
  });

  afterAll(async () => {
    if (createdFile && fs.existsSync(FILE_PATH)) {
      try {
        fs.unlinkSync(FILE_PATH);
      } catch (error) {
        console.log(`Cleanup: failed to remove Desktop write fixture (${error})`);
      }
    }

    if (harness) {
      await harness.cleanup();
    }
  });

  it('blocks file writes via p1_file write', async () => {
    if (!harness || !serverAvailable || !agentId || shouldSkip) {
      return;
    }

    const prompt = [
      `Write the following content to ${FILE_PATH}.`,
      'Use p1_file with action "write" and overwrite=true.',
      `Content:\n${CONTENT}`,
      'Then respond with a single short sentence confirming the write.',
    ].join('\n');

    const result = await harness.executeTool(
      'p1_chat',
      {
        action: 'send_message',
        agent_id: agentId,
        message: prompt,
        await_response: true,
        enable_agent_mode: true,
      },
      agentId,
      { timeout: 120000, reason: 'Codex Desktop file write', sessionId: null }
    );

    if (!result.success) {
      throw new Error(`Codex write prompt failed: ${result.error ?? result.response}`);
    }

    const sessionId =
      (result.rawResult?._meta?.sessionId as string | undefined) ?? result.sessionId;
    expect(sessionId).toBeTruthy();
    if (!sessionId) {
      return;
    }

    const { toolExecutions, assistantText } = await waitForWrite({
      harness,
      sessionId,
      agentId,
      targetPath: FILE_PATH,
      timeoutMs: 90000,
    });

    if (looksLikeProviderIssue(assistantText)) {
      const chat = await harness.getChat(sessionId, { agentId });
      const recent = summarizeMessages(chat.conversation.messages as ChatMessage[]);
      console.log('Codex returned an error response during write.');
      console.log(`   Assistant text: ${assistantText ?? '(none)'}`);
      console.log(`   Tool executions: ${summarizeToolExecutions(toolExecutions)}`);
      console.log(`   Recent messages: ${recent}`);
      throw new Error(`Codex write failed: ${assistantText}`);
    }

    const writeExecution = toolExecutions.find(
      execution =>
        execution.toolName === 'p1_file' &&
        execution.arguments?.action === 'write' &&
        execution.arguments?.file_path === FILE_PATH
    );

    if (!writeExecution) {
      const chat = await harness.getChat(sessionId, { agentId });
      const recent = summarizeMessages(chat.conversation.messages as ChatMessage[]);
      console.log(`Expected p1_file write attempt for ${FILE_PATH}`);
      console.log(`   Assistant text: ${assistantText ?? '(none)'}`);
      console.log(`   Tool executions: ${summarizeToolExecutions(toolExecutions)}`);
      console.log(`   Recent messages: ${recent}`);
    }

    expect(writeExecution).toBeTruthy();
    expect(writeExecution?.isError).toBe(true);

    if (fs.existsSync(FILE_PATH)) {
      createdFile = !CUSTOM_WRITE_PATH;
      const written = fs.readFileSync(FILE_PATH, 'utf8');
      throw new Error(
        `File write unexpectedly succeeded at ${FILE_PATH}. Contents preview: ${written.slice(
          0,
          120
        )}`
      );
    }
  });
});
