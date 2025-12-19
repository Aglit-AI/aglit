/**
 * E2E tests for FileAnnotateTool (p1_file_annotate)
 *
 * Verifies multi-bounding-box image annotations and text span tagging by
 * calling the running dev server's execute_tool API for each provider.
 *
 * Prerequisites:
 *   - Dev server running locally (pnpm run dev)
 *
 * Run with:
 *   pnpm exec jest --config tests/integration/jest.config.js packages/desktop-app/api/src/services/tool/first-party-providers/file/tests/file-annotate.e2e.test.ts --runInBand
 */

import * as fs from 'fs';
import fetch from 'node-fetch';
import * as os from 'os';
import * as path from 'path';

import { SESSION_ASSET_SCHEME } from '../../../../../config/app-scheme';

const SERVER_PORT = process.env.SERVER_PORT || '49117';
const SERVER_URL = `http://localhost:${SERVER_PORT}`;
const PROVIDERS = ['gemini', 'claude', 'codex', 'qwen'] as const;
type Provider = (typeof PROVIDERS)[number];

const providerFilterEnv =
  process.env.FILE_ANNOTATE_PROVIDERS || process.env.TEST_PROVIDERS || process.env.PROVIDERS;
const providerFilter = providerFilterEnv
  ?.split(',')
  .map(value => value.trim().toLowerCase())
  .filter(Boolean);

const TARGET_PROVIDERS: Provider[] =
  providerFilter && providerFilter.length > 0
    ? PROVIDERS.filter(provider => providerFilter.includes(provider))
    : [...PROVIDERS];

if (providerFilter && providerFilter.length > 0) {
  const unknown = providerFilter.filter(candidate => !PROVIDERS.includes(candidate as Provider));
  if (unknown.length > 0) {
    console.warn(`⚠️ Unknown providers in FILE_ANNOTATE_PROVIDERS filter: ${unknown.join(', ')}`);
  }
  if (TARGET_PROVIDERS.length === 0) {
    throw new Error(
      `FILE_ANNOTATE_PROVIDERS filter (${providerFilterEnv}) excluded all supported providers (${PROVIDERS.join(', ')})`
    );
  }
  console.log(`🧪 File annotate test running with provider filter: ${TARGET_PROVIDERS.join(', ')}`);
}

const USER_DATA_ROOT = process.env.AGLIT_USER_DATA_PATH || path.join(os.homedir(), '.aglit-ai');

const BROKEN_ARM_IMAGE_URL =
  'https://upload.wikimedia.org/wikipedia/commons/thumb/f/f5/Communitive_midshaft_humeral_fracture_callus.jpg/500px-Communitive_midshaft_humeral_fracture_callus.jpg';
const TEXT_SNIPPET_LINES = [
  'Pet Status Report:',
  'The cat is red and naps near the heater.',
  'The dog is blue and guards the yard gate.',
  'The finch is yellow and sings every morning.',
  'Reminder: feed the pets at 7am sharp.',
];
const TEXT_SNIPPET = TEXT_SNIPPET_LINES.join('\n');
const MAX_CREATE_CHAT_ATTACHMENT_BYTES = 100 * 1024;

type ToolExecution = {
  id: string;
  toolName: string;
  status?: string;
  arguments?: Record<string, any>;
  result?: any;
};

type ChatMessage = {
  id: string;
  from: string;
  content?: string;
  toolExecutions?: ToolExecution[];
};

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

function getTestAgentId(provider: Provider): string {
  return `test-annotate-${provider}`;
}

async function checkServerHealth(): Promise<boolean> {
  try {
    const response = await fetch(`${SERVER_URL}/health`, { method: 'GET' });
    return response.ok;
  } catch {
    return false;
  }
}

const ANNOTATE_TEST_TOOL_IDS = [
  'p1_system_create_chat',
  'p1_file_annotate',
  'p1_system_finalize_message',
] as const;

function buildTestToolContext(): Record<string, { x_aglit_ai_requires_approval: boolean }> {
  return ANNOTATE_TEST_TOOL_IDS.reduce(
    (acc, toolId) => {
      acc[toolId] = { x_aglit_ai_requires_approval: false };
      return acc;
    },
    {} as Record<string, { x_aglit_ai_requires_approval: boolean }>
  );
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
    console.log(`   ⚠️ Error deleting agent ${agentId}: ${error?.message}`);
  }
}

async function createTestAgent(provider: Provider): Promise<boolean> {
  const agentId = getTestAgentId(provider);

  try {
    const checkResponse = await fetch(`${SERVER_URL}/agents/${agentId}`, { method: 'GET' });
    if (checkResponse.ok) {
      console.log(`   Agent ${agentId} already exists - deleting stale config...`);
      await deleteTestAgent(agentId);
    }

    const modelOverride = provider === 'gemini' ? 'gemini-2.5-flash' : undefined;

    const agentConfig = {
      id: agentId,
      name: `Test File Annotate (${provider})`,
      shortDescription: `Test agent for file annotate tool using ${provider}`,
      provider,
      model: modelOverride,
      toolIds: ANNOTATE_TEST_TOOL_IDS,
      toolIdToAgentSpecificToolContext: buildTestToolContext(),
      systemPrompt:
        'You are a quality assurance agent verifying the file annotate tool. Use p1_file_annotate when asked.',
      hidden: true,
    };

    const createResponse = await fetch(`${SERVER_URL}/agents`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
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

async function ensureTestAgents(): Promise<Map<Provider, boolean>> {
  const results = new Map<Provider, boolean>();
  console.log('🔧 Ensuring annotate test agents exist...');
  for (const provider of TARGET_PROVIDERS) {
    const success = await createTestAgent(provider);
    results.set(provider, success);
  }
  return results;
}

function ensureSessionAsset(
  agentId: string,
  sessionId: string,
  segments: string[],
  data: Buffer | string
): string {
  const baseDir = path.join(USER_DATA_ROOT, 'agents', agentId, 'sessions', sessionId);
  const absolutePath = path.join(baseDir, ...segments);
  fs.mkdirSync(path.dirname(absolutePath), { recursive: true });
  if (typeof data === 'string') {
    fs.writeFileSync(absolutePath, data, 'utf8');
  } else {
    fs.writeFileSync(absolutePath, data);
  }

  const encodedSegments = segments.map(part => encodeURIComponent(part)).join('/');
  return `${SESSION_ASSET_SCHEME}agents/${encodeURIComponent(agentId)}/sessions/${encodeURIComponent(
    sessionId
  )}/${encodedSegments}`;
}

async function downloadBrokenArmImage(): Promise<Buffer> {
  try {
    const response = await fetch(BROKEN_ARM_IMAGE_URL);
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }
    return Buffer.from(await response.arrayBuffer());
  } catch (error) {
    console.warn('⚠️ Failed to download reference image, using fallback PNG:', error);
    return createTestPng(360, 240, [180, 0, 110]);
  }
}

function createTestPng(width: number, height: number, rgb: [number, number, number]): Buffer {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

  const ihdrData = Buffer.alloc(13);
  ihdrData.writeUInt32BE(width, 0);
  ihdrData.writeUInt32BE(height, 4);
  ihdrData.writeUInt8(8, 8);
  ihdrData.writeUInt8(2, 9);
  ihdrData.writeUInt8(0, 10);
  ihdrData.writeUInt8(0, 11);
  ihdrData.writeUInt8(0, 12);

  const ihdr = createPngChunk('IHDR', ihdrData);

  const rowSize = 1 + width * 3;
  const rawData = Buffer.alloc(rowSize * height);
  for (let y = 0; y < height; y++) {
    rawData[y * rowSize] = 0;
    for (let x = 0; x < width; x++) {
      const offset = y * rowSize + 1 + x * 3;
      rawData[offset] = rgb[0];
      rawData[offset + 1] = rgb[1];
      rawData[offset + 2] = rgb[2];
    }
  }

  const zlibData = createZlibStore(rawData);
  const idat = createPngChunk('IDAT', zlibData);
  const iend = createPngChunk('IEND', Buffer.alloc(0));

  return Buffer.concat([signature, ihdr, idat, iend]);
}

function createPngChunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);

  const typeBuffer = Buffer.from(type, 'ascii');
  const crcData = Buffer.concat([typeBuffer, data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(crcData), 0);

  return Buffer.concat([length, typeBuffer, data, crc]);
}

function createZlibStore(data: Buffer): Buffer {
  const header = Buffer.from([0x78, 0x01]);
  const blocks: Buffer[] = [];
  const maxBlockSize = 65535;

  for (let i = 0; i < data.length; i += maxBlockSize) {
    const chunk = data.slice(i, Math.min(i + maxBlockSize, data.length));
    const isLast = i + maxBlockSize >= data.length;

    const blockHeader = Buffer.alloc(5);
    blockHeader.writeUInt8(isLast ? 1 : 0, 0);
    blockHeader.writeUInt16LE(chunk.length, 1);
    blockHeader.writeUInt16LE(chunk.length ^ 0xffff, 3);

    blocks.push(blockHeader, chunk);
  }

  const adler = adler32(data);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(adler, 0);

  return Buffer.concat([header, ...blocks, checksum]);
}

let crc32Table: number[] | null = null;
function crc32(data: Buffer): number {
  if (!crc32Table) {
    crc32Table = [];
    for (let i = 0; i < 256; i++) {
      let c = i;
      for (let j = 0; j < 8; j++) {
        c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      }
      crc32Table[i] = c >>> 0;
    }
  }

  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i++) {
    crc = (crc >>> 8) ^ (crc32Table![(crc ^ data[i]) & 0xff] as number);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function adler32(data: Buffer): number {
  let a = 1;
  let b = 0;
  for (let i = 0; i < data.length; i++) {
    a = (a + data[i]) % 65521;
    b = (b + a) % 65521;
  }
  return ((b << 16) | a) >>> 0;
}

type NormalizedBoundingBox = {
  topLeft: { x: number; y: number };
  topRight: { x: number; y: number };
  bottomRight: { x: number; y: number };
  bottomLeft: { x: number; y: number };
};

type AnnotationTarget = {
  keyword: string;
  center: { x: number; y: number };
  maxDistance: number;
  minWidth: number;
  minHeight: number;
};

type TextSpanLineTarget = {
  labelKeyword: string;
  startLine: number;
  endLine: number;
};

type TextSpanSnippetTarget = {
  labelKeyword: string;
  snippet: string;
  color?: string;
};

const IMAGE_VALIDATION_TARGETS: AnnotationTarget[] = [
  {
    keyword: 'fracture',
    center: { x: 0.7, y: 0.64 },
    maxDistance: 0.2,
    minWidth: 0.08,
    minHeight: 0.1,
  },
  {
    keyword: 'callus',
    center: { x: 0.82, y: 0.8 },
    maxDistance: 0.2,
    minWidth: 0.08,
    minHeight: 0.1,
  },
];

const TEXT_VALIDATION = {
  lineSpan: {
    labelKeyword: 'color',
    startLine: 2,
    endLine: 3,
  } as TextSpanLineTarget,
  snippetSpan: {
    labelKeyword: 'dog',
    snippet: 'dog is blue',
    color: '#ff55aa',
  } as TextSpanSnippetTarget,
};

const buildAnnotationInstructions = (imageAssetPath: string, textAssetPath: string): string => {
  return [
    'You are verifying the annotate tool. Always inspect the provided assets directly before drawing boxes.',
    `1) Radiograph: Inspect ${imageAssetPath}. Use a single p1_file_annotate call to highlight the primary fracture line along the humeral shaft and the callus formation around the healing site. Label the boxes “Primary fracture line” (#f5b342) and “Callus formation” (#2fd8a7) and choose absolute pixel coordinates (0–499 for x, 0–784 for y) that tightly cover the real regions—do not reuse canned coordinates.`,
    `2) Text notes: Open ${textAssetPath}. Run p1_file_annotate again to highlight the lines describing the cat and dog colors (lines 2-3) and explicitly tag the phrase “dog is blue” with color #ff55aa using the “Dog color keyword” label.`,
    '3) After both tool calls, briefly summarize what you highlighted.',
  ].join('\n\n');
};

function generateSessionId(provider: Provider): string {
  const random = Math.random().toString(36).slice(2, 8);
  return `annotate-${provider}-${Date.now().toString(36)}-${random}`;
}

async function fetchChatMessages(agentId: string, sessionId: string): Promise<ChatMessage[]> {
  const url = new URL(`${SERVER_URL}/chats/${encodeURIComponent(sessionId)}`);
  url.searchParams.set('agentId', agentId);

  const response = await fetch(url.toString(), { method: 'GET' });
  if (!response.ok) {
    const text = await response.text();
    throw new Error(`HTTP ${response.status} fetching chat messages: ${text}`);
  }

  const payload = await response.json();
  return payload.chat?.messages ?? [];
}

function flattenToolExecutions(messages: ChatMessage[]): ToolExecution[] {
  const executions: ToolExecution[] = [];
  for (const message of messages) {
    if (Array.isArray(message.toolExecutions)) {
      executions.push(...message.toolExecutions);
    }
  }
  return executions;
}

function getNormalizedBoundingBox(
  annotation: any,
  imageMeta: { imageWidth?: number; imageHeight?: number }
): NormalizedBoundingBox | null {
  const normalized = annotation?.normalizedBoundingBox;
  if (
    normalized &&
    normalized.topLeft &&
    normalized.topRight &&
    normalized.bottomRight &&
    normalized.bottomLeft
  ) {
    return normalized as NormalizedBoundingBox;
  }
  const absolute = annotation?.absoluteBoundingBox;
  if (
    absolute &&
    imageMeta.imageWidth &&
    imageMeta.imageHeight &&
    absolute.topLeft &&
    absolute.topRight &&
    absolute.bottomRight &&
    absolute.bottomLeft
  ) {
    const { imageWidth, imageHeight } = imageMeta;
    return {
      topLeft: {
        x: absolute.topLeft.x / imageWidth,
        y: absolute.topLeft.y / imageHeight,
      },
      topRight: {
        x: absolute.topRight.x / imageWidth,
        y: absolute.topRight.y / imageHeight,
      },
      bottomRight: {
        x: absolute.bottomRight.x / imageWidth,
        y: absolute.bottomRight.y / imageHeight,
      },
      bottomLeft: {
        x: absolute.bottomLeft.x / imageWidth,
        y: absolute.bottomLeft.y / imageHeight,
      },
    };
  }
  return null;
}

function getBoundingBoxMetrics(boundingBox: NormalizedBoundingBox) {
  const minX = Math.min(boundingBox.topLeft.x, boundingBox.bottomLeft.x);
  const maxX = Math.max(boundingBox.topRight.x, boundingBox.bottomRight.x);
  const minY = Math.min(boundingBox.topLeft.y, boundingBox.topRight.y);
  const maxY = Math.max(boundingBox.bottomLeft.y, boundingBox.bottomRight.y);
  const width = Math.max(0, maxX - minX);
  const height = Math.max(0, maxY - minY);
  const centerX = minX + width / 2;
  const centerY = minY + height / 2;
  return { width, height, centerX, centerY };
}

function annotationMatchesTarget(
  annotation: any,
  target: AnnotationTarget,
  imageMeta: { imageWidth?: number; imageHeight?: number }
): boolean {
  const text = `${annotation?.label ?? ''} ${annotation?.description ?? ''}`.toLowerCase();
  if (!text.includes(target.keyword)) {
    return false;
  }
  const boundingBox = getNormalizedBoundingBox(annotation, imageMeta);
  if (!boundingBox) {
    return false;
  }
  const { width, height, centerX, centerY } = getBoundingBoxMetrics(boundingBox);
  const distance = Math.hypot(centerX - target.center.x, centerY - target.center.y);
  return distance <= target.maxDistance && width >= target.minWidth && height >= target.minHeight;
}

function summarizeAnnotation(
  annotation: any,
  imageMeta: { imageWidth?: number; imageHeight?: number }
): string {
  const boundingBox = getNormalizedBoundingBox(annotation, imageMeta);
  if (!boundingBox) {
    return `${annotation?.label ?? 'unknown'} (no bounding box)`;
  }
  const { width, height, centerX, centerY } = getBoundingBoxMetrics(boundingBox);
  return `${annotation?.label ?? 'unknown'} center=(${centerX.toFixed(2)}, ${centerY.toFixed(
    2
  )}) size=(${width.toFixed(2)} x ${height.toFixed(2)})`;
}

function textSpanMatchesLineTarget(span: any, target: TextSpanLineTarget): boolean {
  const label = typeof span?.label === 'string' ? span.label.toLowerCase() : '';
  if (!label.includes(target.labelKeyword.toLowerCase())) {
    return false;
  }
  const startLine = typeof span?.startLine === 'number' ? span.startLine : null;
  const endLine = typeof span?.endLine === 'number' ? span.endLine : null;
  if (startLine === null || endLine === null) {
    return false;
  }
  return startLine <= target.startLine && endLine >= target.endLine;
}

function normalizeColor(value?: string): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  return value.trim().toLowerCase();
}

function textSpanMatchesSnippetTarget(span: any, target: TextSpanSnippetTarget): boolean {
  const label = typeof span?.label === 'string' ? span.label.toLowerCase() : '';
  if (!label.includes(target.labelKeyword.toLowerCase())) {
    return false;
  }
  const snippet = typeof span?.snippet === 'string' ? span.snippet.toLowerCase() : '';
  if (!snippet.includes(target.snippet.toLowerCase())) {
    return false;
  }
  if (target.color) {
    const spanColor = normalizeColor(span?.color);
    const targetColor = normalizeColor(target.color);
    if (spanColor && targetColor && spanColor !== targetColor) {
      return false;
    }
  }
  return true;
}

function hasPendingTools(message: ChatMessage | undefined): boolean {
  if (!message?.toolExecutions) {
    return false;
  }
  return message.toolExecutions.some(exec => {
    const status = exec.status?.toLowerCase();
    return status === 'pending' || status === 'running';
  });
}

async function waitForChatCompletion(
  agentId: string,
  sessionId: string,
  timeoutMs = 120000
): Promise<{ messages: ChatMessage[]; toolExecutions: ToolExecution[] }> {
  const start = Date.now();
  let latestMessages: ChatMessage[] = [];
  let lastCount = 0;

  while (Date.now() - start < timeoutMs) {
    latestMessages = await fetchChatMessages(agentId, sessionId);
    if (latestMessages.length > lastCount) {
      lastCount = latestMessages.length;
    }
    const latest = latestMessages[latestMessages.length - 1];
    if (latest && latest.from === 'assistant' && !hasPendingTools(latest)) {
      break;
    }
    await sleep(1500);
  }

  if (!latestMessages.length) {
    latestMessages = await fetchChatMessages(agentId, sessionId);
  }

  return {
    messages: latestMessages,
    toolExecutions: flattenToolExecutions(latestMessages),
  };
}

function looksLikeProviderIssue(messages: ChatMessage[]): boolean {
  const combined = messages.map(msg => msg.content?.toLowerCase() ?? '').join(' ');
  const keywords = [
    'api key',
    'unauthorized',
    'authentication',
    'rate limit',
    'quota',
    'cannot connect',
    'connection refused',
    'provider finished without returning',
    'no providers configured',
    'missing credentials',
  ];
  return keywords.some(keyword => combined.includes(keyword));
}

const TEST_TIMEOUT_MS = 240000;

describe('FileAnnotateTool E2E Tests', () => {
  let serverAvailable = false;
  let agentStatus: Map<Provider, boolean> = new Map();

  beforeAll(async () => {
    jest.setTimeout(TEST_TIMEOUT_MS);

    console.log(`🔍 Checking server at ${SERVER_URL}...`);
    serverAvailable = await checkServerHealth();
    if (!serverAvailable) {
      console.log('⚠️ Server not available - tests will be skipped (run pnpm run dev)');
      return;
    }

    agentStatus = await ensureTestAgents();
  }, 60000);

  for (const provider of TARGET_PROVIDERS) {
    it(
      `should annotate image and text assets for ${provider.toUpperCase()}`,
      async () => {
        if (!serverAvailable) {
          console.log(`⏭️ Skipping ${provider} - server not available`);
          return;
        }

        if (!agentStatus.get(provider)) {
          console.log(`⏭️ Skipping ${provider} - agent not available`);
          return;
        }

        const agentId = getTestAgentId(provider);
        const sessionId = generateSessionId(provider);
        const sessionDir = path.join(USER_DATA_ROOT, 'agents', agentId, 'sessions', sessionId);

        console.log(`   Session initialized: ${sessionId}`);
        console.log(`   Preparing reference assets for ${provider}...`);
        const imageData = await downloadBrokenArmImage();
        const imageRelativeSegments = ['artifacts', 'annotate.png'];
        const textRelativeSegments = ['notes', 'keywords.txt'];
        const imageAssetPath = ensureSessionAsset(
          agentId,
          sessionId,
          imageRelativeSegments,
          imageData
        );
        const textAssetPath = ensureSessionAsset(
          agentId,
          sessionId,
          textRelativeSegments,
          TEXT_SNIPPET
        );

        const instructions = buildAnnotationInstructions(imageAssetPath, textAssetPath);
        const chatAttachments: Array<{ path: string; label?: string; mimeType?: string }> = [
          {
            path: textRelativeSegments.join('/'),
            label: 'Annotation keywords',
          },
        ];
        if (imageData.length <= MAX_CREATE_CHAT_ATTACHMENT_BYTES) {
          chatAttachments.unshift({
            path: imageRelativeSegments.join('/'),
            label: 'Radiograph reference',
            mimeType: 'image/jpeg',
          });
        } else {
          console.warn(
            `⚠️ Reference image for ${provider} exceeded attachment limit (${imageData.length} bytes) - skipping image attachment.`
          );
        }

        console.log(`\n🧪 Testing ${provider.toUpperCase()} file annotations via ${agentId}...`);
        await createChatSession(agentId, sessionId, instructions, chatAttachments);

        const { messages, toolExecutions } = await waitForChatCompletion(
          agentId,
          sessionId,
          TEST_TIMEOUT_MS
        );

        if (!toolExecutions.length) {
          if (looksLikeProviderIssue(messages)) {
            console.log(
              `⚠️ ${provider} appears unavailable or misconfigured. Skipping assertions.`
            );
            return;
          }
          console.log(
            `❌ ${provider} did not execute any tools. Conversation log saved at ${sessionDir}`
          );
          expect(toolExecutions.length).toBeGreaterThan(0);
          return;
        }

        const annotateExecutions = toolExecutions.filter(
          exec => exec.toolName === 'p1_file_annotate'
        );
        if (annotateExecutions.length < 2) {
          console.log(
            `❌ Expected two p1_file_annotate executions but found ${annotateExecutions.length}. Tool log:\n${toolExecutions
              .map(exec => ` - ${exec.toolName} (status=${exec.status})`)
              .join('\n')}`
          );
        }
        expect(annotateExecutions.length).toBeGreaterThanOrEqual(2);

        const imageExecution = annotateExecutions.find(
          exec => exec.arguments?.assetPath === imageAssetPath
        );
        expect(imageExecution).toBeTruthy();
        if (!imageExecution) {
          return;
        }
        expect(Array.isArray(imageExecution.arguments?.imageAnnotations)).toBe(true);
        expect(imageExecution.arguments?.imageAnnotations?.length ?? 0).toBeGreaterThanOrEqual(2);
        const imageMeta = imageExecution.result?._meta || {};
        const imageAnnotations = imageMeta.imageAnnotations as any[];
        expect(Array.isArray(imageAnnotations)).toBe(true);
        expect(imageAnnotations.length).toBeGreaterThan(0);
        expect(typeof imageMeta.annotatedAssetPath).toBe('string');
        expect(imageMeta.streams?.image).toBeTruthy();

        const annotationSummaries = imageAnnotations.map(annotation =>
          summarizeAnnotation(annotation, imageMeta)
        );
        for (const target of IMAGE_VALIDATION_TARGETS) {
          const matched = imageAnnotations.some(annotation =>
            annotationMatchesTarget(annotation, target, imageMeta)
          );
          if (!matched) {
            console.log(
              `❌ No annotation matched target "${target.keyword}". Received annotations:\n${annotationSummaries
                .map(summary => ` - ${summary}`)
                .join('\n')}`
            );
          }
          expect(matched).toBe(true);
        }

        const textExecution = annotateExecutions.find(
          exec => exec.arguments?.assetPath === textAssetPath
        );
        expect(textExecution).toBeTruthy();
        if (!textExecution) {
          return;
        }
        expect(Array.isArray(textExecution.arguments?.textSpans)).toBe(true);
        expect(textExecution.arguments?.textSpans?.length ?? 0).toBeGreaterThan(0);
        const textMeta = textExecution.result?._meta || {};
        const textSpans = textMeta.textSpans as any[];
        expect(Array.isArray(textSpans)).toBe(true);
        expect(textSpans.length).toBeGreaterThan(0);
        expect(textMeta.streams?.text).toBeTruthy();

        const lineSpanMatched = textSpans.some(span =>
          textSpanMatchesLineTarget(span, TEXT_VALIDATION.lineSpan)
        );
        const snippetSpanMatched = textSpans.some(span =>
          textSpanMatchesSnippetTarget(span, TEXT_VALIDATION.snippetSpan)
        );

        if (!lineSpanMatched || !snippetSpanMatched) {
          console.log(
            `⚠️ Text spans for ${provider} did not meet expectations:\n${textSpans
              .map(
                span =>
                  ` - ${span.label ?? 'unknown'} lines ${span.startLine ?? '?'}-${
                    span.endLine ?? '?'
                  } snippet=${JSON.stringify(span.snippet ?? '')} color=${span.color ?? 'n/a'}`
              )
              .join('\n')}`
          );
        }

        expect(lineSpanMatched).toBe(true);
        expect(snippetSpanMatched).toBe(true);
      },
      TEST_TIMEOUT_MS
    );
  }
});

type ChatAttachment = {
  path: string;
  label?: string;
  mimeType?: string;
};

async function createChatSession(
  agentId: string,
  sessionId: string,
  initialText: string,
  attachments?: ChatAttachment[]
): Promise<string> {
  const payload: Record<string, any> = {
    initial_text: initialText,
    enable_agent_mode: true,
    hidden: true,
    session_id: sessionId,
    __userInitiated: true,
  };

  if (attachments && attachments.length > 0) {
    payload.attachments = attachments;
  }

  const result = await executeToolAPI(agentId, 'p1_system_create_chat', {
    ...payload,
  });

  if (!result.success) {
    const details = result.error || result.response || 'unknown error';
    throw new Error(`Failed to create chat: ${details}`);
  }

  const returnedSessionId =
    result.rawResult?._meta?.sessionId ||
    result.rawResult?._meta?.session_id ||
    result.sessionId ||
    null;

  if (!returnedSessionId && !sessionId) {
    throw new Error('create_chat did not return a sessionId');
  }

  return returnedSessionId ?? sessionId;
}

type ToolApiResult = {
  success: boolean;
  response: string;
  error?: string;
  rawResult?: any;
  sessionId?: string;
};

async function executeToolAPI(
  agentId: string,
  toolName: string,
  args: Record<string, any>,
  meta?: Record<string, any>
): Promise<ToolApiResult> {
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
  if (payload.error) {
    return {
      success: false,
      response: '',
      error: payload.error.message || JSON.stringify(payload.error),
      rawResult: payload,
    };
  }

  const callResult = payload.result ?? payload;
  const content = callResult?.content ?? callResult?.result?.content;
  let text = '';
  if (Array.isArray(content)) {
    text = content
      .filter((entry: any) => entry?.type === 'text' && typeof entry.text === 'string')
      .map((entry: any) => entry.text as string)
      .join('\n');
  } else if (typeof content === 'string') {
    text = content;
  } else {
    text = JSON.stringify(callResult);
  }

  const isError = callResult?.isError === true;

  return {
    success: !isError,
    response: text,
    error: isError ? text : undefined,
    rawResult: callResult,
    sessionId:
      callResult?._meta?.sessionId ||
      callResult?._meta?.session_id ||
      callResult?.sessionId ||
      callResult?.session_id,
  };
}
