/// <reference types="jest" />
/**
 * memory-search-and-finalize.e2e.test.ts
 *
 * Validates:
 * 1) p1_system respond_to_user persists global/app/website memories
 * 2) p1_memory action=search returns matches across sources
 */

import { TestHarness, ToolExecutionResult } from '@aglit-ai/testing';

const TEST_TIMEOUT_MS = 120000;

const getToolResult = (result: ToolExecutionResult): any =>
  result.rawResult?._meta?.result ?? result.rawResult;

describe('Memory Search + Finalize (e2e)', () => {
  let harness: TestHarness;
  let serverAvailable = false;
  let testAgentId: string | null = null;

  beforeAll(async () => {
    harness = new TestHarness();
    try {
      serverAvailable = await harness.ensureServerAvailable({ timeoutMs: 15000, attempts: 2 });
    } catch (error: any) {
      serverAvailable = false;
      console.log('⚠️ Server not available - tests will be skipped (run pnpm run dev)');
      console.log(`   ${error?.message || error}`);
      return;
    }

    if (!serverAvailable) {
      return;
    }

    try {
      const created = await harness.createTestAgent({
        name: 'Memory Search E2E Agent',
        toolIds: ['p1_system', 'p1_memory', 'p1_agent'],
        hidden: true,
        memoryEnabled: true,
      });
      testAgentId = created.id;
    } catch (error: any) {
      console.log(`⚠️ Failed to create test agent: ${error?.message ?? error}`);
      testAgentId = null;
    }
  }, TEST_TIMEOUT_MS);

  afterAll(async () => {
    if (!harness || !serverAvailable) return;
    await harness.cleanup();
  });

  it(
    'persists memories from respond_to_user and retrieves them via p1_memory search',
    async () => {
      if (!serverAvailable || !testAgentId) {
        return;
      }

      const suffix = Date.now().toString(36);
      const queryToken = `phoenix-memory-${suffix}`;
      const sessionId = `memory-search-${suffix}`;
      const globalMemory = `Global note ${queryToken}: user prefers concise changelogs.`;
      const appMemory = `App note ${queryToken}: Finder default path should remain Downloads.`;
      const websiteMemory = `Website note ${queryToken}: github labels triage-first policy.`;

      const finalize = await harness.executeTool(
        'p1_system',
        {
          action: 'respond_to_user',
          finalMessage: 'Saved memory updates.',
          memories: globalMemory,
          appSpecificMemories: [{ appId: 'com.apple.finder', memories: [{ content: appMemory }] }],
          websiteSpecificMemories: [
            { urlKey: 'github.com/aglit-ai', memories: [{ content: websiteMemory }] },
          ],
          followUpSuggestions: ['search memory'],
        },
        testAgentId,
        { sessionId, timeout: 30000 }
      );

      expect(finalize.success).toBe(true);

      const getGlobal = await harness.executeTool(
        'p1_agent',
        { action: 'get_memories', agentId: testAgentId },
        testAgentId,
        { timeout: 20000 }
      );
      expect(getGlobal.success).toBe(true);
      const globalPayload = getToolResult(getGlobal);
      expect((globalPayload?.memories?.text || '') as string).toContain(queryToken);

      const appGet = await harness.executeTool(
        'p1_memory',
        {
          action: 'get',
          type: 'app',
          agentId: testAgentId,
          appId: 'com.apple.finder',
        },
        testAgentId,
        { timeout: 20000 }
      );
      expect(appGet.success).toBe(true);
      const appPayload = getToolResult(appGet);
      const appMemories = Array.isArray(appPayload?.memories) ? appPayload.memories : [];
      expect(
        appMemories.some((entry: any) => String(entry?.content || '').includes(queryToken))
      ).toBe(true);

      const websiteGet = await harness.executeTool(
        'p1_memory',
        {
          action: 'get',
          type: 'website',
          agentId: testAgentId,
          domain: 'github.com/aglit-ai',
        },
        testAgentId,
        { timeout: 20000 }
      );
      expect(websiteGet.success).toBe(true);
      const websitePayload = getToolResult(websiteGet);
      const websiteMemories = Array.isArray(websitePayload?.memories)
        ? websitePayload.memories
        : [];
      expect(
        websiteMemories.some((entry: any) => String(entry?.content || '').includes(queryToken))
      ).toBe(true);

      const searchAll = await harness.executeTool(
        'p1_memory',
        {
          action: 'search',
          agentId: testAgentId,
          query: queryToken,
          type: 'all',
          includeSessions: false,
          limit: 20,
        },
        testAgentId,
        { timeout: 20000 }
      );
      expect(searchAll.success).toBe(true);

      const searchPayload = getToolResult(searchAll);
      const results = Array.isArray(searchPayload?.results) ? searchPayload.results : [];
      expect(results.length).toBeGreaterThanOrEqual(3);
      const sources = new Set(results.map((entry: any) => entry?.source));
      expect(sources.has('global')).toBe(true);
      expect(sources.has('app')).toBe(true);
      expect(sources.has('website')).toBe(true);
    },
    TEST_TIMEOUT_MS
  );
});
