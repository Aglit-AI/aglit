/// <reference types="jest" />

import * as fs from 'fs';
import * as path from 'path';

import { TestHarness } from '@aglit-ai/testing';

import { PathManager } from '../../../utils/path-manager';

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

const readFileIfExists = (filePath: string): string | null => {
  try {
    return fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf8') : null;
  } catch {
    return null;
  }
};

const waitForFileContaining = async (
  filePath: string,
  expected: string[],
  timeoutMs = 90000
): Promise<string> => {
  const startedAt = Date.now();
  let lastContent: string | null = null;

  while (Date.now() - startedAt < timeoutMs) {
    lastContent = readFileIfExists(filePath);
    if (lastContent && expected.every(value => lastContent!.includes(value))) {
      return lastContent;
    }
    await sleep(1000);
  }

  throw new Error(
    `Timed out waiting for ${filePath} to contain ${expected.join(', ')}. Last content: ${
      lastContent?.slice(0, 1000) ?? '(missing)'
    }`
  );
};

describe('Codex computer use fallback E2E', () => {
  jest.setTimeout(180000);

  let harness: TestHarness | null = null;
  let serverAvailable = false;

  beforeAll(async () => {
    harness = new TestHarness();
    serverAvailable = await harness.ensureServerAvailable();
  });

  afterAll(async () => {
    if (harness) {
      await harness.cleanup();
    }
  });

  it('enables Codex CUA and prompt guidance when p1_desktop is available', async () => {
    if (!harness || !serverAvailable) {
      console.log('Skipping: dev server unavailable (run pnpm run dev)');
      return;
    }

    const agent = await harness.createTestAgent({
      name: 'Codex CUA Fallback',
      provider: 'codex',
      toolIds: ['p1_chat', 'p1_desktop'],
      systemPrompt: [
        'You are a Codex CUA E2E test agent.',
        'Reply with exactly CUA_E2E_OK and do not call tools unless required.',
      ].join(' '),
      hidden: true,
    });
    const sessionId = `codex-cua-e2e-${Date.now().toString(36)}`;

    const result = await harness.executeTool(
      'p1_chat',
      {
        action: 'send_message',
        agent_id: agent.id,
        create_session_id: sessionId,
        message: 'Reply with exactly CUA_E2E_OK.',
        await_response: false,
        enable_agent_mode: true,
        focus: false,
      },
      agent.id,
      {
        timeout: 30000,
        reason: 'Codex CUA fallback E2E',
        sessionId: null,
      }
    );

    if (!result.success && harness.looksLikeProviderMisconfiguration(result)) {
      console.log('Skipping: Codex provider unavailable or misconfigured');
      return;
    }
    if (!result.success) {
      throw new Error(`p1_chat send_message failed: ${result.error ?? result.response}`);
    }
    expect(result.success).toBe(true);

    const resolvedSessionId =
      (result.rawResult?._meta?.sessionId as string | undefined) ?? result.sessionId ?? sessionId;
    expect(resolvedSessionId).toBe(sessionId);

    const sessionPath = path.join(
      PathManager.getUserDataPath(),
      'agents',
      agent.id,
      'sessions',
      sessionId
    );
    const promptDebugPath = path.join(sessionPath, 'prompt-debug.jsonl');
    await waitForFileContaining(promptDebugPath, [
      'CODEX COMPUTER USE:',
      'native Computer Use (CUA)',
      'If `p1_desktop` fails',
    ]);

    const codexConfigPath = path.join(sessionPath, '.codex-home', '.codex', 'config.toml');
    const config = await waitForFileContaining(codexConfigPath, [
      'computer_use = true',
      'AGLIT_CODEX_COMPUTER_USE_ENABLED = "1"',
    ]);
    expect(config).toContain('[features]');
    expect(config).toContain('[mcp_servers.');
  });
});
