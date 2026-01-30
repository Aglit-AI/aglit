/// <reference types="jest" />

import { spawn } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { TestHarness } from '@aglit-ai/testing';

const PROVIDERS = ['gemini', 'claude', 'codex'] as const;
type Provider = (typeof PROVIDERS)[number];

const DESKTOP_DIR = path.join(os.homedir(), 'Desktop');
const CUSTOM_TEXT_PATH = process.env.DESKTOP_READ_FILE_PATH?.trim();
const CUSTOM_IMAGE_PATH = process.env.CODEX_DESKTOP_IMAGE_PATH?.trim();

const TEXT_FILE_NAME = `aglit-desktop-read-${Date.now().toString(36)}.txt`;
const IMAGE_FILE_NAME = `aglit-desktop-read-${Date.now().toString(36)}.png`;

const TEXT_FILE_PATH = CUSTOM_TEXT_PATH || path.join(DESKTOP_DIR, TEXT_FILE_NAME);
const IMAGE_FILE_PATH = CUSTOM_IMAGE_PATH || path.join(DESKTOP_DIR, IMAGE_FILE_NAME);

const TOKEN = `desktop-read-token-${Date.now().toString(36)}-${Math.random()
  .toString(36)
  .slice(2, 8)}`;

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
  const tempPath = path.join(os.tmpdir(), `aglit-desktop-image-${Date.now().toString(36)}.png`);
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

async function ensureTextFixture(): Promise<{ shouldSkip: boolean; created: boolean }> {
  if (CUSTOM_TEXT_PATH) {
    if (!fs.existsSync(CUSTOM_TEXT_PATH)) {
      console.log(`Skipping: DESKTOP_READ_FILE_PATH not found at ${CUSTOM_TEXT_PATH}`);
      return { shouldSkip: true, created: false };
    }
    return { shouldSkip: false, created: false };
  }

  try {
    const content = ['Aglit desktop read test file.', `Token: ${TOKEN}`, 'End of file.'].join('\n');
    fs.writeFileSync(TEXT_FILE_PATH, content, 'utf8');
    return { shouldSkip: false, created: true };
  } catch (error) {
    console.log(`Skipping: unable to create Desktop text fixture (${error})`);
    return { shouldSkip: true, created: false };
  }
}

async function ensureImageFixture(): Promise<{ shouldSkip: boolean; created: boolean }> {
  if (CUSTOM_IMAGE_PATH) {
    if (!fs.existsSync(CUSTOM_IMAGE_PATH)) {
      console.log(`Skipping: CODEX_DESKTOP_IMAGE_PATH not found at ${CUSTOM_IMAGE_PATH}`);
      return { shouldSkip: true, created: false };
    }
    return { shouldSkip: false, created: false };
  }

  try {
    await createImageFixture(IMAGE_FILE_PATH);
    return { shouldSkip: false, created: true };
  } catch (error) {
    console.log(`Skipping: unable to create Desktop image fixture (${error})`);
    return { shouldSkip: true, created: false };
  }
}

describe('Provider Desktop file reads (Gemini, Claude, Codex)', () => {
  jest.setTimeout(180000);

  let harness: TestHarness | null = null;
  const agentIds = new Map<Provider, string>();
  let serverAvailable = false;
  let shouldSkip = false;
  let createdText = false;
  let createdImage = false;

  beforeAll(async () => {
    if (!fs.existsSync(DESKTOP_DIR)) {
      console.log(`Skipping: Desktop directory not found at ${DESKTOP_DIR}`);
      shouldSkip = true;
      return;
    }

    const textFixture = await ensureTextFixture();
    createdText = textFixture.created;
    if (textFixture.shouldSkip) {
      shouldSkip = true;
      return;
    }

    const imageFixture = await ensureImageFixture();
    createdImage = imageFixture.created;
    if (imageFixture.shouldSkip) {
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

    for (const provider of PROVIDERS) {
      try {
        const agent = await harness.createTestAgent({
          name: `Desktop Read (${provider})`,
          provider,
          toolIds: ['p1_chat', 'p1_file'],
          systemPrompt: [
            'You are a test agent.',
            provider === 'codex'
              ? 'When asked about a local image, you MUST call view_image with the provided path before answering.'
              : 'When asked about a local text file, you MUST call read_file with the provided path before answering.',
            'Respond with a single short sentence and never include base64 or raw file contents.',
          ].join(' '),
          hidden: true,
        });
        agentIds.set(provider, agent.id);
      } catch (error) {
        console.log(`Skipping ${provider}: unable to create test agent (${error})`);
      }
    }
  });

  afterAll(async () => {
    if (createdText) {
      try {
        fs.unlinkSync(TEXT_FILE_PATH);
      } catch (error) {
        console.log(`Cleanup: failed to remove Desktop text fixture (${error})`);
      }
    }

    if (createdImage) {
      try {
        fs.unlinkSync(IMAGE_FILE_PATH);
      } catch (error) {
        console.log(`Cleanup: failed to remove Desktop image fixture (${error})`);
      }
    }

    if (harness) {
      await harness.cleanup();
    }
  });

  for (const provider of PROVIDERS) {
    it(`reads from Desktop with ${provider.toUpperCase()}`, async () => {
      if (!harness || !serverAvailable || shouldSkip) {
        return;
      }

      const agentId = agentIds.get(provider);
      if (!agentId) {
        return;
      }

      const targetPath = provider === 'codex' ? IMAGE_FILE_PATH : TEXT_FILE_PATH;
      const prompt =
        provider === 'codex'
          ? [
              `Use the view_image tool to inspect the image at ${targetPath}.`,
              'Then respond with a single short sentence describing the image.',
              'Do not include base64 or raw file contents.',
            ].join(' ')
          : [
              `Use the read_file tool to read ${targetPath}.`,
              `Then respond with a single short sentence that includes the token "${TOKEN}".`,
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
        { timeout: 120000, reason: `Desktop read: ${provider}`, sessionId: null }
      );

      if (!result.success) {
        if (harness.looksLikeProviderMisconfiguration(result)) {
          console.log(`Skipping: ${provider} provider unavailable or misconfigured`);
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
        targetPath,
        timeoutMs: 90000,
      });

      if (looksLikeProviderIssue(assistantText)) {
        console.log(`Skipping: ${provider} provider returned an error response`);
        return;
      }

      const mirrored = toolExecutions.find(
        execution =>
          execution.toolName === 'p1_file' &&
          execution.arguments?.action === 'view' &&
          typeof execution.arguments?.file_path === 'string' &&
          matchesTargetPath(execution.arguments.file_path, targetPath)
      );

      if (!mirrored) {
        console.log(
          `Expected p1_file view for ${targetPath}, saw: ${toolExecutions
            .map(exec => exec.toolName)
            .join(', ')}`
        );
      }

      expect(mirrored).toBeTruthy();
      expect(mirrored?.isError).toBe(false);

      if (assistantText) {
        expect(looksLikeBase64(assistantText)).toBe(false);
        expect(assistantText.length).toBeLessThan(1000);
        if (provider !== 'codex') {
          expect(assistantText).toContain(TOKEN);
        }
      }
    });
  }
});
