/// <reference types="jest" />

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { TestHarness } from '@aglit-ai/testing';

type ToolExecution = {
  toolName?: string;
  arguments?: Record<string, any>;
  isError?: boolean;
};

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

const looksLikeProviderIssue = (text?: string): boolean => {
  if (!text) return false;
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
  ];
  return keywords.some(keyword => normalized.includes(keyword));
};

function renderDigitPng(params: { digits: string; outPath: string }): void {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  // Avoid importing pngjs types (not guaranteed in all dev envs).
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { PNG } = require('pngjs');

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

  const drawPixel = (x: number, y: number) => {
    if (x < 0 || y < 0 || x >= width || y >= height) return;
    const idx = (width * y + x) << 2;
    png.data[idx] = 20;
    png.data[idx + 1] = 20;
    png.data[idx + 2] = 20;
    png.data[idx + 3] = 255;
  };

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
            drawPixel(px0 + sx, py0 + sy);
          }
        }
      }
    }
  }

  const buffer = PNG.sync.write(png);
  fs.writeFileSync(params.outPath, buffer);
}

async function waitForToolExecutions(params: {
  harness: TestHarness;
  sessionId: string;
  agentId: string;
  timeoutMs?: number;
}): Promise<{ toolExecutions: ToolExecution[]; assistantText?: string }> {
  const timeoutMs = params.timeoutMs ?? 150000;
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

    const sawAnyFileView = toolExecutions.some(
      execution => execution.toolName === 'p1_file' && execution.arguments?.action === 'view'
    );
    const sawMirroredGeminiRead = toolExecutions.some(
      execution =>
        execution.toolName === 'p1_file' &&
        execution.arguments?.action === 'view' &&
        typeof execution.arguments?.x_aglit_ai_tool_reason === 'string' &&
        execution.arguments.x_aglit_ai_tool_reason.toLowerCase().includes('mirror gemini read_file')
    );

    if (sawAnyFileView && sawMirroredGeminiRead && lastAssistantText && lastAssistantText.trim()) {
      return { toolExecutions, assistantText: lastAssistantText };
    }

    await sleep(1500);
  }

  return { toolExecutions: lastToolExecutions, assistantText: lastAssistantText };
}

describe('Gemini reads images via native read_file tool (no base64)', () => {
  jest.setTimeout(240000);

  const DESKTOP_DIR = path.join(os.homedir(), 'Desktop');
  const CODE = '73915';
  const IMAGE_FILE_NAME = `aglit-gemini-read-file-image-${Date.now().toString(36)}.png`;
  const IMAGE_FILE_PATH = path.join(DESKTOP_DIR, IMAGE_FILE_NAME);

  let harness: TestHarness | null = null;
  let serverAvailable = false;
  let shouldSkip = false;
  let agentId: string | null = null;

  beforeAll(async () => {
    if (!fs.existsSync(DESKTOP_DIR)) {
      console.log(`Skipping: Desktop directory not found at ${DESKTOP_DIR}`);
      shouldSkip = true;
      return;
    }

    try {
      renderDigitPng({ digits: CODE, outPath: IMAGE_FILE_PATH });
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

    try {
      const agent = await harness.createTestAgent({
        name: 'Gemini Image Read (read_file)',
        provider: 'gemini',
        toolIds: ['p1_chat', 'p1_file'],
        systemPrompt: [
          'You are a test agent.',
          'You MUST NOT include base64 in responses.',
          'To inspect a local image file:',
          '1) Call p1_file action="view" on the provided path to obtain a "Session read path".',
          '2) Call your built-in read_file tool on that Session read path (NOT the original path).',
          '3) Answer from what you see.',
          'Never call p1_file action="image_analyze".',
        ].join('\n'),
        hidden: true,
      });
      agentId = agent.id;
    } catch (error) {
      console.log(`Skipping: unable to create Gemini test agent (${error})`);
      shouldSkip = true;
    }
  });

  afterAll(async () => {
    try {
      if (fs.existsSync(IMAGE_FILE_PATH)) {
        fs.unlinkSync(IMAGE_FILE_PATH);
      }
    } catch (error) {
      console.log(`Cleanup: failed to remove Desktop image fixture (${error})`);
    }

    if (harness) {
      await harness.cleanup();
    }
  });

  it('reads digits without p1_file image_analyze and without base64', async () => {
    if (!harness || !serverAvailable || shouldSkip || !agentId) {
      return;
    }

    const prompt = [
      `Read the 5-digit code in the PNG image at ${IMAGE_FILE_PATH}.`,
      'Reply with exactly the 5 digits and nothing else.',
      'Do NOT use base64.',
      'Do NOT call p1_file action="image_analyze".',
    ].join('\n');

    const result = await harness.executeTool(
      'p1_chat',
      {
        action: 'send_message',
        agent_id: agentId,
        message: prompt,
        provider: 'gemini',
        await_response: true,
        enable_agent_mode: true,
        hidden: true,
      },
      agentId,
      { timeout: 200000, reason: 'E2E: Gemini native read_file for image', sessionId: null }
    );

    if (!result.success) {
      if (harness.looksLikeProviderMisconfiguration(result)) {
        console.log('Skipping: Gemini provider unavailable or misconfigured');
        return;
      }
      expect(result.success).toBe(true);
      return;
    }

    const sessionId =
      (result.rawResult?._meta?.sessionId as string | undefined) ?? result.sessionId;
    expect(sessionId).toBeTruthy();
    if (!sessionId) return;

    const { toolExecutions, assistantText } = await waitForToolExecutions({
      harness,
      sessionId,
      agentId,
      timeoutMs: 150000,
    });

    if (looksLikeProviderIssue(assistantText)) {
      console.log('Skipping: Gemini provider returned an error response');
      return;
    }

    const usedImageAnalyze = toolExecutions.some(
      execution =>
        execution.toolName === 'p1_file' && execution.arguments?.action === 'image_analyze'
    );
    expect(usedImageAnalyze).toBe(false);

    expect((assistantText || '').trim()).toBe(CODE);
  });
});
