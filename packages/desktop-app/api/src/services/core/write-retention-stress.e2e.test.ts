/// <reference types="jest" />
/**
 * Stress regression for write-retention guardrails.
 *
 * Verifies under repeated large terminal query responses:
 * - full tool response spill files are retained within cap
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
const FULL_RESPONSE_MAX_FILES = 200;
const FULL_RESPONSE_MAX_TOTAL_BYTES = 50 * 1024 * 1024;
const TERMINAL_SWEEP_WAIT_MS = 4000;
const FULL_RESPONSE_SWEEP_WAIT_MS = Number(
  process.env.AGLIT_RETENTION_STRESS_SWEEP_WAIT_MS ?? 65000
);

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

async function waitForFullResponseBounds(fullResponseDir: string): Promise<{
  fileCount: number;
  totalBytes: number;
}> {
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    let fileCount = 0;
    let totalBytes = 0;
    try {
      const entries = await fs.promises.readdir(fullResponseDir, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isFile()) continue;
        fileCount += 1;
        const stats = await fs.promises.stat(path.join(fullResponseDir, entry.name));
        totalBytes += stats.size;
      }
    } catch (error: any) {
      if (error?.code === 'ENOENT') {
        return { fileCount: 0, totalBytes: 0 };
      }
      throw error;
    }

    if (fileCount <= FULL_RESPONSE_MAX_FILES && totalBytes <= FULL_RESPONSE_MAX_TOTAL_BYTES) {
      return { fileCount, totalBytes };
    }
    await sleep(1000);
  }

  let finalCount = 0;
  let finalBytes = 0;
  const entries = await fs.promises.readdir(fullResponseDir, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    finalCount += 1;
    const stats = await fs.promises.stat(path.join(fullResponseDir, entry.name));
    finalBytes += stats.size;
  }
  return { fileCount: finalCount, totalBytes: finalBytes };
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
    'keeps full-response and terminal-asset growth bounded',
    async () => {
      if (!serverAvailable || !testAgentId) {
        return;
      }

      const fileSessionId = `retention-file-${Date.now().toString(36)}`;
      const fileSessionBasePath = getSessionBasePath(testAgentId, fileSessionId);
      const fullResponseDir = path.join(fileSessionBasePath, 'tool-use', 'full-response');
      let sawTruncation = false;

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

        const meta = (result.rawResult?._meta ?? {}) as Record<string, unknown>;
        if (meta.x_aglit_ai_tool_response_truncated === true) {
          sawTruncation = true;
        }

        if ((i + 1) % 25 === 0) {
          console.log(
            `[WriteRetention] file-view iteration=${i + 1}/${FILE_VIEW_ITERATIONS} truncationSeen=${sawTruncation}`
          );
        }
      }

      expect(sawTruncation).toBe(true);

      // Full-response retention sweep is throttled to once per minute.
      // Wait past the sweep interval, then perform one more truncated write
      // to trigger pruning before asserting file-count bounds.
      await sleep(FULL_RESPONSE_SWEEP_WAIT_MS);
      const triggerResult = await harness.executeTool(
        'p1_file',
        {
          action: 'view',
          file_path: largeFixturePath,
        },
        testAgentId,
        {
          sessionId: fileSessionId,
          timeout: 60000,
          reason: 'Retention stress sweep trigger write',
        }
      );
      if (isToolError(triggerResult)) {
        throw new Error(
          `Retention sweep trigger write failed: ${triggerResult.error || triggerResult.response || 'unknown'}`
        );
      }

      const fullResponseStats = await waitForFullResponseBounds(fullResponseDir);
      console.log(
        `[WriteRetention] full-response files=${fullResponseStats.fileCount} totalBytes=${fullResponseStats.totalBytes}`
      );
      expect(fullResponseStats.fileCount).toBeLessThanOrEqual(FULL_RESPONSE_MAX_FILES);
      expect(fullResponseStats.totalBytes).toBeLessThanOrEqual(FULL_RESPONSE_MAX_TOTAL_BYTES);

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
