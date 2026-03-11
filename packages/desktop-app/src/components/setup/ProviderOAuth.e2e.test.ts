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

const CONFIG = {
  baseUrl: process.env.AGLIT_API_URL || 'http://localhost:49217',
};

const PROVIDERS: Provider[] = ['gemini', 'claude', 'codex', 'qwen', 'copilot'];

const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

const createStubCli = (
  provider: Provider,
  dir: string,
  options?: { startupDelayMs?: number }
): string => {
  const scriptPath = path.join(dir, `aglit-oauth-stub-${provider}.js`);
  const startupDelayMs = Math.max(0, options?.startupDelayMs ?? 0);
  const script = `
process.stdin.setEncoding('utf8');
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

const start = () => {
  process.stdout.write('AGLIT_TEST_CLI_READY ${provider}\\n');
  const startupArgs = process.argv
    .slice(2)
    .map(arg => String(arg || '').trim().toLowerCase())
    .filter(Boolean);
  if (startupArgs.includes('/logout') || startupArgs.includes('logout')) {
    process.stdout.write('AGLIT_TEST_LOGOUT ${provider}\\n');
    process.exit(0);
    return;
  }
  if (
    startupArgs.includes('/login') ||
    startupArgs.includes('login') ||
    startupArgs.includes('/auth') ||
    startupArgs.includes('auth')
  ) {
    process.stdout.write(
      'AGLIT_TEST_OAUTH_OPENED ${provider} https://example.com/oauth/${provider}\\n'
    );
  }
  process.stdin.on('data', (chunk) => {
    buffer += chunk;
    const parts = buffer.split(/\\r?\\n/);
    buffer = parts.pop() || '';
    for (const part of parts) {
      handleLine(part);
    }
  });
};

const startupDelayMs = ${startupDelayMs};
if (startupDelayMs > 0) {
  setTimeout(start, startupDelayMs);
} else {
  start();
}

process.stdin.resume();
`;
  fs.writeFileSync(scriptPath, script, { encoding: 'utf8' });
  return scriptPath;
};

const launchLoginTerminal = async (
  provider: Provider,
  testCliPath: string,
  mode: 'login' | 'relogin' = 'login'
) => {
  const response = await fetch(
    `${CONFIG.baseUrl}/system/setup/providers/${encodeURIComponent(provider)}/login-terminal`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ testCliPath, mode }),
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

const buildProviderKickoffCommands = (
  provider: Provider,
  mode: 'login' | 'relogin'
): { lineBreak: string; commands: string[] } => {
  if (provider === 'claude') {
    return { lineBreak: '\r', commands: ['', '', '', '/login', ''] };
  }
  if (provider === 'gemini') {
    return { lineBreak: process.platform === 'win32' ? '\r\n' : '\r', commands: ['', '/auth', ''] };
  }
  if (provider === 'qwen') {
    return {
      lineBreak: process.platform === 'win32' ? '\r\n' : '\r',
      commands: ['', '', '/auth', 'auth', ''],
    };
  }
  if (provider === 'codex') {
    return { lineBreak: process.platform === 'win32' ? '\r\n' : '\r', commands: ['login'] };
  }
  if (provider === 'copilot') {
    return { lineBreak: process.platform === 'win32' ? '\r\n' : '\r', commands: [] };
  }
  return {
    lineBreak: process.platform === 'win32' ? '\r\n' : '\r',
    commands: mode === 'relogin' ? ['/auth logout', '/auth'] : ['/auth'],
  };
};

const kickoffProviderOAuth = async (
  provider: Provider,
  windowId: string,
  mode: 'login' | 'relogin'
) => {
  const { lineBreak, commands } = buildProviderKickoffCommands(provider, mode);
  for (const command of commands) {
    const payload = command ? `${command}${lineBreak}` : lineBreak;
    await sendTerminalInput(windowId, payload);
    await delay(220);
  }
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
  const startupDelayMs = provider === 'gemini' ? 5500 : provider === 'claude' ? 7000 : 0;
  const stubCliPath = createStubCli(provider, stubDir, { startupDelayMs });

  const oauthPattern = new RegExp(`AGLIT_TEST_OAUTH_OPENED ${provider}`, 'g');
  const readyPattern = new RegExp(`AGLIT_TEST_CLI_READY ${provider}`, 'g');

  const loginSession = await launchLoginTerminal(provider, stubCliPath, 'login');
  if (!loginSession.windowId) {
    throw new Error(`Missing login terminal window ID for ${provider}`);
  }
  console.log(`Login terminal window for ${provider}: ${loginSession.windowId}`);
  await waitForTerminalOutput(loginSession.windowId, readyPattern, 1, 12000);
  await kickoffProviderOAuth(provider, loginSession.windowId, 'login');
  await waitForTerminalOutput(loginSession.windowId, oauthPattern, 1, 14000);
  await sendTerminalInput(loginSession.windowId, '\u0003');

  const reloginSession = await launchLoginTerminal(provider, stubCliPath, 'relogin');
  if (!reloginSession.windowId) {
    throw new Error(`Missing relogin terminal window ID for ${provider}`);
  }
  console.log(`Relogin terminal window for ${provider}: ${reloginSession.windowId}`);
  await waitForTerminalOutput(reloginSession.windowId, readyPattern, 1, 12000);
  await kickoffProviderOAuth(provider, reloginSession.windowId, 'relogin');
  await waitForTerminalOutput(reloginSession.windowId, oauthPattern, 1, 14000);
  await sendTerminalInput(reloginSession.windowId, '\u0003');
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
      console.log(`✅ ${provider} OAuth auto-flow detected (login + relogin)`);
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
