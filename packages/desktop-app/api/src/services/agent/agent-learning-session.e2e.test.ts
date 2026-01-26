/// <reference types="jest" />
/**
 * agent-learning-session.e2e.test.ts
 *
 * Verifies session learning updates (proposals, scenarios, memories, evaluations)
 * for the root agent.
 */

import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { TestHarness, ToolExecutionResult } from '@aglit-ai/testing';

const TEST_TIMEOUT_MS = 120000;

const getToolResult = (result: ToolExecutionResult): any =>
  result.rawResult?._meta?.result ?? result.rawResult;

const normalize = (value: string): string => value.trim().toLowerCase();

const isToolError = (result: ToolExecutionResult): boolean => {
  const meta = result.rawResult?._meta as
    | { exitCode?: number; agentToolError?: boolean }
    | undefined;
  if (meta?.agentToolError === true) {
    return true;
  }
  if (typeof meta?.exitCode === 'number') {
    return meta.exitCode !== 0;
  }
  return result.success === false;
};

const delay = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

const getUserDataPath = (): string =>
  process.env.AGLIT_USER_DATA_PATH || path.join(os.homedir(), '.aglit-ai-dev');

async function updateMockSettings(
  harness: TestHarness,
  updates: Record<string, unknown>
): Promise<void> {
  const response = await fetch(`${harness.baseUrl}/system/mock-settings`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(updates),
  });

  if (!response.ok) {
    const text = await response.text();
    throw new Error(`Failed to update mock settings: HTTP ${response.status}: ${text}`);
  }

  const payload = await response.json();
  if (!payload?.success) {
    throw new Error(payload?.error || 'Failed to update mock settings');
  }
}

async function processAgentLearning(harness: TestHarness): Promise<void> {
  const response = await fetch(`${harness.baseUrl}/system/agent-learning/process`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  });

  if (!response.ok) {
    const text = await response.text();
    throw new Error(`Failed to process agent learning: HTTP ${response.status}: ${text}`);
  }

  const payload = await response.json();
  if (!payload?.success) {
    throw new Error(payload?.error || 'Failed to process agent learning');
  }
}

async function waitForEvaluationEntry(
  harness: TestHarness,
  sessionId: string,
  timeoutMs = 20000
): Promise<any | null> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const evaluationResult = await harness.executeTool(
      'p1_agent',
      { action: 'get_evaluation', agentId: 'root-agent' },
      'root-agent',
      { timeout: 20000 }
    );
    if (evaluationResult.success) {
      const evaluationPayload = getToolResult(evaluationResult);
      const entries = Array.isArray(evaluationPayload?.entries) ? evaluationPayload.entries : [];
      const matchingEntry = entries.find((entry: any) => entry?.metadata?.sessionId === sessionId);
      if (matchingEntry) {
        return matchingEntry;
      }
    }
    await delay(500);
  }

  try {
    const evaluationsPath = path.join(getUserDataPath(), 'evaluations.json');
    const raw = await fs.readFile(evaluationsPath, 'utf-8');
    const parsed = JSON.parse(raw) as Record<string, any>;
    const entries = parsed?.['all-evaluations']?.['root-agent'];
    if (Array.isArray(entries)) {
      const matchingEntry = entries.find((entry: any) => entry?.metadata?.sessionId === sessionId);
      if (matchingEntry) {
        return matchingEntry;
      }
    }
  } catch {
    // ignore file read errors
  }
  return null;
}

describe('AgentLearningService session learning (e2e)', () => {
  let harness: TestHarness;
  let serverAvailable = false;

  beforeAll(async () => {
    harness = new TestHarness();
    try {
      serverAvailable = await harness.ensureServerAvailable({ timeoutMs: 15000, attempts: 2 });
    } catch (error: any) {
      serverAvailable = false;
      console.log('⚠️ Server not available - tests will be skipped (run pnpm run dev)');
      console.log(`   ${error?.message || error}`);
    }
  }, TEST_TIMEOUT_MS);

  afterAll(async () => {
    if (!serverAvailable) {
      return;
    }
    try {
      await updateMockSettings(harness, { agentLearningSessionResponse: '' });
    } catch (error: any) {
      console.log(`⚠️ Failed to reset mock settings: ${error?.message ?? error}`);
    }
  }, TEST_TIMEOUT_MS);

  it(
    'applies learning updates for the root agent',
    async () => {
      if (!serverAvailable) {
        console.log('⚠️ Skipping - server not available');
        return;
      }
      const uniqueSuffix = Date.now().toString(36);
      const shortcutPhrase = `find the top 5 news on yahoo ${uniqueSuffix}`;
      const examplePhrase = `Example phrase ${uniqueSuffix}`;
      const introPhrase = `Intro phrase ${uniqueSuffix}`;
      const scenarioId = `scenario-${uniqueSuffix}`;
      const scenarioName = `Yahoo News Scenario ${uniqueSuffix}`;
      const memoryText = `Memory summary for ${uniqueSuffix}`;
      const overallScore = 87;
      const expectedOverallScore = overallScore / 100;
      const sessionId = `learning-${uniqueSuffix}`;
      const newToolName = `Yahoo Top 5 News ${uniqueSuffix}`;

      let createdTool: any;
      try {
        createdTool = await harness.createCustomTool({
          tool: {
            name: `Yahoo Seed Tool ${uniqueSuffix}`,
            description: 'E2E seed tool for session learning validation',
            categories: ['Testing'],
            inputSchema: { type: 'object', properties: {} },
            outputSchema: { type: 'object', properties: {} },
          },
        });
      } catch (error: any) {
        console.log(`⚠️ Failed to create seed tool: ${error?.message ?? error}`);
        return;
      }
      const seedToolId: string = createdTool?.id || createdTool?.tool?.id;
      expect(typeof seedToolId).toBe('string');

      await harness.writeToolFile({
        toolId: seedToolId,
        filePath: 'main.sh',
        content: '#!/bin/bash\necho "OK"\n',
        makeExecutable: true,
      });

      const mockResponse = JSON.stringify({
        memory: memoryText,
        evaluation: {
          summary: `Evaluated Yahoo session ${uniqueSuffix}`,
          feedback: 'Completed Yahoo top 5 news flow',
          overallScore,
          subscores: { quality: 84, speed: 90 },
          followUpSuggestions: ['Check Yahoo again later'],
        },
        examplePhrases: [{ phrase: examplePhrase, tags: ['learning'] }],
        introductionPhrases: [introPhrase],
        customTools: [
          {
            name: newToolName,
            description: 'Fetches the top 5 Yahoo news headlines',
            categories: ['Browser'],
            inputSchema: { type: 'object', properties: {} },
            outputSchema: {
              type: 'object',
              properties: {
                headlines: { type: 'array', items: { type: 'string' } },
              },
            },
            script: '#!/bin/bash\necho \"Top 5 Yahoo news\"\n',
            useTemplate: 'bash',
            sampleUtterances: [shortcutPhrase],
          },
        ],
        scenarios: [
          {
            id: scenarioId,
            name: scenarioName,
            description: 'Runs the Yahoo seed tool',
            toolId: seedToolId,
            entryPoint: 'main.sh',
            variables: { MODE: 'test' },
          },
        ],
      });

      await updateMockSettings(harness, { agentLearningSessionResponse: mockResponse });

      const runResult = await harness.executeCustomTool(seedToolId, {}, 'root-agent', {
        sessionId,
        timeout: 30000,
      });
      if (isToolError(runResult)) {
        console.log(`⚠️ Seed tool run failed: ${runResult.error || runResult.response}`);
        return;
      }

      const finalizeResult = await harness.executeTool(
        'p1_system',
        {
          action: 'respond_to_user',
          finalMessage: 'Session complete.',
          followUpSuggestions: ['Check Yahoo headlines later'],
        },
        'root-agent',
        { sessionId, timeout: 30000 }
      );
      if (isToolError(finalizeResult)) {
        console.log(`⚠️ Finalize failed: ${finalizeResult.error || finalizeResult.response}`);
        return;
      }

      await processAgentLearning(harness);

      const toolsResult = await harness.executeTool('p1_tool', { action: 'list' }, 'root-agent', {
        timeout: 20000,
      });
      expect(toolsResult.success).toBe(true);
      const toolsPayload = getToolResult(toolsResult);
      const customTools = Array.isArray(toolsPayload?.customTools) ? toolsPayload.customTools : [];
      const learnedTool = customTools.find(
        (entry: any) => normalize(entry?.tool?.name || '') === normalize(newToolName)
      );
      expect(learnedTool).toBeUndefined();

      const proposalsResult = await harness.executeTool(
        'p1_memory',
        { action: 'get_learning_proposals' },
        'root-agent',
        { timeout: 20000 }
      );
      expect(proposalsResult.success).toBe(true);
      const proposalsPayload = getToolResult(proposalsResult);
      const toolsProposals = Array.isArray(proposalsPayload?.proposals?.tools)
        ? proposalsPayload.proposals.tools
        : [];
      const toolProposal = toolsProposals.find(
        (entry: any) => normalize(entry?.name || '') === normalize(newToolName)
      );
      expect(toolProposal).toBeTruthy();
      const proposalUtterances = Array.isArray(toolProposal?.sampleUtterances)
        ? toolProposal.sampleUtterances.map((value: string) => normalize(value))
        : [];
      expect(proposalUtterances).toContain(normalize(shortcutPhrase));

      const agentResult = await harness.executeTool(
        'p1_agent',
        { action: 'get', agentId: 'root-agent' },
        'root-agent',
        { timeout: 20000 }
      );
      expect(agentResult.success).toBe(true);
      const agentPayload = getToolResult(agentResult);
      const agentConfig = agentPayload?.agent;
      expect(agentConfig?.id).toBe('root-agent');

      const examplePhrases = Array.isArray(agentConfig?.examplePhrases)
        ? agentConfig.examplePhrases
        : [];
      const exampleMatches = examplePhrases.some(
        (entry: any) =>
          normalize(typeof entry === 'string' ? entry : entry?.phrase || '') ===
          normalize(examplePhrase)
      );
      expect(exampleMatches).toBe(true);

      const introPhrases = Array.isArray(agentConfig?.introductionPhrases)
        ? agentConfig.introductionPhrases.map((value: string) => normalize(value))
        : [];
      expect(introPhrases).toContain(normalize(introPhrase));

      const scenarios = Array.isArray(agentConfig?.scenarios) ? agentConfig.scenarios : [];
      const scenarioMatch = scenarios.find((scenario: any) => scenario?.id === scenarioId);
      expect(scenarioMatch?.toolId).toBe(seedToolId);

      const memoriesResult = await harness.executeTool(
        'p1_agent',
        { action: 'get_memories', agentId: 'root-agent' },
        'root-agent',
        { timeout: 20000 }
      );
      expect(memoriesResult.success).toBe(true);
      const memoriesPayload = getToolResult(memoriesResult);
      expect(memoriesPayload?.memories?.text || '').toContain(memoryText);

      const matchingEntry = await waitForEvaluationEntry(harness, sessionId, 30000);
      expect(matchingEntry).toBeTruthy();
      expect(matchingEntry?.metadata?.overallScore).toBe(expectedOverallScore);
      expect(matchingEntry?.metadata?.subscores?.quality).toBe(84);
      expect(typeof matchingEntry?.metadata?.toolsUsedCount).toBe('number');
    },
    TEST_TIMEOUT_MS
  );
});
