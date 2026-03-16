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
import { execSync } from 'child_process';

import { TestHarness } from '@aglit-ai/testing';

const TEST_TIMEOUT_MS = 180000;
const IMPLEMENTATION_TEST_TIMEOUT_MS = 600000;
const SERVER_CHECK_TIMEOUT_MS = 30000;
const PROVIDER_CANDIDATES = ['codex', 'claude', 'gemini'] as const;
const IMPLEMENTATION_E2E_ENV = 'RUN_P1_CODE_IMPLEMENTATION_E2E';
const GITHUB_PR_E2E_ENV = 'RUN_P1_CODE_GITHUB_PR_E2E';
const GITHUB_REPO_ENV = 'P1_CODE_GITHUB_PR_REPO';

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
    lower.includes('tool execution timed out') ||
    lower.includes('timed out') ||
    (lower.includes('failed to launch code session') &&
      (lower.includes('enoent') ||
        lower.includes('not found') ||
        lower.includes('cannot find') ||
        lower.includes('no such file') ||
        lower.includes('is not recognized as an internal or external command')))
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
  }, 30000);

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
      let launchResult: Awaited<ReturnType<TestHarness['executeTool']>> | null = null;
      const providerErrors: string[] = [];

      for (const provider of PROVIDER_CANDIDATES) {
        const attempt = await harness.executeTool(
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

      const terminalView = await harness.executeTool(
        'p1_terminal',
        { action: 'view', windowId: terminalId },
        testAgent.id,
        {
          sessionId,
          timeout: 90000,
          reason: 'Test: inspect specific terminal launched by p1_code',
        }
      );
      expect(terminalView.success).toBe(true);
      const normalizedTerminalViewOutput = (terminalView.response || '')
        .replace(/\\/g, '/')
        .toLowerCase();
      expect(normalizedTerminalViewOutput).toContain(String(terminalId).toLowerCase());

      const closeResult = await harness.executeTool(
        'p1_terminal',
        { action: 'close' },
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

  it(
    'implements a simple Yahoo stock action task in oneshot mode when explicitly enabled',
    async () => {
      if (!serverAvailable) {
        return;
      }
      if (process.env[IMPLEMENTATION_E2E_ENV] !== 'true') {
        return;
      }

      const projectPath = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-code-impl-e2e-'));
      const expectedPath = path.resolve(projectPath);
      const sessionId = `code-tool-impl-${Date.now().toString(36)}`;
      const requireGitHubPr = process.env[GITHUB_PR_E2E_ENV] === 'true';
      const githubRepo = (process.env[GITHUB_REPO_ENV] || '').trim();
      const providerCandidates: ProviderName[] = ['codex'];
      const perProviderTimeoutMs = requireGitHubPr ? 420000 : 240000;
      if (requireGitHubPr && !githubRepo) {
        throw new Error(`${GITHUB_REPO_ENV} is required when ${GITHUB_PR_E2E_ENV}=true`);
      }

      execSync('git init -b main', { cwd: expectedPath, stdio: 'ignore' });
      execSync('git config user.email "p1-code-e2e@aglit.ai"', {
        cwd: expectedPath,
        stdio: 'ignore',
      });
      execSync('git config user.name "P1 Code E2E"', { cwd: expectedPath, stdio: 'ignore' });
      fs.writeFileSync(
        path.join(expectedPath, 'README.md'),
        '# p1_code implementation e2e\n\nThis repo is for p1_code implementation validation.\n',
        'utf8'
      );
      execSync('git add README.md', { cwd: expectedPath, stdio: 'ignore' });
      execSync('git commit -m "chore: initialize e2e repo"', {
        cwd: expectedPath,
        stdio: 'ignore',
      });
      if (requireGitHubPr) {
        execSync(`git remote add origin https://github.com/${githubRepo}.git`, {
          cwd: expectedPath,
          stdio: 'ignore',
        });
      }

      const task = [
        'Create a dedicated git worktree for this task and perform all code changes in that worktree (not the default checkout).',
        'Create src/fetch-stock-price.ts exporting function getYahooQuoteUrl(symbol: string): string that returns https://finance.yahoo.com/quote/${symbol}.',
        'Create docs/proof.md that contains these exact headings:',
        '- UI Proof',
        '- Backend Request Evidence',
        '- Backend Response Evidence',
        'Run a validation command that demonstrates the function output for symbol AAPL and include the command output in docs/proof.md.',
        requireGitHubPr
          ? `Push the worktree branch and create a GitHub pull request against main in ${githubRepo}.`
          : 'If GitHub repo context is available, push the worktree branch and create a pull request; otherwise set AGLIT_PR_URL=N/A.',
        'Print these markers at the end on separate lines:',
        'AGLIT_WORKTREE_PATH=/absolute/path',
        requireGitHubPr
          ? 'AGLIT_PR_URL=https://github.com/owner/repo/pull/123'
          : 'AGLIT_PR_URL=https://github.com/owner/repo/pull/123 or N/A',
        'AGLIT_PROOF_PATH=/absolute/path/or/N/A',
      ].join('\n');

      let selectedProvider: ProviderName | null = null;
      let runResult: Awaited<ReturnType<TestHarness['executeTool']>> | null = null;
      const providerErrors: string[] = [];

      for (const provider of providerCandidates) {
        const attempt = await harness.executeTool(
          'p1_code',
          {
            action: 'launch',
            provider,
            projectPath: expectedPath,
            oneshot: true,
            task,
          },
          'root-agent',
          {
            sessionId,
            timeout: perProviderTimeoutMs,
            reason: `Test: implementation oneshot with p1_code (${provider})`,
          }
        );

        if (attempt.success) {
          selectedProvider = provider;
          runResult = attempt;
          break;
        }

        const attemptError = attempt.error || attempt.response || '';
        providerErrors.push(`${provider}: ${attemptError}`);
        if (!looksLikeUnavailableProvider(attemptError)) {
          runResult = attempt;
          break;
        }
      }

      if (!runResult || !runResult.success) {
        throw new Error(
          `Unable to run implementation oneshot with any provider. Attempts: ${providerErrors.join(' | ')}`
        );
      }

      const meta = extractMetaResult(runResult.rawResult);
      expect(meta?.provider).toBe(selectedProvider);
      expect(meta?.projectPath).toBe(expectedPath);
      expect(meta?.completed).toBe(true);
      expect(meta?.autoApproveToolsEnabled).toBe(true);

      const worktreeRoot =
        typeof meta?.worktreePath === 'string' && meta.worktreePath.trim().length > 0
          ? meta.worktreePath.trim()
          : expectedPath;
      const stockActionPath = path.join(worktreeRoot, 'src', 'fetch-stock-price.ts');
      const proofPath = path.join(worktreeRoot, 'docs', 'proof.md');
      expect(fs.existsSync(stockActionPath)).toBe(true);
      expect(fs.existsSync(proofPath)).toBe(true);

      const stockActionContent = fs.readFileSync(stockActionPath, 'utf8');
      expect(stockActionContent).toContain('https://finance.yahoo.com/quote/${symbol}');

      const proofContent = fs.readFileSync(proofPath, 'utf8');
      expect(proofContent).toContain('UI Proof');
      expect(proofContent).toContain('Backend Request Evidence');
      expect(proofContent).toContain('Backend Response Evidence');
      expect(proofContent).toContain('AAPL');
      expect(proofContent).toContain('finance.yahoo.com/quote/AAPL');
      if (requireGitHubPr) {
        expect(typeof meta?.pullRequestUrl).toBe('string');
        expect(meta?.pullRequestUrl).toMatch(/^https:\/\/github\.com\/[^/]+\/[^/]+\/pull\/\d+$/);
      }
    },
    IMPLEMENTATION_TEST_TIMEOUT_MS
  );
});
