/// <reference types="jest" />
/**
 * Stress regression for write-retention guardrails.
 *
 * Verifies under repeated large terminal query responses:
 * - direct SDK tool calls do not spill truncated full-response artifacts
 * - terminal assets no longer explode into timestamped files
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { TestHarness, ToolExecutionResult } from '@aglit-ai/testing';

const SHOULD_RUN = process.env.RUN_RETENTION_STRESS_E2E === 'true';
const describeRetention = SHOULD_RUN ? describe : describe.skip;

const TEST_TIMEOUT_MS = Number(process.env.AGLIT_RETENTION_STRESS_TIMEOUT_MS ?? 20 * 60 * 1000);
const FILE_VIEW_ITERATIONS = Number(process.env.AGLIT_RETENTION_STRESS_FILE_ITERATIONS ?? 220);
const TERMINAL_ITERATIONS = Number(process.env.AGLIT_RETENTION_STRESS_TERMINAL_ITERATIONS ?? 80);
const TERMINAL_COMMAND = process.env.AGLIT_RETENTION_STRESS_COMMAND ?? 'git ls-files';
const TERMINAL_SWEEP_WAIT_MS = 4000;

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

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

function getSessionBasePath(agentId: string, sessionId: string): string {
  return path.join(getUserDataPath(), 'agents', agentId, 'sessions', sessionId);
}

describeRetention('Write retention stress E2E', () => {
  let harness: TestHarness;
  let serverAvailable = false;
  let testAgentId = '';
  const largeFixturePath = path.join(
    os.tmpdir(),
    `aglit-retention-stress-${Date.now().toString(36)}.txt`
  );

  beforeAll(async () => {
    jest.setTimeout(TEST_TIMEOUT_MS);
    harness = new TestHarness();
    try {
      serverAvailable = await harness.ensureServerAvailable({ timeoutMs: 15000, attempts: 2 });
    } catch (error: any) {
      serverAvailable = false;
      console.log('⚠️ Server not available - retention stress will be skipped.');
      console.log(`   ${error?.message || error}`);
      return;
    }

    if (!serverAvailable) {
      return;
    }

    const agent = await harness.createTestAgent({
      id: `retention-stress-agent-${Date.now().toString(36)}`,
      name: 'Retention Stress Test Agent',
      shortDescription: 'Validates bounded write behavior under stress',
      provider: 'claude',
      toolIds: ['p1_terminal', 'p1_file'],
      systemPrompt: 'You are a test agent for retention stress verification.',
      hidden: true,
    });
    testAgentId = agent.id;

    const largeContent = Array.from(
      { length: 12000 },
      (_, i) => `line-${i} ${'X'.repeat(40)}`
    ).join('\n');
    await fs.promises.writeFile(largeFixturePath, largeContent, 'utf-8');
  }, TEST_TIMEOUT_MS);

  afterAll(async () => {
    try {
      await fs.promises.unlink(largeFixturePath);
    } catch {
      // Ignore cleanup failures for temp fixture file.
    }
    if (!harness || !serverAvailable) return;
    await harness.cleanup();
  });

  it(
    'does not spill full-response artifacts for direct SDK calls and keeps terminal-asset growth bounded',
    async () => {
      if (!serverAvailable || !testAgentId) {
        return;
      }

      const fileSessionId = `retention-file-${Date.now().toString(36)}`;
      const fileSessionBasePath = getSessionBasePath(testAgentId, fileSessionId);
      const fullResponseDir = path.join(fileSessionBasePath, 'tool-use', 'full-response');

      for (let i = 0; i < FILE_VIEW_ITERATIONS; i += 1) {
        const result = await harness.executeTool(
          'p1_file',
          {
            action: 'view',
            file_path: largeFixturePath,
          },
          testAgentId,
          {
            sessionId: fileSessionId,
            timeout: 60000,
            reason: `Retention stress file-view iteration ${i + 1}`,
          }
        );

        if (isToolError(result)) {
          throw new Error(
            `Retention stress file-view iteration ${i + 1} failed: ${result.error || result.response || 'unknown'}`
          );
        }

        if ((i + 1) % 25 === 0) {
          console.log(`[WriteRetention] file-view iteration=${i + 1}/${FILE_VIEW_ITERATIONS}`);
        }
      }

      expect(fs.existsSync(fullResponseDir)).toBe(false);

      const terminalSessionId = `retention-terminal-${Date.now().toString(36)}`;
      const terminalSessionBasePath = getSessionBasePath(testAgentId, terminalSessionId);
      const terminalAssetsDir = path.join(terminalSessionBasePath, 'terminal-assets');
      let streamId = '';

      for (let i = 0; i < TERMINAL_ITERATIONS; i += 1) {
        const result = await harness.executeTool(
          'p1_terminal',
          {
            action: 'query',
            command: TERMINAL_COMMAND,
          },
          testAgentId,
          {
            sessionId: terminalSessionId,
            timeout: 60000,
            reason: `Retention stress terminal iteration ${i + 1}`,
          }
        );
        if (isToolError(result)) {
          throw new Error(
            `Retention stress terminal iteration ${i + 1} failed: ${result.error || result.response || 'unknown'}`
          );
        }
        const meta = (result.rawResult?._meta ?? {}) as Record<string, unknown>;
        if (!streamId && typeof meta.streamId === 'string' && meta.streamId.trim().length > 0) {
          streamId = meta.streamId.trim();
        }
      }

      await sleep(TERMINAL_SWEEP_WAIT_MS);

      let terminalFiles: string[] = [];
      try {
        terminalFiles = await fs.promises.readdir(terminalAssetsDir);
      } catch (error: any) {
        if (error?.code !== 'ENOENT') {
          throw error;
        }
      }

      const timestamped = terminalFiles.filter(name => /-\d+\.ansi$/.test(name));
      console.log(
        `[WriteRetention] terminal-assets total=${terminalFiles.length} timestamped=${timestamped.length} streamId=${streamId || 'n/a'}`
      );
      expect(timestamped.length).toBe(0);

      if (streamId) {
        expect(terminalFiles).toContain(`${streamId}.ansi`);
      }
    },
    TEST_TIMEOUT_MS
  );
});
