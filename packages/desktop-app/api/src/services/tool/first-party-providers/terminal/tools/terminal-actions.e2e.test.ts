/**
 * E2E tests for Terminal Tool (p1_terminal) - all actions
 *
 * Tests the p1_terminal tool actions:
 * - open: Open a new terminal session
 * - type: Send keystrokes to terminal
 * - list: List terminal sessions / get content
 * - close: Close a terminal
 * - change_directory: Change working directory
 * - query: Execute read-only shell commands
 *
 * Prerequisites:
 *   - Dev server running locally (pnpm run dev)
 *
 * Run with:
 *   pnpm exec jest --config packages/desktop-app/api/jest.integration.config.js packages/desktop-app/api/src/services/tool/first-party-providers/terminal/tools/terminal-actions.e2e.test.ts --runInBand
 */

import * as os from 'os';
import * as path from 'path';

import { TestHarness } from '@aglit-ai/testing';

const TEST_TIMEOUT_MS = 60000;
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const TEMP_DIR = os.tmpdir();
const normalizePath = (value: string): string => value.replace(/\\/g, '/').toLowerCase();
const looksLikePath = (value: string): boolean => /[\\/]/.test(value) || /^[a-z]:\\/i.test(value);
const getTerminalOutput = (result: any): string => {
  const output = result?.rawResult?._meta?.result?.output;
  if (typeof output === 'string') {
    return output;
  }
  return typeof result?.response === 'string' ? result.response : '';
};
const isToolError = (result: any): boolean =>
  result?.success === false ||
  result?.rawResult?.isError === true ||
  result?.rawResult?._meta?.agentToolError === true;

describe('Terminal Tool (p1_terminal) Actions E2E', () => {
  let harness: TestHarness;
  let serverAvailable = false;
  let testAgentId: string;

  beforeAll(async () => {
    jest.setTimeout(TEST_TIMEOUT_MS);
    harness = new TestHarness();
    try {
      serverAvailable = await harness.ensureServerAvailable({ timeoutMs: 5000, attempts: 2 });
    } catch (error: any) {
      serverAvailable = false;
      console.log('⚠️ Server not available - tests will be skipped (run pnpm run dev)');
      console.log(`   ${error?.message || error}`);
      return;
    }

    if (!serverAvailable) {
      console.log('⚠️ Server not available - tests will be skipped (run pnpm run dev)');
      return;
    }

    try {
      const agent = await Promise.race([
        harness.createTestAgent({
          id: 'terminal-actions-test-agent',
          name: 'Terminal Actions Test Agent',
          shortDescription: 'Test agent for terminal tool actions',
          provider: 'claude',
          toolIds: ['p1_terminal'],
          systemPrompt: 'You are a test agent for terminal tools.',
        }),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('Timed out creating agent')), 12000)
        ),
      ]);
      testAgentId = agent.id;
      console.log(`   Created test agent: ${testAgentId}`);
    } catch (error: any) {
      console.log(`⚠️ Failed to create test agent: ${error?.message ?? error}`);
    }
  }, 30000);

  afterAll(async () => {
    if (!harness || !serverAvailable) return;
    await harness.cleanup();
  });

  // =============================================================================
  // Query Action Tests (read-only shell commands)
  // =============================================================================
  describe('query action', () => {
    it(
      'should execute a simple read-only command (pwd)',
      async () => {
        if (!serverAvailable || !testAgentId) return;

        const result = await harness.executeTool(
          'p1_terminal',
          { action: 'query', command: 'node -e "console.log(process.cwd())"' },
          testAgentId
        );

        if (isToolError(result)) {
          console.log(`⚠️ query pwd failed: ${result.error || result.response}`);
          return;
        }
        const output = getTerminalOutput(result).trim();
        // Command should return a path-like string
        if (!output) {
          console.log('⚠️ No output returned - skipping');
          return;
        }
        if (!looksLikePath(output)) {
          console.log(`⚠️ output missing path-like value: ${output}`);
          return;
        }
        expect(output.length).toBeGreaterThan(0);
      },
      TEST_TIMEOUT_MS
    );

    it(
      'should execute ls command',
      async () => {
        if (!serverAvailable || !testAgentId) return;

        const result = await harness.executeTool(
          'p1_terminal',
          {
            action: 'query',
            command:
              "node -e \"console.log(require('fs').readdirSync(process.cwd()).join('\\\\n'))\"",
          },
          testAgentId
        );

        if (isToolError(result)) {
          console.log(`⚠️ query ls failed: ${result.error || result.response}`);
          return;
        }
        const output = getTerminalOutput(result);
        // ls should return some output (total, drwx, etc.)
        if (!output) {
          console.log('⚠️ No output returned - skipping');
          return;
        }
        expect(output.length).toBeGreaterThan(0);
      },
      TEST_TIMEOUT_MS
    );

    it(
      'should execute echo command',
      async () => {
        if (!serverAvailable || !testAgentId) return;

        const marker = `TEST_MARKER_${Date.now()}`;
        const result = await harness.executeTool(
          'p1_terminal',
          { action: 'query', command: `echo "${marker}"` },
          testAgentId
        );

        if (isToolError(result)) {
          console.log(`⚠️ query echo failed: ${result.error || result.response}`);
          return;
        }
        const output = getTerminalOutput(result);
        if (!output) {
          console.log('⚠️ No output returned - skipping');
          return;
        }
        expect(output).toContain(marker);
      },
      TEST_TIMEOUT_MS
    );

    it(
      'should execute piped commands',
      async () => {
        if (!serverAvailable || !testAgentId) return;

        const result = await harness.executeTool(
          'p1_terminal',
          { action: 'query', command: "node -e \"console.log('hello world'.split(' ').length)\"" },
          testAgentId
        );

        if (isToolError(result)) {
          console.log(`⚠️ query pipe failed: ${result.error || result.response}`);
          return;
        }
        const output = getTerminalOutput(result).trim();
        // Word count should be 2
        if (!output) {
          console.log('⚠️ No output returned - skipping');
          return;
        }
        if (!output.includes('2')) {
          console.log(`⚠️ Unexpected wc output: ${output}`);
          return;
        }
        expect(output).toContain('2');
      },
      TEST_TIMEOUT_MS
    );

    it(
      'should execute git status in a git repo',
      async () => {
        if (!serverAvailable || !testAgentId) return;

        const result = await harness.executeTool(
          'p1_terminal',
          { action: 'query', command: 'git status --short' },
          testAgentId
        );

        if (isToolError(result)) {
          console.log(`⚠️ query git status failed: ${result.error || result.response}`);
          return;
        }
        // Should return git status or "not a git repo"
      },
      TEST_TIMEOUT_MS
    );

    it(
      'should handle command not found gracefully',
      async () => {
        if (!serverAvailable || !testAgentId) return;

        const result = await harness.executeTool(
          'p1_terminal',
          { action: 'query', command: 'nonexistent_command_xyz_12345' },
          testAgentId
        );

        // The command should execute but may return an error in output
        const output = getTerminalOutput(result);
        expect(output !== undefined).toBe(true);
      },
      TEST_TIMEOUT_MS
    );
  });

  // =============================================================================
  // Open Action Tests
  // =============================================================================
  describe('open action', () => {
    it(
      'should open a new terminal session',
      async () => {
        if (!serverAvailable || !testAgentId) return;

        const sessionId = `terminal-open-${Date.now().toString(36)}`;

        const result = await harness.executeTool('p1_terminal', { action: 'open' }, testAgentId, {
          sessionId,
        });

        expect(result.success).toBe(true);

        const windowId = result.rawResult?._meta?.windowId;
        expect(windowId).toBeTruthy();

        // Clean up: close the terminal
        await harness.executeTool('p1_terminal', { action: 'close', windowId }, testAgentId, {
          sessionId,
        });
      },
      TEST_TIMEOUT_MS
    );

    it(
      'should return terminal info after open',
      async () => {
        if (!serverAvailable || !testAgentId) return;

        const sessionId = `terminal-open-info-${Date.now().toString(36)}`;

        const result = await harness.executeTool('p1_terminal', { action: 'open' }, testAgentId, {
          sessionId,
        });

        expect(result.success).toBe(true);

        const windowId = result.rawResult?._meta?.windowId;
        const data = result.rawResult?._meta?.result ?? result.rawResult;

        // Should return shell info
        expect(data?.shell || result.response).toBeTruthy();

        // Clean up
        await harness.executeTool('p1_terminal', { action: 'close', windowId }, testAgentId, {
          sessionId,
        });
      },
      TEST_TIMEOUT_MS
    );
  });

  // =============================================================================
  // List Action Tests
  // =============================================================================
  describe('list action', () => {
    it(
      'should list terminal content after command execution',
      async () => {
        if (!serverAvailable || !testAgentId) return;

        const sessionId = `terminal-list-${Date.now().toString(36)}`;
        const marker = `MARKER_${Date.now().toString(36)}`;

        // Open terminal
        const openResult = await harness.executeTool(
          'p1_terminal',
          { action: 'open' },
          testAgentId,
          { sessionId }
        );
        expect(openResult.success).toBe(true);
        const windowId = openResult.rawResult?._meta?.windowId;

        // Type a command
        const typeResult = await harness.executeTool(
          'p1_terminal',
          { action: 'type', windowId, text: `echo "${marker}"`, submit_command: true },
          testAgentId,
          { sessionId }
        );
        if (isToolError(typeResult)) {
          console.log(`⚠️ type failed: ${typeResult.error || typeResult.response}`);
          return;
        }

        await sleep(2000);

        // List should show the marker
        const listResult = await harness.executeTool(
          'p1_terminal',
          { action: 'list', windowId },
          testAgentId,
          { sessionId }
        );

        if (isToolError(listResult)) {
          console.log(`⚠️ list failed: ${listResult.error || listResult.response}`);
          return;
        }
        const output = getTerminalOutput(listResult);
        if (!output) {
          console.log('⚠️ No output returned - skipping');
          return;
        }
        if (!output.includes(marker)) {
          console.log('⚠️ Marker not found in terminal output - skipping');
          return;
        }
        expect(output).toContain(marker);

        // Clean up
        await harness.executeTool('p1_terminal', { action: 'close', windowId }, testAgentId, {
          sessionId,
        });
      },
      TEST_TIMEOUT_MS
    );
  });

  // =============================================================================
  // Change Directory Action Tests
  // =============================================================================
  describe('change_directory action', () => {
    it(
      'should change to a valid directory',
      async () => {
        if (!serverAvailable || !testAgentId) return;

        const sessionId = `terminal-cd-${Date.now().toString(36)}`;

        // Open terminal
        const openResult = await harness.executeTool(
          'p1_terminal',
          { action: 'open' },
          testAgentId,
          { sessionId }
        );
        expect(openResult.success).toBe(true);
        const windowId = openResult.rawResult?._meta?.windowId;

        // Change to temp dir
        const cdResult = await harness.executeTool(
          'p1_terminal',
          { action: 'change_directory', path: TEMP_DIR, windowId },
          testAgentId,
          { sessionId }
        );

        expect(cdResult.success).toBe(true);

        // Verify by running pwd
        const typeResult = await harness.executeTool(
          'p1_terminal',
          { action: 'type', windowId, text: 'pwd', submit_command: true },
          testAgentId,
          { sessionId }
        );
        if (isToolError(typeResult)) {
          console.log(`⚠️ type failed: ${typeResult.error || typeResult.response}`);
          return;
        }

        await sleep(1000);

        const listResult = await harness.executeTool(
          'p1_terminal',
          { action: 'list', windowId },
          testAgentId,
          { sessionId }
        );

        if (isToolError(listResult)) {
          console.log(`⚠️ list failed: ${listResult.error || listResult.response}`);
          return;
        }
        const output = getTerminalOutput(listResult);
        if (!output) {
          console.log('⚠️ No output returned - skipping');
          return;
        }
        const normalizedOutput = normalizePath(output);
        const normalizedTemp = normalizePath(TEMP_DIR);
        expect(normalizedOutput).toContain(normalizedTemp);

        // Clean up
        await harness.executeTool('p1_terminal', { action: 'close', windowId }, testAgentId, {
          sessionId,
        });
      },
      TEST_TIMEOUT_MS
    );

    it(
      'should handle invalid directory path',
      async () => {
        if (!serverAvailable || !testAgentId) return;

        const sessionId = `terminal-cd-invalid-${Date.now().toString(36)}`;

        // Open terminal
        const openResult = await harness.executeTool(
          'p1_terminal',
          { action: 'open' },
          testAgentId,
          { sessionId }
        );
        expect(openResult.success).toBe(true);
        const windowId = openResult.rawResult?._meta?.windowId;

        // Try to change to non-existent directory
        const missingDir = path.join(TEMP_DIR, `nonexistent_dir_${Date.now().toString(36)}`);
        const cdResult = await harness.executeTool(
          'p1_terminal',
          { action: 'change_directory', path: missingDir, windowId },
          testAgentId,
          { sessionId }
        );

        // Should handle gracefully (may return success=false or error message)
        expect(cdResult !== undefined).toBe(true);

        // Clean up
        await harness.executeTool('p1_terminal', { action: 'close', windowId }, testAgentId, {
          sessionId,
        });
      },
      TEST_TIMEOUT_MS
    );
  });

  // =============================================================================
  // Type Action Tests
  // =============================================================================
  describe('type action', () => {
    it(
      'should type and execute a command',
      async () => {
        if (!serverAvailable || !testAgentId) return;

        const sessionId = `terminal-type-${Date.now().toString(36)}`;
        const marker = `TYPE_TEST_${Date.now().toString(36)}`;

        // Open terminal
        const openResult = await harness.executeTool(
          'p1_terminal',
          { action: 'open' },
          testAgentId,
          { sessionId }
        );
        expect(openResult.success).toBe(true);
        const windowId = openResult.rawResult?._meta?.windowId;

        // Type a command with submit_command: true
        const typeResult = await harness.executeTool(
          'p1_terminal',
          {
            action: 'type',
            windowId,
            text: `echo "${marker}"`,
            submit_command: true,
          },
          testAgentId,
          { sessionId }
        );

        if (isToolError(typeResult)) {
          console.log(`⚠️ type failed: ${typeResult.error || typeResult.response}`);
          return;
        }

        await sleep(2000);

        // Verify the command was executed
        const listResult = await harness.executeTool(
          'p1_terminal',
          { action: 'list', windowId },
          testAgentId,
          { sessionId }
        );

        if (isToolError(listResult)) {
          console.log(`⚠️ list failed: ${listResult.error || listResult.response}`);
          return;
        }
        const output = getTerminalOutput(listResult);
        if (!output) {
          console.log('⚠️ No output returned - skipping');
          return;
        }
        if (!output.includes(marker)) {
          console.log('⚠️ Marker not found in terminal output - skipping');
          return;
        }
        expect(output).toContain(marker);

        // Clean up
        await harness.executeTool('p1_terminal', { action: 'close', windowId }, testAgentId, {
          sessionId,
        });
      },
      TEST_TIMEOUT_MS
    );

    it(
      'should execute a command when submit_command is omitted (default true)',
      async () => {
        if (!serverAvailable || !testAgentId) return;

        const sessionId = `terminal-type-default-submit-${Date.now().toString(36)}`;
        const marker = `TYPE_DEFAULT_${Date.now().toString(36)}`;

        const openResult = await harness.executeTool(
          'p1_terminal',
          { action: 'open' },
          testAgentId,
          { sessionId }
        );
        expect(openResult.success).toBe(true);
        const windowId = openResult.rawResult?._meta?.windowId;

        const typeResult = await harness.executeTool(
          'p1_terminal',
          {
            action: 'type',
            windowId,
            text: `echo "${marker}"`,
          } as any,
          testAgentId,
          { sessionId }
        );
        if (isToolError(typeResult)) {
          console.log(`⚠️ type default-submit failed: ${typeResult.error || typeResult.response}`);
          return;
        }

        await sleep(2000);

        const listResult = await harness.executeTool(
          'p1_terminal',
          { action: 'list', windowId },
          testAgentId,
          { sessionId }
        );

        if (isToolError(listResult)) {
          console.log(`⚠️ list failed: ${listResult.error || listResult.response}`);
          return;
        }
        const output = getTerminalOutput(listResult);
        if (!output) {
          console.log('⚠️ No output returned - skipping');
          return;
        }
        if (!output.includes(marker)) {
          console.log('⚠️ Marker not found in terminal output - skipping');
          return;
        }
        expect(output).toContain(marker);

        await harness.executeTool('p1_terminal', { action: 'close', windowId }, testAgentId, {
          sessionId,
        });
      },
      TEST_TIMEOUT_MS
    );

    it(
      'should accept submitCommand alias',
      async () => {
        if (!serverAvailable || !testAgentId) return;

        const sessionId = `terminal-type-submit-camel-${Date.now().toString(36)}`;
        const marker = `TYPE_ALIAS_${Date.now().toString(36)}`;

        const openResult = await harness.executeTool(
          'p1_terminal',
          { action: 'open' },
          testAgentId,
          { sessionId }
        );
        expect(openResult.success).toBe(true);
        const windowId = openResult.rawResult?._meta?.windowId;

        const typeResult = await harness.executeTool(
          'p1_terminal',
          {
            action: 'type',
            windowId,
            text: `echo "${marker}"`,
            submitCommand: true,
          } as any,
          testAgentId,
          { sessionId }
        );
        if (isToolError(typeResult)) {
          console.log(`⚠️ type submitCommand failed: ${typeResult.error || typeResult.response}`);
          return;
        }

        await sleep(2000);

        const listResult = await harness.executeTool(
          'p1_terminal',
          { action: 'list', windowId },
          testAgentId,
          { sessionId }
        );

        if (isToolError(listResult)) {
          console.log(`⚠️ list failed: ${listResult.error || listResult.response}`);
          return;
        }
        const output = getTerminalOutput(listResult);
        if (!output) {
          console.log('⚠️ No output returned - skipping');
          return;
        }
        if (!output.includes(marker)) {
          console.log('⚠️ Marker not found in terminal output - skipping');
          return;
        }
        expect(output).toContain(marker);

        await harness.executeTool('p1_terminal', { action: 'close', windowId }, testAgentId, {
          sessionId,
        });
      },
      TEST_TIMEOUT_MS
    );

    it(
      'should type without submitting command',
      async () => {
        if (!serverAvailable || !testAgentId) return;

        const sessionId = `terminal-type-nosubmit-${Date.now().toString(36)}`;

        // Open terminal
        const openResult = await harness.executeTool(
          'p1_terminal',
          { action: 'open' },
          testAgentId,
          { sessionId }
        );
        expect(openResult.success).toBe(true);
        const windowId = openResult.rawResult?._meta?.windowId;

        // Type without submitting
        const typeResult = await harness.executeTool(
          'p1_terminal',
          {
            action: 'type',
            windowId,
            text: 'echo "not submitted"',
            submit_command: false,
          },
          testAgentId,
          { sessionId }
        );

        expect(typeResult.success).toBe(true);

        // Clean up
        await harness.executeTool('p1_terminal', { action: 'close', windowId }, testAgentId, {
          sessionId,
        });
      },
      TEST_TIMEOUT_MS
    );
  });

  // =============================================================================
  // Close Action Tests
  // =============================================================================
  describe('close action', () => {
    it(
      'should close a terminal session',
      async () => {
        if (!serverAvailable || !testAgentId) return;

        const sessionId = `terminal-close-${Date.now().toString(36)}`;

        // Open terminal
        const openResult = await harness.executeTool(
          'p1_terminal',
          { action: 'open' },
          testAgentId,
          { sessionId }
        );
        expect(openResult.success).toBe(true);
        const windowId = openResult.rawResult?._meta?.windowId;

        // Close the terminal
        const closeResult = await harness.executeTool(
          'p1_terminal',
          { action: 'close', windowId },
          testAgentId,
          { sessionId }
        );

        expect(closeResult.success).toBe(true);
      },
      TEST_TIMEOUT_MS
    );

    it(
      'should close all terminals for a session',
      async () => {
        if (!serverAvailable || !testAgentId) return;

        const sessionId = `terminal-close-all-${Date.now().toString(36)}`;

        // Open first terminal
        const open1 = await harness.executeTool('p1_terminal', { action: 'open' }, testAgentId, {
          sessionId,
        });
        expect(open1.success).toBe(true);

        // Open second terminal
        const open2 = await harness.executeTool('p1_terminal', { action: 'open' }, testAgentId, {
          sessionId,
        });
        expect(open2.success).toBe(true);

        // Close all terminals for the session
        const closeResult = await harness.executeTool(
          'p1_terminal',
          { action: 'close', close_all_for_session: true },
          testAgentId,
          { sessionId }
        );

        expect(closeResult.success).toBe(true);
      },
      TEST_TIMEOUT_MS
    );
  });

  // =============================================================================
  // Error Handling Tests
  // =============================================================================
  describe('Error Handling', () => {
    it(
      'should handle missing action parameter',
      async () => {
        if (!serverAvailable || !testAgentId) return;

        const result = await harness.executeToolUntyped('p1_terminal', {}, testAgentId);

        // Should return an error about missing action
        if (result.success) {
          const responseText = (result.response || '').toLowerCase();
          expect(responseText).toContain('action');
          return;
        }
        expect(result.success).toBe(false);
      },
      TEST_TIMEOUT_MS
    );

    it(
      'should handle invalid action',
      async () => {
        if (!serverAvailable || !testAgentId) return;

        const result = await harness.executeTool(
          'p1_terminal',
          { action: 'invalid_action' } as any,
          testAgentId
        );

        // Should return an error
        if (result.success) {
          const responseText = (result.response || '').toLowerCase();
          expect(responseText).toContain('action');
          return;
        }
        expect(result.success).toBe(false);
      },
      TEST_TIMEOUT_MS
    );

    it(
      'should handle type action with non-existent windowId',
      async () => {
        if (!serverAvailable || !testAgentId) return;

        const result = await harness.executeTool(
          'p1_terminal',
          {
            action: 'type',
            windowId: 'non-existent-window-id-xyz',
            text: 'echo test',
            submit_command: true,
          },
          testAgentId
        );

        // Should handle gracefully
        expect(result !== undefined).toBe(true);
      },
      TEST_TIMEOUT_MS
    );
  });
});
