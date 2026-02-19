/// <reference types="jest" />
/**
 * Regression test for learning recursion guard.
 *
 * Ensures tool failures from an agent whose ID is already in the
 * `agent-learning-*` namespace do not spawn nested learning agents.
 */

import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';

import { TestHarness, ToolExecutionResult } from '@aglit-ai/testing';

// Ensure harness creates hidden agents in local non-CI runs.
process.env.AGLIT_E2E_SHOW_DEBUG_CHATS = '0';
process.env.AGLIT_E2E_KEEP_DEBUG_CHATS = '0';

const TEST_TIMEOUT_MS = 90000;
const WAIT_FOR_ASYNC_MS = 4000;

const isToolError = (result: ToolExecutionResult): boolean => {
  const meta = result.rawResult?._meta as
    | {
        exitCode?: number;
        agentToolError?: boolean;
      }
    | undefined;
  if (meta?.agentToolError === true) {
    return true;
  }
  if (typeof meta?.exitCode === 'number') {
    return meta.exitCode !== 0;
  }
  return result.success === false;
};

function getUserDataPath(): string {
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', 'Aglit AI (Dev)');
  }
  if (process.platform === 'win32') {
    return path.join(
      process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'),
      'Aglit AI (Dev)'
    );
  }
  return path.join(os.homedir(), '.config', 'aglit-ai-dev');
}

async function listAgentDirsWithPrefix(prefix: string): Promise<string[]> {
  const agentsRoot = path.join(getUserDataPath(), 'agents');
  try {
    const entries = await fs.readdir(agentsRoot, { withFileTypes: true });
    return entries
      .filter(entry => entry.isDirectory() && entry.name.startsWith(prefix))
      .map(entry => entry.name)
      .sort();
  } catch (error: any) {
    if (error?.code === 'ENOENT') {
      return [];
    }
    throw error;
  }
}

describe('Agent learning recursion guard (e2e)', () => {
  let harness: TestHarness;
  let serverAvailable = false;
  let sourceAgentId = '';

  beforeAll(async () => {
    jest.setTimeout(TEST_TIMEOUT_MS);
    harness = new TestHarness();
    try {
      serverAvailable = await harness.ensureServerAvailable({ timeoutMs: 15000, attempts: 2 });
    } catch (error: any) {
      serverAvailable = false;
      console.log('⚠️ Server not available - recursion guard test will be skipped.');
      console.log(`   ${error?.message || error}`);
      return;
    }

    if (!serverAvailable) {
      return;
    }

    const sourceAgent = await harness.createTestAgent({
      id: `agent-learning-recursion-source-${Date.now().toString(36)}`,
      name: 'Agent Learning Recursion Source',
      shortDescription: 'Regression test source agent',
      provider: 'claude',
      toolIds: ['p1_terminal'],
      systemPrompt: 'You are a test agent.',
      hidden: true,
      memoryEnabled: true,
    });
    sourceAgentId = sourceAgent.id;
  }, TEST_TIMEOUT_MS);

  afterAll(async () => {
    if (!harness || !serverAvailable) return;
    await harness.cleanup();
  });

  it(
    'does not spawn nested learning agent on tool failure',
    async () => {
      if (!serverAvailable || !sourceAgentId) {
        return;
      }

      const nestedPrefix = `agent-learning-tool-fix-${sourceAgentId}-`;
      const before = await listAgentDirsWithPrefix(nestedPrefix);

      // Intentionally use a disallowed query command so the tool returns an error path.
      const result = await harness.executeTool(
        'p1_terminal',
        {
          action: 'query',
          command: 'node -e "console.log(123)"',
        },
        sourceAgentId,
        {
          sessionId: `recursion-guard-${Date.now().toString(36)}`,
          timeout: 30000,
          reason: 'Recursion guard regression test',
        }
      );

      expect(isToolError(result)).toBe(true);

      // handleToolFailure is async/fire-and-forget; give it time to run if it were to run.
      await new Promise(resolve => setTimeout(resolve, WAIT_FOR_ASYNC_MS));

      const after = await listAgentDirsWithPrefix(nestedPrefix);
      expect(after).toEqual(before);
    },
    TEST_TIMEOUT_MS
  );
});
