/**
 * Provider OAuth E2E Test
 *
 * Validates that each provider login flow triggers an OAuth open event.
 * This test uses a stub CLI injected via the /login-terminal test path override
 * to make the "open browser" event deterministic.
 *
 * Run with:
 *   npx tsx packages/desktop-app/src/components/setup/ProviderOAuth.e2e.test.ts
 *
 * Prerequisites:
 * - Desktop app running (pnpm run dev)
 */

import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';

import type { Provider } from '@aglit-ai/types';

import { buildProviderAuthSequence } from '../../utils/providerAuth';

const CONFIG = {
  baseUrl: process.env.AGLIT_API_URL || 'http://localhost:49217',
};

const PROVIDERS: Provider[] = ['gemini', 'claude', 'codex', 'qwen'];

const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

const createStubCli = (provider: Provider, dir: string): string => {
  const scriptPath = path.join(dir, `aglit-oauth-stub-${provider}.js`);
  const script = `
process.stdin.setEncoding('utf8');
process.stdout.write('AGLIT_TEST_CLI_READY ${provider}\\n');

let buffer = '';
const handleLine = (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  if (trimmed.startsWith('/auth logout')) {
    process.stdout.write('AGLIT_TEST_LOGOUT ${provider}\\n');
    return;
  }
  if (trimmed.startsWith('/logout')) {
    process.stdout.write('AGLIT_TEST_LOGOUT ${provider}\\n');
    return;
  }
  if (
    trimmed.startsWith('/login') ||
    trimmed.startsWith('/auth') ||
    trimmed === 'login' ||
    trimmed === 'auth'
  ) {
    process.stdout.write(
      'AGLIT_TEST_OAUTH_OPENED ${provider} https://example.com/oauth/${provider}\\n'
    );
    return;
  }
  if (trimmed === 'exit') {
    process.exit(0);
  }
};

process.stdin.on('data', (chunk) => {
  buffer += chunk;
  const parts = buffer.split(/\\r?\\n/);
  buffer = parts.pop() || '';
  for (const part of parts) {
    handleLine(part);
  }
});

process.stdin.resume();
`;
  fs.writeFileSync(scriptPath, script, { encoding: 'utf8' });
  return scriptPath;
};

const launchLoginTerminal = async (provider: Provider, testCliPath: string) => {
  const response = await fetch(
    `${CONFIG.baseUrl}/system/setup/providers/${encodeURIComponent(provider)}/login-terminal`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ testCliPath }),
    }
  );

  const payload = await response.json().catch(() => null);
  if (!response.ok || !payload?.success) {
    const error = payload?.error || `HTTP ${response.status}`;
    throw new Error(`Failed to launch login terminal for ${provider}: ${error}`);
  }

  return {
    windowId: payload.data?.windowId ?? payload.data?.sessionId ?? '',
  };
};

const fetchTerminalHistory = async (windowId: string): Promise<string> => {
  const response = await fetch(
    `${CONFIG.baseUrl}/system/setup/terminal/${encodeURIComponent(windowId)}/history`,
    {
      method: 'GET',
      headers: { Accept: 'application/json' },
    }
  );

  if (!response.ok) {
    throw new Error(`Unable to fetch terminal history (${response.status})`);
  }

  const payload = await response.json().catch(() => null);
  if (!payload?.success) {
    throw new Error(payload?.error || 'Terminal history request failed');
  }

  return payload.data?.content ?? '';
};

const sendTerminalInput = async (windowId: string, data: string) => {
  await fetch(`${CONFIG.baseUrl}/system/setup/terminal/${encodeURIComponent(windowId)}/input`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ data }),
  });
};

const waitForTerminalOutput = async (
  windowId: string,
  match: RegExp,
  count: number,
  timeoutMs: number
): Promise<string> => {
  const deadline = Date.now() + timeoutMs;
  let lastContent = '';
  while (Date.now() < deadline) {
    const content = await fetchTerminalHistory(windowId);
    lastContent = content;
    const matches = content.match(match) ?? [];
    if (matches.length >= count) {
      return content;
    }
    await delay(250);
  }
  const preview = lastContent.length > 500 ? lastContent.slice(-500) : lastContent;
  throw new Error(
    `Timed out waiting for terminal output. Last content (${preview.length} chars):\n${preview}`
  );
};

const testProviderOAuth = async (provider: Provider, stubDir: string) => {
  const stubCliPath = createStubCli(provider, stubDir);
  const { windowId } = await launchLoginTerminal(provider, stubCliPath);
  if (!windowId) {
    throw new Error(`Missing terminal window ID for ${provider}`);
  }
  console.log(`Terminal window for ${provider}: ${windowId}`);
  await waitForTerminalOutput(
    windowId,
    new RegExp(`AGLIT_TEST_CLI_READY ${provider}`, 'g'),
    1,
    8000
  );

  const commands = buildProviderAuthSequence(provider, 'login');
  for (const command of commands) {
    const payload = command ? `${command}\r` : '\r';
    await sendTerminalInput(windowId, payload);
    await delay(250);
  }

  const oauthPattern = new RegExp(`AGLIT_TEST_OAUTH_OPENED ${provider}`, 'g');
  await waitForTerminalOutput(windowId, oauthPattern, 1, 8000);

  const reloginCommands = buildProviderAuthSequence(provider, 'relogin');
  for (const command of reloginCommands) {
    const payload = command ? `${command}\r` : '\r';
    await sendTerminalInput(windowId, payload);
    await delay(250);
  }

  await waitForTerminalOutput(windowId, oauthPattern, 2, 8000);
  await sendTerminalInput(windowId, '\u0003');
};

const run = async () => {
  console.log('Checking server health...');
  const health = await fetch(`${CONFIG.baseUrl}/health`).catch(() => null);
  if (!health || !health.ok) {
    throw new Error('Server not available. Start with: pnpm run dev');
  }

  const stubDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-oauth-stub-'));

  try {
    for (const provider of PROVIDERS) {
      console.log(`Testing OAuth open flow for ${provider}...`);
      await testProviderOAuth(provider, stubDir);
      console.log(`✅ ${provider} OAuth open flow detected (login + relogin)`);
    }
    console.log('All provider OAuth flows detected.');
  } finally {
    try {
      fs.rmSync(stubDir, { recursive: true, force: true });
    } catch {
      // ignore cleanup errors
    }
  }
};

run().catch(error => {
  console.error('OAuth E2E test failed:', error);
  process.exit(1);
});
