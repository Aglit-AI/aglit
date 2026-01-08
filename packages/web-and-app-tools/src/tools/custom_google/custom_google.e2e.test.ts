/// <reference types="jest" />
/**
 * E2E tests for the Google action tool.
 *
 * Prerequisites:
 *   - Dev server running locally (pnpm run dev)
 *
 * Run with:
 *   pnpm exec jest --config packages/desktop-app/api/jest.integration.config.js packages/web-and-app-tools/src/tools/custom_google/custom_google.e2e.test.ts --runInBand
 */

import fs from 'node:fs';
import path from 'node:path';
import type { GoogleToolOutput } from '../../generated/action-tool-types';
import { TestHarness } from '../../../../desktop-app/api/src/testing/tool-test-harness';

const TOOL_ID = 'custom_google';
const TEST_AGENT_ID = 'test-google-tool';
const TEST_TIMEOUT_MS = 180000;

const readJsonFromOutput = (text: string): GoogleToolOutput => {
  const stack: number[] = [];
  let lastParsed: GoogleToolOutput | null = null;

  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (char === '{') {
      stack.push(i);
    } else if (char === '}' && stack.length > 0) {
      const start = stack.pop();
      if (start === undefined) continue;
      const candidate = text.slice(start, i + 1);
      try {
        lastParsed = JSON.parse(candidate) as GoogleToolOutput;
      } catch {
        // Keep scanning for a valid JSON payload.
      }
    }
  }

  if (!lastParsed) {
    const preview = text.length > 400 ? `${text.slice(0, 400)}...` : text;
    throw new Error(`No JSON payload found in response: ${preview}`);
  }

  return lastParsed;
};

const listFilesRecursive = (root: string, current = ''): string[] => {
  const dir = path.join(root, current);
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const files: string[] = [];

  for (const entry of entries) {
    const next = path.join(current, entry.name);
    if (entry.isDirectory()) {
      files.push(...listFilesRecursive(root, next));
    } else {
      files.push(next);
    }
  }

  return files;
};

const installTool = async (harness: TestHarness) => {
  await harness.deleteCustomTool(TOOL_ID);

  const metadataPath = path.join(__dirname, 'metadata.json');
  const metadata = JSON.parse(fs.readFileSync(metadataPath, 'utf-8'));

  const toolPayload = {
    tool: {
      ...metadata,
      id: TOOL_ID,
    },
  };

  await harness.createCustomTool(toolPayload);

  const mainTs = fs.readFileSync(path.join(__dirname, 'main.ts'), 'utf-8');
  await harness.writeToolFile({
    toolId: TOOL_ID,
    filePath: 'main.ts',
    content: mainTs,
    makeExecutable: false,
  });

  const mainJsPath = path.join(__dirname, 'main.js');
  if (fs.existsSync(mainJsPath)) {
    const mainJs = fs.readFileSync(mainJsPath, 'utf-8');
    await harness.writeToolFile({
      toolId: TOOL_ID,
      filePath: 'main.js',
      content: mainJs,
      makeExecutable: true,
    });
  }

  await harness.writeToolFile({
    toolId: TOOL_ID,
    filePath: 'metadata.json',
    content: JSON.stringify(metadata, null, 2),
  });

  const sharedRoot = path.join(__dirname, 'shared');
  const sharedFiles = listFilesRecursive(sharedRoot);
  for (const file of sharedFiles) {
    const content = fs.readFileSync(path.join(sharedRoot, file), 'utf-8');
    await harness.writeToolFile({
      toolId: TOOL_ID,
      filePath: path.join('shared', file).replace(/\\/g, '/'),
      content,
    });
  }
};

describe('Google action tool E2E', () => {
  let harness: TestHarness;
  let serverAvailable = false;
  let agentId: string | null = null;

  beforeAll(async () => {
    jest.setTimeout(TEST_TIMEOUT_MS);
    harness = new TestHarness();
    serverAvailable = await harness.ensureServerAvailable();
    if (!serverAvailable) {
      console.log('⚠️ Server not available - tests will be skipped (run pnpm run dev)');
      return;
    }

    await installTool(harness);

    const agent = await harness.createTestAgent({
      id: TEST_AGENT_ID,
      name: 'Test Google Tool',
      shortDescription: 'Test agent for Google action tool',
      provider: 'claude',
      toolIds: ['p1_browser', 'p1_desktop', TOOL_ID],
      systemPrompt: 'You are a test agent.',
    });
    agentId = agent.id;
  }, 30000);

  afterAll(async () => {
    if (harness) {
      await harness.cleanup();
    }
  });

  it(
    'opens Google home',
    async () => {
      if (!serverAvailable || !agentId) return;
      const result = await harness.executeCustomTool(
        TOOL_ID,
        { action: 'open', returnView: false },
        agentId
      );
      expect(result.success).toBe(true);
      const payload = readJsonFromOutput(result.response);
      expect(payload.success).toBe(true);
      expect(payload.action).toBe('open');
      expect(payload.windowId).toBeTruthy();
    },
    TEST_TIMEOUT_MS
  );

  it(
    'runs a web search',
    async () => {
      if (!serverAvailable || !agentId) return;
      const result = await harness.executeCustomTool(
        TOOL_ID,
        { action: 'search', query: 'openai research', returnView: false },
        agentId
      );
      expect(result.success).toBe(true);
      const payload = readJsonFromOutput(result.response);
      expect(payload.success).toBe(true);
      expect(payload.action).toBe('search');
      expect(payload.url).toContain('google.com');
      const results = payload.results || [];
      if (results.length === 0) {
        expect(payload.url).toContain('q=');
      } else {
        expect(results[0].title).toBeTruthy();
        expect(results[0].url).toBeTruthy();
      }
    },
    TEST_TIMEOUT_MS
  );

  it(
    'runs an image search',
    async () => {
      if (!serverAvailable || !agentId) return;
      const result = await harness.executeCustomTool(
        TOOL_ID,
        { action: 'search_images', query: 'espresso machine', returnView: false },
        agentId
      );
      expect(result.success).toBe(true);
      const payload = readJsonFromOutput(result.response);
      expect(payload.success).toBe(true);
      expect(payload.action).toBe('search_images');
      expect(payload.url).toContain('google.com');
      const images = payload.images || [];
      if (images.length === 0) {
        expect(payload.url).toContain('q=');
      } else {
        expect(images[0].imageUrl).toBeTruthy();
      }
    },
    TEST_TIMEOUT_MS
  );

  it(
    'runs a shopping search',
    async () => {
      if (!serverAvailable || !agentId) return;
      const result = await harness.executeCustomTool(
        TOOL_ID,
        { action: 'search_shop', query: 'wireless headphones', returnView: false },
        agentId
      );
      expect(result.success).toBe(true);
      const payload = readJsonFromOutput(result.response);
      expect(payload.success).toBe(true);
      expect(payload.action).toBe('search_shop');
      expect(payload.url).toContain('google.com');
      const products = payload.products || [];
      if (products.length === 0) {
        expect(payload.url).toContain('q=');
      } else {
        expect(products[0].title || products[0].url).toBeTruthy();
      }
    },
    TEST_TIMEOUT_MS
  );

  it(
    'runs a news search',
    async () => {
      if (!serverAvailable || !agentId) return;
      const result = await harness.executeCustomTool(
        TOOL_ID,
        { action: 'search_news', query: 'ai regulation', returnView: false },
        agentId
      );
      expect(result.success).toBe(true);
      const payload = readJsonFromOutput(result.response);
      expect(payload.success).toBe(true);
      expect(payload.action).toBe('search_news');
      expect(payload.url).toContain('google.com');
    },
    TEST_TIMEOUT_MS
  );

  it(
    'runs a video search',
    async () => {
      if (!serverAvailable || !agentId) return;
      const result = await harness.executeCustomTool(
        TOOL_ID,
        { action: 'search_videos', query: 'robotics demo', returnView: false },
        agentId
      );
      expect(result.success).toBe(true);
      const payload = readJsonFromOutput(result.response);
      expect(payload.success).toBe(true);
      expect(payload.action).toBe('search_videos');
      expect(payload.url).toContain('google.com');
    },
    TEST_TIMEOUT_MS
  );
});
