/// <reference types="jest" />

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { TestHarness } from '@aglit-ai/testing';
import { PathManager } from '../../../utils/path-manager';

const DESKTOP_DIR = path.join(os.homedir(), 'Desktop');
const IMAGE_NAME = `aglit-root-agent-image-read-${Date.now().toString(36)}.png`;
const IMAGE_PATH = path.join(DESKTOP_DIR, IMAGE_NAME);

// 1x1 red pixel PNG (RGB).
const RED_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAAAXNSR0IArs4c6QAAAERlWElmTU0AKgAAAAgAAYdpAAQAAAABAAAAGgAAAAAAA6ABAAMAAAABAAEAAKACAAQAAAABAAAAAaADAAQAAAABAAAAAQAAAAD5Ip3+AAAADElEQVQIHWP4z8AAAAMBAQBb2/lEAAAAAElFTkSuQmCC';

type ToolExecution = {
  toolName?: string;
  arguments?: Record<string, any>;
  isError?: boolean;
};

type ChatMessage = {
  role: string;
  content: string;
};

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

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
    'not configured',
    'missing api key',
    'unauthorized',
    'authentication',
    "don't have access",
    'do not have access',
    "can't access",
  ];
  return keywords.some(keyword => normalized.includes(keyword));
};

function readConversation(params: { sessionId: string; agentId: string }): {
  toolExecutions: ToolExecution[];
  assistantText?: string;
  messages: ChatMessage[];
} {
  const sessionPath = path.join(
    PathManager.getUserDataPath(),
    'agents',
    params.agentId,
    'sessions',
    params.sessionId
  );
  const conversationPath = path.join(sessionPath, 'conversation.jsonl');
  if (!fs.existsSync(conversationPath)) {
    return { toolExecutions: [], assistantText: undefined, messages: [] };
  }

  const lines = fs
    .readFileSync(conversationPath, 'utf8')
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean);

  const toolExecutions: ToolExecution[] = [];
  const messages: ChatMessage[] = [];

  for (const line of lines) {
    try {
      const entry = JSON.parse(line) as any;
      if (!entry || typeof entry !== 'object') {
        continue;
      }

      if (entry.role === 'tool') {
        toolExecutions.push({
          toolName: entry.tool_name,
          arguments: entry.arguments ?? undefined,
          isError: entry.is_error === true,
        });
        continue;
      }

      if (entry.role === 'assistant' || entry.role === 'user') {
        messages.push({
          role: entry.role,
          content: typeof entry.content === 'string' ? entry.content : '',
        });
      }
    } catch {
      // Ignore malformed lines.
    }
  }

  const assistantMessages = messages.filter(
    message => message.role === 'assistant' && typeof message.content === 'string'
  );
  const assistantText = assistantMessages.at(-1)?.content;

  return { toolExecutions, assistantText, messages };
}

async function waitForToolExecutions(params: {
  sessionId: string;
  agentId: string;
  timeoutMs?: number;
}): Promise<{ toolExecutions: ToolExecution[]; assistantText?: string; messages: ChatMessage[] }> {
  const timeoutMs = params.timeoutMs ?? 120000;
  const start = Date.now();
  let lastToolExecutions: ToolExecution[] = [];
  let lastAssistantText: string | undefined;
  let lastMessages: ChatMessage[] = [];

  while (Date.now() - start < timeoutMs) {
    const { toolExecutions, assistantText, messages } = readConversation({
      sessionId: params.sessionId,
      agentId: params.agentId,
    });
    lastToolExecutions = toolExecutions;
    lastMessages = messages;
    lastAssistantText = assistantText;

    const sawAnyFileView = toolExecutions.some(
      execution => execution.toolName === 'p1_file' && execution.arguments?.action === 'view'
    );
    const sawMirroredViewImage = toolExecutions.some(
      execution =>
        execution.toolName === 'p1_file' &&
        execution.arguments?.action === 'view' &&
        typeof execution.arguments?.x_aglit_ai_tool_reason === 'string' &&
        execution.arguments.x_aglit_ai_tool_reason.toLowerCase().includes('mirror codex view_image')
    );

    // If we saw the mirrored view_image read and have some assistant text, we can stop polling.
    if (sawAnyFileView && sawMirroredViewImage && lastAssistantText && lastAssistantText.trim()) {
      return { toolExecutions, assistantText: lastAssistantText, messages };
    }

    await sleep(1500);
  }

  return {
    toolExecutions: lastToolExecutions,
    assistantText: lastAssistantText,
    messages: lastMessages,
  };
}

describe('Root agent image read prefers built-in view_image (no image_analyze)', () => {
  jest.setTimeout(180000);

  let harness: TestHarness | null = null;
  let serverAvailable = false;
  let shouldSkip = false;

  beforeAll(async () => {
    if (!fs.existsSync(DESKTOP_DIR)) {
      console.log(`Skipping: Desktop directory not found at ${DESKTOP_DIR}`);
      shouldSkip = true;
      return;
    }

    try {
      fs.writeFileSync(IMAGE_PATH, Buffer.from(RED_PNG_BASE64, 'base64'));
    } catch (error) {
      console.log(`Skipping: unable to create Desktop image fixture (${error})`);
      shouldSkip = true;
      return;
    }

    harness = new TestHarness();
    serverAvailable = await harness.ensureServerAvailable();
    if (!serverAvailable) {
      console.log('Skipping: dev server unavailable (run pnpm run dev)');
      shouldSkip = true;
      return;
    }
  });

  afterAll(async () => {
    try {
      if (fs.existsSync(IMAGE_PATH)) {
        fs.unlinkSync(IMAGE_PATH);
      }
    } catch (error) {
      console.log(`Cleanup: failed to remove Desktop image fixture (${error})`);
    }

    if (harness) {
      await harness.cleanup();
    }
  });

  it('reads image via view_image and does not call p1_file image_analyze', async () => {
    if (!harness || !serverAvailable || shouldSkip) {
      return;
    }

    const agentId = 'root-agent';
    const prompt = [
      `Inspect the local PNG image at ${IMAGE_PATH}.`,
      'Use the built-in view_image tool to look at it.',
      'Then respond with exactly one word: RED or NOT_RED.',
      'Do NOT call p1_file action="image_analyze".',
    ].join('\n');

    const result = await harness.executeTool(
      'p1_chat',
      {
        action: 'send_message',
        agent_id: agentId,
        message: prompt,
        provider: 'codex',
        await_response: true,
        enable_agent_mode: true,
        hidden: true,
      },
      agentId,
      {
        timeout: 150000,
        reason: 'E2E: root-agent image read without image_analyze',
        sessionId: null,
      }
    );

    if (!result.success) {
      if (harness.looksLikeProviderMisconfiguration(result)) {
        console.log('Skipping: Codex provider unavailable or misconfigured');
        return;
      }
      expect(result.success).toBe(true);
      return;
    }

    const sessionId =
      (result.rawResult?._meta?.sessionId as string | undefined) ?? result.sessionId;
    expect(sessionId).toBeTruthy();
    if (!sessionId) {
      return;
    }

    const { toolExecutions, assistantText, messages } = await waitForToolExecutions({
      sessionId,
      agentId,
      timeoutMs: 120000,
    });

    if (looksLikeProviderIssue(assistantText)) {
      console.log('Skipping: Codex provider returned an error response');
      return;
    }

    const usedImageAnalyze = toolExecutions.some(
      execution =>
        execution.toolName === 'p1_file' && execution.arguments?.action === 'image_analyze'
    );

    const mirroredViewImage = toolExecutions.find(
      execution =>
        execution.toolName === 'p1_file' &&
        execution.arguments?.action === 'view' &&
        typeof execution.arguments?.x_aglit_ai_tool_reason === 'string' &&
        execution.arguments.x_aglit_ai_tool_reason.toLowerCase().includes('mirror codex view_image')
    );

    if (!mirroredViewImage) {
      const recent = messages
        .slice(-6)
        .map(message => `${message.role}: ${(message.content || '').slice(0, 120)}`)
        .join(' | ');
      console.log('Expected mirrored p1_file view from codex view_image, but did not see it.');
      console.log(`   Tool executions: ${toolExecutions.map(exec => exec.toolName).join(', ')}`);
      console.log(`   Recent messages: ${recent}`);
    }

    expect(usedImageAnalyze).toBe(false);
    expect(mirroredViewImage).toBeTruthy();

    if (assistantText) {
      expect(assistantText.trim()).toMatch(/^(RED|NOT_RED)$/);
      expect(assistantText.trim()).toBe('RED');
    }
  });
});
