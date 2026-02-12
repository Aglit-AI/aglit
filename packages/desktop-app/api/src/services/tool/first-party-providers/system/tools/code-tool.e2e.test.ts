/**
 * E2E tests for p1_code.
 *
 * Prerequisites:
 *   - Desktop dev server running (pnpm run dev or pnpm run dev:desktop-only)
 *
 * Run with:
 *   pnpm exec jest --config packages/desktop-app/api/jest.integration.config.js packages/desktop-app/api/src/services/tool/first-party-providers/system/tools/code-tool.e2e.test.ts --runInBand
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { TestHarness } from '@aglit-ai/testing';

const TEST_TIMEOUT_MS = 180000;
const SERVER_CHECK_TIMEOUT_MS = 30000;
const PROVIDER_CANDIDATES = ['codex', 'claude', 'gemini'] as const;

type ProviderName = (typeof PROVIDER_CANDIDATES)[number];

function extractMetaResult(rawResult: unknown): Record<string, any> | null {
  if (!rawResult || typeof rawResult !== 'object') {
    return null;
  }
  const meta = (rawResult as Record<string, any>)._meta;
  if (meta && typeof meta === 'object' && meta.result && typeof meta.result === 'object') {
    return meta.result as Record<string, any>;
  }
  return null;
}

function looksLikeUnavailableProvider(errorText: string): boolean {
  const lower = errorText.toLowerCase();
  return (
    lower.includes('failed to launch code session') &&
    (lower.includes('enoent') ||
      lower.includes('not found') ||
      lower.includes('cannot find') ||
      lower.includes('no such file') ||
      lower.includes('is not recognized as an internal or external command'))
  );
}

describe('CodeTool E2E', () => {
  let harness: TestHarness;
  let serverAvailable = false;
  let testAgent: { id: string; name: string } | null = null;

  beforeAll(async () => {
    jest.setTimeout(TEST_TIMEOUT_MS);

    harness = new TestHarness();
    try {
      serverAvailable = await Promise.race([
        harness.ensureServerAvailable(),
        new Promise<boolean>((_, reject) =>
          setTimeout(
            () => reject(new Error(`Server check timed out after ${SERVER_CHECK_TIMEOUT_MS}ms`)),
            SERVER_CHECK_TIMEOUT_MS
          )
        ),
      ]);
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

    testAgent = await harness.createTestAgent({
      name: 'code-tool-e2e-agent',
      toolIds: ['p1_code', 'p1_terminal'],
      hidden: true,
    });
  }, 60000);

  afterAll(async () => {
    if (harness) {
      await harness.cleanup();
    }
  });

  it(
    'launches in the requested project path and exposes the terminal session',
    async () => {
      if (!serverAvailable || !testAgent) {
        return;
      }

      const projectPath = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-code-e2e-'));
      const expectedPath = path.resolve(projectPath);
      const sessionId = `code-tool-e2e-${Date.now().toString(36)}`;

      let selectedProvider: ProviderName | null = null;
      let launchResult: Awaited<ReturnType<TestHarness['executeToolUntyped']>> | null = null;
      const providerErrors: string[] = [];

      for (const provider of PROVIDER_CANDIDATES) {
        const attempt = await harness.executeToolUntyped(
          'p1_code',
          {
            action: 'launch',
            provider,
            projectPath: expectedPath,
            oneshot: false,
            task: 'Reply READY and wait for the next instruction.',
          },
          testAgent.id,
          {
            sessionId,
            timeout: 120000,
            reason: `Test: launch p1_code (${provider})`,
          }
        );

        if (attempt.success) {
          selectedProvider = provider;
          launchResult = attempt;
          break;
        }

        const attemptError = attempt.error || attempt.response || '';
        providerErrors.push(`${provider}: ${attemptError}`);
        if (!looksLikeUnavailableProvider(attemptError)) {
          launchResult = attempt;
          break;
        }
      }

      if (!launchResult || !launchResult.success) {
        throw new Error(
          `Unable to launch p1_code with any provider. Attempts: ${providerErrors.join(' | ')}`
        );
      }

      const launchMeta = extractMetaResult(launchResult.rawResult);
      expect(launchMeta).toBeTruthy();
      expect(launchMeta?.action).toBe('launch');
      expect(launchMeta?.projectPath).toBe(expectedPath);
      expect(launchMeta?.provider).toBe(selectedProvider);
      expect(launchMeta?.codeSessionId).toBe(sessionId);

      const terminalId = launchMeta?.terminalId;
      expect(typeof terminalId).toBe('string');
      expect((terminalId as string).trim().length).toBeGreaterThan(0);

      const listSessionsResult = await harness.executeTool(
        'p1_terminal',
        { action: 'list' },
        testAgent.id,
        {
          sessionId,
          timeout: 90000,
          reason: 'Test: list terminal sessions launched by p1_code',
        }
      );
      expect(listSessionsResult.success).toBe(true);
      expect(listSessionsResult.response).toContain(terminalId);
      const normalizedListOutput = (listSessionsResult.response || '')
        .replace(/\\/g, '/')
        .toLowerCase();
      const normalizedExpectedPath = expectedPath.replace(/\\/g, '/').toLowerCase();
      expect(normalizedListOutput).toContain(normalizedExpectedPath);

      const terminalView = await harness.executeTool(
        'p1_terminal',
        { action: 'list', windowId: terminalId },
        testAgent.id,
        {
          sessionId,
          timeout: 90000,
          reason: 'Test: inspect specific terminal launched by p1_code',
        }
      );
      expect(terminalView.success).toBe(true);

      const closeResult = await harness.executeTool(
        'p1_terminal',
        { action: 'close', windowId: terminalId },
        testAgent.id,
        {
          sessionId,
          timeout: 30000,
          reason: 'Test: close terminal launched by p1_code',
        }
      );
      expect(closeResult.success).toBe(true);
    },
    TEST_TIMEOUT_MS
  );
});
