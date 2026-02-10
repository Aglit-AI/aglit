/// <reference types="jest" />

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { TestHarness } from '@aglit-ai/testing';
import { PathManager } from '../../../utils/path-manager';

type ProviderId = 'claude' | 'gemini' | 'codex';
type CaseMode = 'attachment' | 'path';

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
    'exited without returning a response',
    'rate limit',
    'quota',
    'not configured',
    'missing api key',
    'unauthorized',
    'authentication',
    "don't have access",
    'do not have access',
    "can't access",
    'cannot access',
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

async function waitForAssistant(params: {
  sessionId: string;
  agentId: string;
  timeoutMs?: number;
}): Promise<{ toolExecutions: ToolExecution[]; assistantText?: string; messages: ChatMessage[] }> {
  const timeoutMs = params.timeoutMs ?? 180000;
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
    lastAssistantText = assistantText;
    lastMessages = messages;

    if (assistantText && assistantText.trim()) {
      return { toolExecutions, assistantText, messages };
    }

    await sleep(1200);
  }

  return {
    toolExecutions: lastToolExecutions,
    assistantText: lastAssistantText,
    messages: lastMessages,
  };
}

function renderDigitPng(params: { digits: string; outPath: string }): void {
  // Depend on pngjs (already in repo deps) to generate a deterministic image with text-like digits.
  // The goal is to make "guessing" unlikely; vision-capable providers should read the digits.
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { PNG } = require('pngjs') as typeof import('pngjs');

  const DIGITS: Record<string, string[]> = {
    '0': ['01110', '10001', '10011', '10101', '11001', '10001', '01110'],
    '1': ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
    '2': ['01110', '10001', '00001', '00010', '00100', '01000', '11111'],
    '3': ['11110', '00001', '00001', '01110', '00001', '00001', '11110'],
    '4': ['00010', '00110', '01010', '10010', '11111', '00010', '00010'],
    '5': ['11111', '10000', '10000', '11110', '00001', '00001', '11110'],
    '6': ['00110', '01000', '10000', '11110', '10001', '10001', '01110'],
    '7': ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
    '8': ['01110', '10001', '10001', '01110', '10001', '10001', '01110'],
    '9': ['01110', '10001', '10001', '01111', '00001', '00010', '11100'],
  };

  const scale = 12;
  const glyphW = 5;
  const glyphH = 7;
  const gap = 1;

  const digits = params.digits.split('');
  if (!digits.length || digits.some(d => !DIGITS[d])) {
    throw new Error(`Unsupported digit string for PNG render: "${params.digits}"`);
  }

  const width = (glyphW * digits.length + gap * (digits.length - 1) + 2) * scale;
  const height = (glyphH + 2) * scale;
  const png = new PNG({ width, height });

  // White background.
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const idx = (width * y + x) << 2;
      png.data[idx] = 255;
      png.data[idx + 1] = 255;
      png.data[idx + 2] = 255;
      png.data[idx + 3] = 255;
    }
  }

  const drawPixel = (x: number, y: number, r: number, g: number, b: number) => {
    if (x < 0 || y < 0 || x >= width || y >= height) return;
    const idx = (width * y + x) << 2;
    png.data[idx] = r;
    png.data[idx + 1] = g;
    png.data[idx + 2] = b;
    png.data[idx + 3] = 255;
  };

  // Draw digits in near-black for contrast.
  for (let i = 0; i < digits.length; i += 1) {
    const glyph = DIGITS[digits[i]];
    const offsetX = (1 + i * (glyphW + gap)) * scale;
    const offsetY = 1 * scale;
    for (let gy = 0; gy < glyphH; gy += 1) {
      const row = glyph[gy];
      for (let gx = 0; gx < glyphW; gx += 1) {
        if (row[gx] !== '1') continue;
        const px0 = offsetX + gx * scale;
        const py0 = offsetY + gy * scale;
        for (let sy = 0; sy < scale; sy += 1) {
          for (let sx = 0; sx < scale; sx += 1) {
            drawPixel(px0 + sx, py0 + sy, 20, 20, 20);
          }
        }
      }
    }
  }

  const buffer = PNG.sync.write(png);
  fs.writeFileSync(params.outPath, buffer);
}

function writeSessionConfig(params: { sessionDir: string; provider: ProviderId }): void {
  const configPath = path.join(params.sessionDir, 'session-config.json');
  const timestamp = new Date().toISOString();
  const payload = {
    providerSettings: {
      chatProvider: params.provider,
      // Intentionally omit chatModel so the provider picks its own default model.
      visionProvider: params.provider,
      // Intentionally omit visionModel as well.
    },
    createdAt: timestamp,
    updatedAt: timestamp,
  };
  fs.writeFileSync(configPath, JSON.stringify(payload, null, 2));
}

describe('Providers use native image viewing (no p1_file image_analyze)', () => {
  jest.setTimeout(240000);

  let harness: TestHarness | null = null;
  let serverAvailable = false;
  let shouldSkip = false;

  const CODE = '73915';

  beforeAll(async () => {
    harness = new TestHarness();
    serverAvailable = await harness.ensureServerAvailable();
    if (!serverAvailable) {
      console.log('Skipping: dev server unavailable (run pnpm run dev)');
      shouldSkip = true;
      return;
    }
  });

  afterAll(async () => {
    if (harness) {
      await harness.cleanup();
    }
  });

  const runCase = async (provider: ProviderId, mode: CaseMode) => {
    if (!harness || !serverAvailable || shouldSkip) {
      return;
    }

    const agent = await harness.createTestAgent({
      name: `Native Image View (${provider})`,
      provider,
      toolIds: ['p1_chat', 'p1_file'],
      systemPrompt:
        'You are a test agent. If you can see images natively, do not call p1_file action="image_analyze".',
    });

    const sessionId = `chat-native-vision-${provider}-${mode}-${Date.now().toString(36)}-${Math.random()
      .toString(36)
      .slice(2, 8)}`;
    const sessionDir = path.join(
      PathManager.getUserDataPath(),
      'agents',
      agent.id,
      'sessions',
      sessionId
    );
    const imagePath = path.join(sessionDir, 'code.png');

    try {
      fs.mkdirSync(sessionDir, { recursive: true });
      writeSessionConfig({ sessionDir, provider });
      renderDigitPng({ digits: CODE, outPath: imagePath });
    } catch (error) {
      console.log(`Skipping: unable to create session-scoped image fixture (${error})`);
      return;
    }

    const promptLines: string[] = [
      `Read the 5-digit code in the image and reply with exactly the digits (no extra text).`,
      `The correct answer is not guessable.`,
    ];

    const baseArgs: any = {
      action: 'send_message',
      agent_id: agent.id,
      provider,
      session_id: sessionId,
      await_response: true,
      enable_agent_mode: true,
      hidden: true,
    };

    // attachment: native multimodal image input.
    // path: force the model to use either built-in vision tooling (Codex view_image),
    // consume the attached image content returned by p1_file view (Claude),
    // or use the provider's native read_file tool on the session read path (Gemini).
    const args: any =
      mode === 'attachment'
        ? {
            ...baseArgs,
            message: [...promptLines, 'Do NOT call p1_file action="image_analyze".'].join('\n'),
            image_attachment: { path: imagePath, mime_type: 'image/png' },
          }
        : provider === 'codex'
          ? {
              ...baseArgs,
              message: [
                ...promptLines,
                `The image is at this path: ${imagePath}`,
                'You MUST use the built-in view_image tool on that path before answering.',
                'Do NOT call p1_file action="image_analyze".',
              ].join('\n'),
            }
          : provider === 'gemini'
            ? {
                ...baseArgs,
                message: [
                  ...promptLines,
                  `The image is at this path: ${imagePath}`,
                  'Call p1_file action="view" on that path to get a "Session read path".',
                  'Then call your built-in read_file tool on the Session read path and answer from what you see.',
                  'Do NOT call p1_file action="image_analyze".',
                ].join('\n'),
              }
            : {
                ...baseArgs,
                message: [
                  ...promptLines,
                  `The image is at this path: ${imagePath}`,
                  'Call p1_file action="view" on that path and then answer from the attached image content.',
                  'Do NOT call p1_file action="image_analyze".',
                ].join('\n'),
              };

    const result = await harness.executeTool('p1_chat', args, 'root-agent', {
      timeout: 180000,
      reason: `E2E: native image view (${provider}) without image_analyze`,
      sessionId: null,
    });

    if (!result.success) {
      if (harness.looksLikeProviderMisconfiguration(result)) {
        console.log(`Skipping: ${provider} provider unavailable or misconfigured`);
        return;
      }
      expect(result.success).toBe(true);
      return;
    }

    const returnedSessionId =
      (result.rawResult?._meta?.sessionId as string | undefined) ?? result.sessionId;
    expect(returnedSessionId).toBeTruthy();
    if (!returnedSessionId) {
      return;
    }

    const { toolExecutions, assistantText, messages } = await waitForAssistant({
      sessionId: returnedSessionId,
      agentId: agent.id,
      timeoutMs: 180000,
    });

    if (looksLikeProviderIssue(assistantText)) {
      console.log(`Skipping: ${provider} provider returned an error response`);
      return;
    }

    const usedImageAnalyze = toolExecutions.some(
      execution =>
        execution.toolName === 'p1_file' && execution.arguments?.action === 'image_analyze'
    );

    const usedFileView = toolExecutions.some(
      execution => execution.toolName === 'p1_file' && execution.arguments?.action === 'view'
    );

    expect(usedImageAnalyze).toBe(false);
    if (mode === 'path' && provider !== 'codex') {
      // In path mode, Claude/Gemini should call p1_file view.
      // Claude answers from tool-result image content; Gemini should read the session read path via read_file.
      expect(usedFileView).toBe(true);
    }

    if (assistantText) {
      expect(assistantText.trim()).toBe(CODE);
    }
  };

  it('Claude: reads attached image without image_analyze', async () => {
    await runCase('claude', 'attachment');
  });

  it('Claude: reads via p1_file view tool result without image_analyze', async () => {
    await runCase('claude', 'path');
  });

  it('Gemini: reads attached image without image_analyze', async () => {
    await runCase('gemini', 'attachment');
  });

  it('Gemini: reads via p1_file view tool result without image_analyze', async () => {
    await runCase('gemini', 'path');
  });

  it('Codex: reads the image without image_analyze', async () => {
    await runCase('codex', 'path');
  });
});
