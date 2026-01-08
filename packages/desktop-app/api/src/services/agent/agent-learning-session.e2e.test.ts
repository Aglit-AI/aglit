/// <reference types="jest" />
/**
 * agent-learning-session.e2e.test.ts
 *
 * Verifies session learning updates (shortcuts, scenarios, memories, evaluations)
 * for the root agent.
 */

import { TestHarness, ToolExecutionResult } from '../../testing/tool-test-harness';

const TEST_TIMEOUT_MS = 120000;

const getToolResult = (result: ToolExecutionResult): any =>
  result.rawResult?._meta?.result ?? result.rawResult;

const normalize = (value: string): string => value.trim().toLowerCase();

const isToolError = (result: ToolExecutionResult): boolean => {
  const meta = result.rawResult?._meta as { exitCode?: number; agentToolError?: boolean } | undefined;
  if (meta?.agentToolError === true) {
    return true;
  }
  if (typeof meta?.exitCode === 'number') {
    return meta.exitCode !== 0;
  }
  return result.success === false;
};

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

describe('AgentLearningService session learning (e2e)', () => {
  let harness: TestHarness;
  let serverAvailable = false;

  beforeAll(async () => {
    harness = new TestHarness();
    serverAvailable = await harness.ensureServerAvailable();
    if (!serverAvailable) {
      throw new Error('Server not available. Start with "pnpm run dev".');
    }
  }, TEST_TIMEOUT_MS);

  afterAll(async () => {
    if (!serverAvailable) {
      return;
    }
    await updateMockSettings(harness, { agentLearningSessionResponse: '' });
  }, TEST_TIMEOUT_MS);

  it(
    'applies learning updates for the root agent',
    async () => {
      const uniqueSuffix = Date.now().toString(36);
      const sampleUtterance = `start local dev ${uniqueSuffix}`;
      const examplePhrase = `Example phrase ${uniqueSuffix}`;
      const introPhrase = `Intro phrase ${uniqueSuffix}`;
      const scenarioId = `scenario-${uniqueSuffix}`;
      const scenarioName = `Local Dev Scenario ${uniqueSuffix}`;
      const memoryText = `Memory summary for ${uniqueSuffix}`;
      const overallScore = 87;
      const expectedOverallScore = overallScore / 100;
      const sessionId = `learning-${uniqueSuffix}`;

      const createdTool = await harness.createCustomTool({
        tool: {
          name: `Learning Session Tool ${uniqueSuffix}`,
          description: 'E2E tool for session learning validation',
          categories: ['Testing'],
          inputSchema: { type: 'object', properties: {} },
          outputSchema: { type: 'object', properties: {} },
        },
      });
      const toolId: string = createdTool?.id || createdTool?.tool?.id;
      expect(typeof toolId).toBe('string');

      await harness.writeToolFile({
        toolId,
        filePath: 'main.sh',
        content: '#!/bin/bash\necho "OK"\n',
        makeExecutable: true,
      });

      const mockResponse = JSON.stringify({
        examplePhrases: [{ phrase: examplePhrase, tags: ['learning'] }],
        introductionPhrases: [introPhrase],
        shortcuts: [{ toolId, utterances: [sampleUtterance] }],
        scenarios: [
          {
            id: scenarioId,
            name: scenarioName,
            description: 'Runs the learning session tool',
            toolId,
            entryPoint: 'main.sh',
            variables: { MODE: 'test' },
          },
        ],
      });

      await updateMockSettings(harness, { agentLearningSessionResponse: mockResponse });

      const runResult = await harness.executeCustomTool(toolId, {}, 'root-agent', {
        sessionId,
        timeout: 30000,
      });
      expect(isToolError(runResult)).toBe(false);

      const finalizeResult = await harness.executeTool(
        'p1_system',
        {
          action: 'finalize',
          finalMessage: 'Session complete.',
          summary: 'Ran learning session tool.',
          feedback: 'All good.',
          overallScore,
          subscores: { quality: 84, speed: 90 },
          memories: memoryText,
          followUpSuggestions: ['Review shortcuts'],
          bugs: [],
        },
        'root-agent',
        { sessionId, timeout: 30000 }
      );
      expect(isToolError(finalizeResult)).toBe(false);

      await processAgentLearning(harness);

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

      const toolContext = agentConfig?.toolIdToAgentSpecificToolContext?.[toolId];
      const sampleUtterances = Array.isArray(toolContext?.sampleUtterances)
        ? toolContext.sampleUtterances.map((value: string) => normalize(value))
        : [];
      expect(sampleUtterances).toContain(normalize(sampleUtterance));

      const examplePhrases = Array.isArray(agentConfig?.examplePhrases)
        ? agentConfig.examplePhrases
        : [];
      const exampleMatches = examplePhrases.some((entry: any) =>
        normalize(typeof entry === 'string' ? entry : entry?.phrase || '') === normalize(examplePhrase)
      );
      expect(exampleMatches).toBe(true);

      const introPhrases = Array.isArray(agentConfig?.introductionPhrases)
        ? agentConfig.introductionPhrases.map((value: string) => normalize(value))
        : [];
      expect(introPhrases).toContain(normalize(introPhrase));

      const scenarios = Array.isArray(agentConfig?.scenarios) ? agentConfig.scenarios : [];
      const scenarioMatch = scenarios.find((scenario: any) => scenario?.id === scenarioId);
      expect(scenarioMatch?.toolId).toBe(toolId);

      const memoriesResult = await harness.executeTool(
        'p1_agent',
        { action: 'get_memories', agentId: 'root-agent' },
        'root-agent',
        { timeout: 20000 }
      );
      expect(memoriesResult.success).toBe(true);
      const memoriesPayload = getToolResult(memoriesResult);
      expect(memoriesPayload?.memories?.text || '').toContain(memoryText);

      const evaluationResult = await harness.executeTool(
        'p1_agent',
        { action: 'get_evaluation', agentId: 'root-agent' },
        'root-agent',
        { timeout: 20000 }
      );
      expect(evaluationResult.success).toBe(true);
      const evaluationPayload = getToolResult(evaluationResult);
      const entries = Array.isArray(evaluationPayload?.entries) ? evaluationPayload.entries : [];
      const matchingEntry = entries.find(
        (entry: any) => entry?.metadata?.sessionId === sessionId
      );
      expect(matchingEntry?.metadata?.overallScore).toBe(expectedOverallScore);
      expect(matchingEntry?.metadata?.subscores?.quality).toBe(84);
      expect(typeof matchingEntry?.metadata?.toolsUsedCount).toBe('number');
    },
    TEST_TIMEOUT_MS
  );
});
