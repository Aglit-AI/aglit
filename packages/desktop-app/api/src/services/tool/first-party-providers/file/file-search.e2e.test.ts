/**
 * E2E tests for file search (p1_file action=search).
 *
 * Prerequisites:
 *   - Dev server running locally (pnpm run dev)
 *
 * Run with:
 *   pnpm exec jest --config packages/desktop-app/jest.e2e.config.js \
 *     packages/desktop-app/api/src/services/tool/first-party-providers/file/file-search.e2e.test.ts --runInBand
 */

import * as os from 'os';
import * as path from 'path';

import { TestHarness } from '@aglit-ai/testing';

const TEST_TIMEOUT_MS = 60000;
const TEST_AGENT_ID = 'test-file-search';

const normalizeOutput = (value: string): string => value.replace(/\\/g, '/').toLowerCase();

describe('File search (p1_file search) E2E', () => {
  let harness: TestHarness;
  let serverAvailable = false;
  let agentId: string | null = null;

  beforeAll(async () => {
    jest.setTimeout(TEST_TIMEOUT_MS);
    harness = new TestHarness();
    try {
      serverAvailable = await harness.ensureServerAvailable();
    } catch (error: any) {
      serverAvailable = false;
      console.log('âš ï¸ Server not available - tests will be skipped (run pnpm run dev)');
      console.log(`   ${error?.message || error}`);
      return;
    }
    if (!serverAvailable) {
      console.log('âš ï¸ Server not available - tests will be skipped (run pnpm run dev)');
      return;
    }

    try {
      const agent = await harness.createTestAgent({
        id: TEST_AGENT_ID,
        name: 'File Search Test Agent',
        shortDescription: 'Test agent for file search tool',
        provider: 'claude',
        toolIds: ['p1_file'],
        systemPrompt: 'You are a test agent.',
      });
      agentId = agent.id;
    } catch (error: any) {
      console.log(`âš ï¸ Failed to create test agent: ${error?.message ?? error}`);
    }
  }, 30000);

  afterAll(async () => {
    if (harness) {
      await harness.cleanup();
    }
  });

  it(
    'finds content matches in a temp directory',
    async () => {
      if (!serverAvailable || !agentId) return;

      const sessionId = `file-search-${Date.now().toString(36)}`;
      const tempDir = os.tmpdir();
      const marker = `SEARCH_MARKER_${Date.now().toString(36)}`;
      const fileName = `aglit-search-${Date.now().toString(36)}.txt`;
      const filePath = path.join(tempDir, fileName);

      const writeResult = await harness.executeTool(
        'p1_file',
        {
          action: 'write',
          file_path: filePath,
          content: `alpha\n${marker}\nomega`,
          overwrite: true,
        },
        agentId,
        { sessionId }
      );

      if (!writeResult.success) {
        throw new Error(`Failed to write test file: ${writeResult.error || writeResult.response}`);
      }

      const searchResult = await harness.executeTool(
        'p1_file',
        {
          action: 'search',
          pattern: marker,
          path: tempDir,
          max_results: 10,
        },
        agentId,
        { sessionId }
      );

      expect(searchResult.success).toBe(true);
      const responseText = searchResult.response || '';
      const normalized = normalizeOutput(responseText);
      expect(normalized).toContain(normalizeOutput(fileName));

      await harness.executeTool(
        'p1_file',
        { action: 'delete', file_path: filePath },
        agentId,
        { sessionId }
      );
    },
    TEST_TIMEOUT_MS
  );

  it(
    'finds files by name using file_pattern',
    async () => {
      if (!serverAvailable || !agentId) return;

      const sessionId = `file-search-name-${Date.now().toString(36)}`;
      const tempDir = os.tmpdir();
      const fileName = `aglit-search-name-${Date.now().toString(36)}.txt`;
      const filePath = path.join(tempDir, fileName);

      const writeResult = await harness.executeTool(
        'p1_file',
        {
          action: 'write',
          file_path: filePath,
          content: 'file name search marker',
          overwrite: true,
        },
        agentId,
        { sessionId }
      );

      if (!writeResult.success) {
        throw new Error(`Failed to write test file: ${writeResult.error || writeResult.response}`);
      }

      const searchResult = await harness.executeTool(
        'p1_file',
        {
          action: 'search',
          file_pattern: fileName,
          path: tempDir,
          max_results: 10,
        },
        agentId,
        { sessionId }
      );

      expect(searchResult.success).toBe(true);
      const responseText = searchResult.response || '';
      const normalized = normalizeOutput(responseText);
      expect(normalized).toContain(normalizeOutput(fileName));

      await harness.executeTool(
        'p1_file',
        { action: 'delete', file_path: filePath },
        agentId,
        { sessionId }
      );
    },
    TEST_TIMEOUT_MS
  );
});
