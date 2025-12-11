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

const SERVER_PORT = process.env.SERVER_PORT || '49117';
const SERVER_URL = `http://localhost:${SERVER_PORT}`;
const PROVIDERS = ['gemini', 'claude', 'codex', 'qwen'] as const;
type Provider = (typeof PROVIDERS)[number];

const providerFilterEnv =
  process.env.FILE_ANNOTATE_PROVIDERS ||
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
      `⚠️ Unknown providers in FILE_ANNOTATE_PROVIDERS filter: ${unknown.join(', ')}`
    );
  }
  if (TARGET_PROVIDERS.length === 0) {
    throw new Error(
      `FILE_ANNOTATE_PROVIDERS filter (${providerFilterEnv}) excluded all supported providers (${PROVIDERS.join(', ')})`
    );
  }
  console.log(
    `🧪 File annotate test running with provider filter: ${TARGET_PROVIDERS.join(', ')}`
  );
}

const USER_DATA_ROOT =
  process.env.AGLIT_USER_DATA_PATH || path.join(os.homedir(), '.aglit-ai');

const BROKEN_ARM_IMAGE_URL =
  'https://upload.wikimedia.org/wikipedia/commons/e/e5/Communitive_midshaft_humeral_fracture_callus.jpg';
const TEXT_SNIPPET = ['cat', 'dog', 'cat'].join('\n');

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
  return ANNOTATE_TEST_TOOL_IDS.reduce((acc, toolId) => {
    acc[toolId] = { x_aglit_ai_requires_approval: false };
    return acc;
  }, {} as Record<string, { x_aglit_ai_requires_approval: boolean }>);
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
  return `session-assets://${encodeURIComponent(agentId)}/${encodeURIComponent(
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
        c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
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

function buildImageAnnotations() {
  return [
    {
      label: 'Upper Highlight',
      description: 'Top-left quadrant',
      color: '#f5b342',
      boundingBox: {
        topLeft: { x: 20, y: 20 },
        topRight: { x: 150, y: 20 },
        bottomRight: { x: 150, y: 120 },
        bottomLeft: { x: 20, y: 120 },
      },
    },
    {
      label: 'Lower Accent',
      description: 'Bottom-right quadrant',
      color: '#2fd8a7',
      boundingBox: {
        topLeft: { x: 200, y: 130 },
        topRight: { x: 320, y: 130 },
        bottomRight: { x: 320, y: 210 },
        bottomLeft: { x: 200, y: 210 },
      },
    },
  ];
}

function buildTextSpans() {
  return [
    {
      label: 'Invoice Lines',
      description: 'Order totals extracted from the report',
      startLine: 2,
      endLine: 3,
    },
    {
      label: 'Follow Up',
      snippet: 'needs follow-up with supplier',
      color: '#ff55aa',
    },
  ];
}

function generateSessionId(provider: Provider): string {
  const random = Math.random().toString(36).slice(2, 8);
  return `annotate-${provider}-${Date.now().toString(36)}-${random}`;
}

function buildAnnotationInstructions(
  imagePayload: Record<string, any>,
  textPayload: Record<string, any>
): string {
  return [
    'You are a QA specialist validating our file annotation tool. The required session assets already exist on disk at the session-assets URIs provided below.',
    'Call p1_file_annotate exactly twice using the JSON payloads below. Do not change the asset paths, labels, colors, or bounding boxes/snippets—just copy the payload directly when invoking the tool.',
    'After both tool calls complete, briefly summarize what you highlighted.',
    'Image annotation payload:',
    JSON.stringify(imagePayload, null, 2),
    'Text annotation payload:',
    JSON.stringify(textPayload, null, 2),
  ].join('\n\n');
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

describe('FileAnnotateTool E2E Tests', () => {
  let serverAvailable = false;
  let agentStatus: Map<Provider, boolean> = new Map();
  const createdSessionDirs: string[] = [];

  beforeAll(async () => {
    jest.setTimeout(120000);

    console.log(`🔍 Checking server at ${SERVER_URL}...`);
    serverAvailable = await checkServerHealth();
    if (!serverAvailable) {
      console.log('⚠️ Server not available - tests will be skipped (run pnpm run dev)');
      return;
    }

    agentStatus = await ensureTestAgents();
  }, 60000);

  afterAll(() => {
    for (const dir of createdSessionDirs) {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch (error) {
        console.warn(`⚠️ Failed to clean up ${dir}:`, error);
      }
    }
  });

  for (const provider of TARGET_PROVIDERS) {
    it(`should annotate image and text assets for ${provider.toUpperCase()}`, async () => {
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
      createdSessionDirs.push(sessionDir);

      console.log(`   Session initialized: ${sessionId}`);
      console.log(`   Preparing reference assets for ${provider}...`);
      const imageData = await downloadBrokenArmImage();
      const imageAssetPath = ensureSessionAsset(agentId, sessionId, ['artifacts', 'annotate.png'], imageData);
      const textAssetPath = ensureSessionAsset(agentId, sessionId, ['notes', 'keywords.txt'], TEXT_SNIPPET);

      const imagePayload = {
        assetPath: imageAssetPath,
        imageAnnotations: buildImageAnnotations(),
      };
      const textPayload = {
        assetPath: textAssetPath,
        textSpans: buildTextSpans(),
      };
      const instructions = buildAnnotationInstructions(imagePayload, textPayload);

      console.log(`\n🧪 Testing ${provider.toUpperCase()} file annotations via ${agentId}...`);
      await createChatSession(agentId, sessionId, instructions);

      const { messages, toolExecutions } = await waitForChatCompletion(agentId, sessionId, 120000);

      if (!toolExecutions.length) {
        if (looksLikeProviderIssue(messages)) {
          console.log(`⚠️ ${provider} appears unavailable or misconfigured. Skipping assertions.`);
          return;
        }
        console.log(`❌ ${provider} did not execute any tools. Conversation log saved at ${sessionDir}`);
        expect(toolExecutions.length).toBeGreaterThan(0);
        return;
      }

      const annotateExecutions = toolExecutions.filter(exec => exec.toolName === 'p1_file_annotate');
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
      expect(imageExecution.arguments?.imageAnnotations).toEqual(imagePayload.imageAnnotations);
      const imageMeta = imageExecution.result?._meta || {};
      const imageAnnotations = imageMeta.imageAnnotations as any[];
      expect(Array.isArray(imageAnnotations)).toBe(true);
      expect(imageAnnotations.length).toBeGreaterThan(0);
      expect(typeof imageMeta.annotatedAssetPath).toBe('string');
      expect(imageMeta.streams?.image).toBeTruthy();

      const textExecution = annotateExecutions.find(
        exec => exec.arguments?.assetPath === textAssetPath
      );
      expect(textExecution).toBeTruthy();
      if (!textExecution) {
        return;
      }
      expect(textExecution.arguments?.textSpans).toEqual(textPayload.textSpans);
      const textMeta = textExecution.result?._meta || {};
      const textSpans = textMeta.textSpans as any[];
      expect(Array.isArray(textSpans)).toBe(true);
      expect(textSpans.length).toBeGreaterThan(0);
      expect(textSpans[0].startLine).toBeGreaterThan(0);
      expect(typeof textSpans[1].snippet).toBe('string');
      expect(textMeta.streams?.text).toBeTruthy();
    }, 120000);
  }
});

async function createChatSession(
  agentId: string,
  sessionId: string,
  initialText: string
): Promise<string> {
  const result = await executeToolAPI(agentId, 'p1_system_create_chat', {
    initial_text: initialText,
    enable_agent_mode: true,
    hidden: true,
    session_id: sessionId,
    __userInitiated: true,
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
