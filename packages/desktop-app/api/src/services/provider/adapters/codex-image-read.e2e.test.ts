/// <reference types="jest" />

import { spawn } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { TestHarness } from '@aglit-ai/testing';

const DESKTOP_DIR = path.join(os.homedir(), 'Desktop');
const CUSTOM_IMAGE_PATH = process.env.CODEX_DESKTOP_IMAGE_PATH?.trim();
const IMAGE_NAME = `aglit-codex-desktop-read-${Date.now().toString(36)}.png`;
const IMAGE_PATH = CUSTOM_IMAGE_PATH || path.join(DESKTOP_DIR, IMAGE_NAME);

const PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR4nGNgYAAAAAMAASsJTYQAAAAASUVORK5CYII=';
const IMAGE_WIDTH = 128;
const IMAGE_HEIGHT = 128;

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

const looksLikeBase64 = (text: string): boolean => {
  const normalized = text.replace(/\s+/g, '');
  if (normalized.length < 200) {
    return false;
  }
  if (/^data:image\/[a-z0-9.+-]+;base64,/i.test(normalized)) {
    return true;
  }
  return /^[a-z0-9+/]+=*$/i.test(normalized) && normalized.length % 4 === 0;
};

const rewriteWithSips = async (source: string, target: string): Promise<boolean> => {
  return await new Promise(resolve => {
    const sips = spawn('sips', [
      '-z',
      String(IMAGE_HEIGHT),
      String(IMAGE_WIDTH),
      source,
      '--out',
      target,
    ]);
    sips.on('close', code => resolve(code === 0));
    sips.on('error', () => resolve(false));
  });
};

const createImageFixture = async (targetPath: string): Promise<void> => {
  const tempPath = path.join(os.tmpdir(), `aglit-codex-image-${Date.now().toString(36)}.png`);
  fs.writeFileSync(tempPath, Buffer.from(PNG_BASE64, 'base64'));

  const rewritten = await rewriteWithSips(tempPath, targetPath);
  if (!rewritten) {
    fs.writeFileSync(targetPath, Buffer.from(PNG_BASE64, 'base64'));
  }

  if (fs.existsSync(tempPath)) {
    fs.unlinkSync(tempPath);
  }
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

const normalizePathValue = (value: string): string => {
  let normalized = value.trim();
  if (normalized.startsWith('file://')) {
    normalized = normalized.replace(/^file:\/\//, '');
  }
  if (normalized.startsWith('~')) {
    normalized = path.join(os.homedir(), normalized.slice(1));
  }
  return normalized;
};

const matchesTargetPath = (candidate: string, target: string): boolean => {
  const normalizedCandidate = normalizePathValue(candidate);
  if (normalizedCandidate === target) {
    return true;
  }
  const fileName = path.basename(target);
  if (!fileName) {
    return false;
  }
  return normalizedCandidate.endsWith(path.join('Desktop', fileName));
};

type ToolExecution = {
  toolName?: string;
  arguments?: Record<string, any>;
  isError?: boolean;
};

type ChatMessage = {
  role: string;
  content: string;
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

async function waitForMirroredRead(params: {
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
        execution.arguments?.action === 'view' &&
        typeof execution.arguments?.file_path === 'string' &&
        matchesTargetPath(execution.arguments.file_path, params.targetPath)
    );

    if (matched) {
      return { toolExecutions, assistantText: lastAssistantText };
    }

    await sleep(1500);
  }

  return { toolExecutions: lastToolExecutions, assistantText: lastAssistantText };
}

describe('Codex image read from Desktop (view_image)', () => {
  jest.setTimeout(180000);

  let harness: TestHarness | null = null;
  let agentId: string | null = null;
  let serverAvailable = false;
  let shouldSkip = false;
  let createdImage = false;

  beforeAll(async () => {
    if (!fs.existsSync(DESKTOP_DIR)) {
      console.log(`Skipping: Desktop directory not found at ${DESKTOP_DIR}`);
      shouldSkip = true;
      return;
    }

    if (CUSTOM_IMAGE_PATH) {
      if (!fs.existsSync(CUSTOM_IMAGE_PATH)) {
        console.log(`Skipping: CODEX_DESKTOP_IMAGE_PATH not found at ${CUSTOM_IMAGE_PATH}`);
        shouldSkip = true;
        return;
      }
    } else {
      try {
        await createImageFixture(IMAGE_PATH);
        createdImage = true;
      } catch (error) {
        console.log(`Skipping: unable to create Desktop image fixture (${error})`);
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
        name: 'Codex Desktop Image Read',
        provider: 'codex',
        toolIds: ['p1_chat', 'p1_file'],
        systemPrompt: [
          'You are a test agent.',
          'When asked about a local image file, you MUST call the view_image tool with the provided file path before answering.',
          'Respond with a single short sentence and never include base64 or raw file contents.',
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
    if (createdImage) {
      try {
        fs.unlinkSync(IMAGE_PATH);
      } catch (error) {
        console.log(`Cleanup: failed to remove Desktop image fixture (${error})`);
      }
    }

    if (harness) {
      await harness.cleanup();
    }
  });

  it('reads an image from Desktop and mirrors to p1_file view', async () => {
    if (!harness || !serverAvailable || !agentId || shouldSkip) {
      return;
    }

    const prompt = [
      `Use the view_image tool to inspect the image at ${IMAGE_PATH}.`,
      'Then respond with a single short sentence describing the image.',
      'Do not include base64 or raw file contents.',
    ].join(' ');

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
      { timeout: 120000, reason: 'Codex Desktop image read', sessionId: null }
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

    const { toolExecutions, assistantText } = await waitForMirroredRead({
      harness,
      sessionId,
      agentId,
      targetPath: IMAGE_PATH,
      timeoutMs: 90000,
    });

    if (looksLikeProviderIssue(assistantText)) {
      const chat = await harness.getChat(sessionId, { agentId });
      const recent = summarizeMessages(chat.conversation.messages as ChatMessage[]);
      console.log('Skipping: Codex provider returned an error response');
      console.log(`   Assistant text: ${assistantText ?? '(none)'}`);
      console.log(`   Tool executions: ${summarizeToolExecutions(toolExecutions)}`);
      console.log(`   Recent messages: ${recent}`);
      return;
    }

    const mirrored = toolExecutions.find(
      execution =>
        execution.toolName === 'p1_file' &&
        execution.arguments?.action === 'view' &&
        typeof execution.arguments?.file_path === 'string' &&
        matchesTargetPath(execution.arguments.file_path, IMAGE_PATH)
    );

    if (!mirrored) {
      const chat = await harness.getChat(sessionId, { agentId });
      const recent = summarizeMessages(chat.conversation.messages as ChatMessage[]);
      console.log(
        `Expected p1_file view for ${IMAGE_PATH}, saw: ${toolExecutions
          .map(exec => exec.toolName)
          .join(', ')}`
      );
      console.log(`   Assistant text: ${assistantText ?? '(none)'}`);
      console.log(`   Tool executions: ${summarizeToolExecutions(toolExecutions)}`);
      console.log(`   Recent messages: ${recent}`);
    }

    expect(mirrored).toBeTruthy();
    expect(mirrored?.isError).toBe(false);

    if (assistantText) {
      expect(looksLikeBase64(assistantText)).toBe(false);
      expect(assistantText.length).toBeLessThan(1000);
    }
  });
});
