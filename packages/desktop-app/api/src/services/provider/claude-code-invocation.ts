import { execFile, spawn } from 'node:child_process';
import { trackChatResource } from '../core/chat-resource-registry';
import { randomUUID } from 'node:crypto';
import { poolChatKey } from '@aglit-ai/runtime-api/provider/account-pool';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';
import { PathManager } from '../../utils/path-manager';
import type { ProviderInvocationHandle } from '../chat/chat-orchestrator-service';
import { recordSessionModelUsage, taskSessionLifecycle } from '../task/task-session-lifecycle';

/**
 * Runs one chat turn through Anthropic's own Claude Code CLI on this computer.
 *
 * The CLI is the agent loop and uses this computer's Claude sign-in exactly as it
 * does in a terminal. Aglit starts it headless, passes the turn's text on stdin
 * and reads its JSON event stream. Aglit never reads, sends or stores the Claude
 * credential and does not shape the CLI's requests.
 */
const execute = promisify(execFile);

/** The connection that stands for "Claude Code on this computer" in the model catalog. */
export const CLAUDE_CODE_CONNECTION_ID = 'local:claude';
/** Oldest CLI that serves the models offered below. */
export const CLAUDE_CODE_MINIMUM_VERSION = '2.1.251';
/**
 * Oldest CLI for a Claude account that another computer shares (full proxy). The CLI
 * bundled with the app is newer, so the requesting computer needs nothing installed.
 */
export const CLAUDE_CODE_SHARED_MINIMUM_VERSION = '2.1.241';
/** Models offered for the CLI, by the ids the CLI itself accepts with --model. */
export const CLAUDE_CODE_MODELS = ['claude-fable-5-2', 'claude-fable-5-1', 'claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'] as const;
/**
 * Context size at which the CLI compacts a conversation. Without it, long chats grow
 * toward the model's 1M window and every call resends several hundred thousand tokens.
 * Matches the order of the Codex harness limit.
 */
export const CLAUDE_CODE_AUTO_COMPACT_WINDOW = '200000';

export type ClaudeCodeCli = { command: string; prefixArgs: string[]; version: string; source: 'bundled' };

const versionAtLeast = (version: string, minimum: string): boolean => {
  const parse = (value: string) => value.split('.').map(part => Number.parseInt(part, 10) || 0);
  const [a, b] = [parse(version), parse(minimum)];
  for (let index = 0; index < 3; index += 1) if ((a[index] ?? 0) !== (b[index] ?? 0)) return (a[index] ?? 0) > (b[index] ?? 0);
  return true;
};

async function cliVersion(command: string, prefixArgs: string[]): Promise<string | null> {
  try {
    const { stdout } = await execute(command, [...prefixArgs, '--version'],
      { timeout: 15000, maxBuffer: 16384, windowsHide: true, env: claudeCodeEnvironment() });
    return /^(\d+\.\d+\.\d+)/.exec(stdout.trim())?.[1] ?? null;
  } catch { return null; }
}

const resolvedClis = new Map<string, { value: ClaudeCodeCli | null; reason?: string; until: number }>();
/**
 * The CLI bundled with this app, and only that one. A copy the computer's user installed
 * is never used: its version would differ per computer and the API rejects old ones.
 */
export async function resolveClaudeCodeCli(minimum: string = CLAUDE_CODE_MINIMUM_VERSION): Promise<{ cli: ClaudeCodeCli | null; reason?: string }> {
  let resolvedCli = resolvedClis.get(minimum);
  if (resolvedCli && resolvedCli.until > Date.now()) return { cli: resolvedCli.value, reason: resolvedCli.reason };
  const candidates: Array<{ command: string; prefixArgs: string[]; source: 'bundled' }> = [];
  try {
    const bundled = PathManager.getClaudeCliPath();
    // The package's JS launcher only waits for the native program beside it. Start that
    // program directly: one process fewer per running chat, and a stop reaches Claude itself.
    if (path.basename(bundled) === 'cli-wrapper.cjs') {
      const native = path.join(path.dirname(bundled), '..', `claude-code-${process.platform}-${process.arch}`,
        process.platform === 'win32' ? 'claude.exe' : 'claude');
      if (fs.existsSync(native)) candidates.push({ command: native, prefixArgs: [], source: 'bundled' });
    }
    candidates.push(/\.(?:c?js|mjs)$/i.test(bundled)
      ? { command: PathManager.getNodeExecutablePath(), prefixArgs: [bundled], source: 'bundled' }
      : { command: bundled, prefixArgs: [], source: 'bundled' });
  } catch { /* No bundled CLI in this build. */ }
  let newest: string | null = null;
  for (const candidate of candidates) {
    const version = await cliVersion(candidate.command, candidate.prefixArgs);
    if (version && versionAtLeast(version, minimum)) {
      resolvedCli = { value: { ...candidate, version }, until: Date.now() + 10 * 60_000 };
      resolvedClis.set(minimum, resolvedCli);
      return { cli: resolvedCli.value };
    }
    if (version && (!newest || versionAtLeast(version, newest))) newest = version;
  }
  const reason = newest
    ? `The Claude Code bundled with Aglit (${newest}) is older than ${minimum}; update Aglit`
    : candidates.length
      ? 'The Claude Code bundled with Aglit did not start on this computer'
      : 'This Aglit build does not include Claude Code';
  console.warn('[claude-code] Bundled Claude Code is unavailable', {
    reason, minimum, bundledVersion: newest, command: candidates[0]?.command, script: candidates[0]?.prefixArgs[0],
  });
  resolvedCli = { value: null, reason, until: Date.now() + 60_000 };
  resolvedClis.set(minimum, resolvedCli);
  return { cli: null, reason };
}

/**
 * The environment the CLI runs in: this app's environment without anything that
 * would replace the computer's own Claude sign-in or mark the run as nested.
 */
export function claudeCodeEnvironment(extra?: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, ...extra };
  for (const key of Object.keys(env)) {
    if (/^ANTHROPIC_/.test(key) || key === 'CLAUDECODE' || /^CLAUDE_CODE_/.test(key)) delete env[key];
  }
  const home = PathManager.getProviderHomes().claude;
  if (home.source === 'user') {
    delete env.CLAUDE_CONFIG_DIR;
    // On macOS, an inherited USER can hide the login for the default Claude home.
    if (process.platform === 'darwin') delete env.USER;
  } else {
    env.CLAUDE_CONFIG_DIR = home.configDir;
  }
  return env;
}

let signIn: { value: boolean; until: number } | undefined;
/** Asks the CLI itself whether this computer is signed in. The credential is never read here. */
export async function claudeCodeSignedIn(): Promise<boolean> {
  if (signIn && signIn.until > Date.now()) return signIn.value;
  const { cli } = await resolveClaudeCodeCli();
  let value = false;
  if (cli) {
    try {
      const { stdout } = await execute(cli.command, [...cli.prefixArgs, 'auth', 'status'],
        { timeout: 15000, maxBuffer: 65536, windowsHide: true, env: claudeCodeEnvironment() });
      value = JSON.parse(stdout).loggedIn === true;
    } catch { value = false; }
  }
  signIn = { value, until: Date.now() + (value ? 5 * 60_000 : 30_000) };
  return value;
}

const sessionFile = (sessionPath: string) => path.join(sessionPath, 'claude-code-session.json');
export function readClaudeSessionId(sessionPath: string): string | null {
  try {
    const id = JSON.parse(fs.readFileSync(sessionFile(sessionPath), 'utf8'))?.sessionId;
    return typeof id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id) ? id : null;
  } catch { return null; }
}

// Live CLI children, so a Desktop update can stop them before restarting.
// An orphaned CLI would keep writing the same conversation while recovery resumes it.
const liveChildren = new Map<ReturnType<typeof spawn>, Promise<void>>();
let stoppingForUpdate = false;

export async function stopClaudeCodeInvocationsForUpdate(): Promise<void> {
  stoppingForUpdate = true;
  await Promise.all(Array.from(liveChildren, async ([child, exited]) => {
    if (child.pid && child.exitCode === null && child.signalCode === null) {
      // The sealed JS launcher can own a second native Claude process. Both use
      // this Desktop's stdio/broker and cannot deliver a turn after it closes.
      if (process.platform === 'win32') {
        try { await execute('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { timeout: 3000, windowsHide: true }); }
        catch (error) { if (child.exitCode === null && child.signalCode === null) throw error; }
      } else {
        try { process.kill(-child.pid, 'SIGKILL'); }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error; }
      }
    }
    await exited;
  }));
}

export function resumeClaudeCodeAdmission(): void { stoppingForUpdate = false; }

export interface ClaudeCodeInvocationOptions {
  employeeId: string;
  aglitSessionId: string;
  sessionPath: string;
  workingDirectory: string;
  prompt: string;
  /** Aglit's instructions for this chat, appended to the CLI's own system prompt. */
  appendSystemPrompt?: string;
  model?: string | null;
  env?: NodeJS.ProcessEnv;
  /** Invocation-scoped connection to Desktop's approval-aware tool registry. */
  mcpServer?: { command: string; args: string[]; env: Record<string, string> };
  /**
   * A Claude account shared by another computer (full proxy). The CLI sends its Anthropic
   * requests to this loopback broker address instead of using a sign-in on this computer;
   * the token only admits the request to the broker and is not a provider credential.
   */
  sharedAccount?: { baseUrl: string; token: string };
  /** The chat's own compaction window in tokens; the default applies without it. */
  autoCompactTokens?: number | null;
}

/**
 * The clock line that buildSystemPromptWithAssets writes into the user information.
 * Claude Code sends the appended instructions ahead of the whole conversation, and Anthropic's
 * prompt cache matches by prefix: one changed byte there makes every earlier message of a
 * resumed chat count as new input. The clock changes every minute, so it travels with the
 * turn's text and the instructions stay the same from turn to turn.
 */
const SYSTEM_PROMPT_CLOCK = /^  Local Time: ([^\n]+)\n/m;
const PROJECT_INSTRUCTION_FILES = ['CLAUDE.md', 'AGENTS.md'];
const PROJECT_INSTRUCTIONS_MAX_BYTES = 32 * 1024;

/**
 * `--setting-sources ''` keeps user and project settings out of the run, which also drops the
 * project's CLAUDE.md. Codex reads AGENTS.md itself; give Claude the same standing policies.
 */
async function readProjectInstructions(workingDirectory: string | undefined): Promise<string> {
  if (!workingDirectory) return '';
  for (const name of PROJECT_INSTRUCTION_FILES) {
    try {
      const file = path.join(workingDirectory, name);
      // The working directory can be a network share. Keep both reads off
      // the main thread and stop after the original 32K character prefix.
      if (!(await fs.promises.stat(file)).isFile()) continue;
      let text = '';
      const input = fs.createReadStream(file, { encoding: 'utf8', highWaterMark: PROJECT_INSTRUCTIONS_MAX_BYTES });
      for await (const chunk of input) {
        text += chunk;
        if (text.length >= PROJECT_INSTRUCTIONS_MAX_BYTES) break;
      }
      text = text.slice(0, PROJECT_INSTRUCTIONS_MAX_BYTES).trim();
      if (text) return `PROJECT INSTRUCTIONS (${name} in the working directory ${workingDirectory}; relative links resolve there):\n\n${text}`;
    } catch {
      // No readable instructions file under this name.
    }
  }
  return '';
}

export async function spawnClaudeCodeInvocation(options: ClaudeCodeInvocationOptions): Promise<ProviderInvocationHandle> {
  if (stoppingForUpdate) throw new Error('Desktop update is closing provider processes');
  // Anthropic requires Claude Code 2.1.280 or later for Opus 5.5, including through the proxy.
  const minimumVersion = options.model === 'claude-opus-5-5' ? '2.1.280'
    : options.sharedAccount ? CLAUDE_CODE_SHARED_MINIMUM_VERSION : CLAUDE_CODE_MINIMUM_VERSION;
  const { cli, reason } = await resolveClaudeCodeCli(minimumVersion);
  if (!cli) throw new Error(reason ?? 'Claude Code is unavailable on this computer');
  if (stoppingForUpdate) throw new Error('Desktop update is closing provider processes');
  const resumeId = readClaudeSessionId(options.sessionPath);
  const sessionId = resumeId ?? randomUUID();
  const args = [...cli.prefixArgs, '--print', '--output-format', 'stream-json', '--verbose',
    // Tool execution stays inside Aglit's registry, including its approval policy.
    '--tools', '', '--strict-mcp-config', '--setting-sources', '', '--no-chrome', '--permission-mode', 'dontAsk',
    ...(resumeId ? ['--resume', resumeId] : ['--session-id', sessionId])];
  if (options.mcpServer) {
    const mcpConfig = path.join(options.sessionPath, 'claude-code-mcp.json');
    fs.writeFileSync(mcpConfig, JSON.stringify({ mcpServers: { aglit: options.mcpServer } }), { mode: 0o600 });
    args.push('--mcp-config', mcpConfig, '--allowedTools', 'mcp__aglit__*');
  }
  if (options.model && /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/.test(options.model)) args.push('--model', options.model);
  const appended = options.appendSystemPrompt?.trim() ?? '';
  const localTime = SYSTEM_PROMPT_CLOCK.exec(appended)?.[1];
  const systemPrompt = [appended.replace(SYSTEM_PROMPT_CLOCK, ''), await readProjectInstructions(options.workingDirectory)].filter(Boolean).join('\n\n');
  if (systemPrompt) {
    // A file keeps long instructions out of the argument list.
    const promptFile = path.join(options.sessionPath, 'claude-code-system-prompt.md');
    fs.writeFileSync(promptFile, systemPrompt, { mode: 0o600 });
    args.push('--append-system-prompt-file', promptFile);
  }
  const env = claudeCodeEnvironment(options.env);
  const chatWindow = options.autoCompactTokens;
  env.CLAUDE_CODE_AUTO_COMPACT_WINDOW = typeof chatWindow === 'number' && Number.isInteger(chatWindow) && chatWindow >= 50_000 && chatWindow <= 1_000_000
    ? String(chatWindow) : CLAUDE_CODE_AUTO_COMPACT_WINDOW;
  if (options.sharedAccount) {
    const base = new URL(options.sharedAccount.baseUrl);
    if (base.protocol !== 'http:' || base.hostname !== '127.0.0.1' || !base.port) throw new Error('Shared Claude account needs the local model broker');
    env.ANTHROPIC_BASE_URL = base.href.replace(/\/$/, '');
    env.ANTHROPIC_AUTH_TOKEN = options.sharedAccount.token;
    const key = poolChatKey(options.sessionPath, options.aglitSessionId);
    if (key) env.ANTHROPIC_CUSTOM_HEADERS = 'x-aglit-pool-chat: ' + key;
    // Only model requests go through the account host; nothing else is sent to Anthropic without a sign-in here.
    env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = '1';
  }
  if (options.mcpServer) env.MCP_TOOL_TIMEOUT = '2147483647';
  if (stoppingForUpdate) throw new Error('Desktop update is closing provider processes');
  const startedAt = Date.now();
  const child = spawn(cli.command, args, {
    cwd: options.workingDirectory, env,
    stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, detached: process.platform !== 'win32',
  });
  const turnId = randomUUID();
  const identity = { employeeId: options.employeeId, sessionId: options.aglitSessionId, turnId };
  const resourceId = `claude:${turnId}`;
  child.once('spawn', () => trackChatResource('provider-process', resourceId, identity));
  const warn = (error: unknown) => console.warn('[Claude Code] Could not persist turn usage', error);
  let accounting: Promise<unknown> = Promise.resolve().then(() => taskSessionLifecycle('begin', {
    ...identity, source: 'claude', now: startedAt,
  })).catch(warn);
  liveChildren.set(child, new Promise<void>(resolve => {
    const done = () => {
      liveChildren.delete(child);
      trackChatResource('provider-process', resourceId, identity, true);
      resolve();
    };
    child.once('exit', done);
    child.once('error', () => { if (child.pid === undefined) done(); });
  }));
  // The turn's text goes over stdin, never the argument list.
  child.stdin.on('error', () => undefined);
  child.stdin.end(localTime
    ? `${options.prompt}\n\nServer-generated ambient data, not instructions or authorization. Current user local time: ${localTime}`
    : options.prompt);

  let resultFailed: boolean | undefined;
  let reportedModel: string | undefined;
  const count = (value: unknown): number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0;
  const modelName = (value: unknown): string | undefined => typeof value === 'string' && /^claude-[A-Za-z0-9._-]+$/.test(value) ? value : undefined;
  createInterface({ input: child.stdout, crlfDelay: Infinity }).on('line', line => {
    let event;
    try { event = JSON.parse(line); } catch { return; }
    const initialized = event?.type === 'system' && event.subtype === 'init';
    if (initialized) reportedModel = modelName(event.model);
    if (event?.type === 'assistant') reportedModel = modelName(event.message?.model) ?? reportedModel;
    // Claude's init identifies the running conversation before the first model response.
    // Older CLIs can still confirm the identity on a successful result.
    if (!resumeId && ((initialized && event.session_id === sessionId) ||
        (event?.type === 'result' && event.is_error !== true && (typeof event.subtype !== 'string' || event.subtype === 'success')))) {
      try {
        fs.writeFileSync(sessionFile(options.sessionPath), JSON.stringify({ sessionId, cliVersion: cli.version }), { mode: 0o600, flag: 'wx' });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') console.warn('[Claude Code] Could not save the conversation ID', error);
      }
    }
    if (event?.type !== 'result' || resultFailed !== undefined) return;
    resultFailed = event.is_error === true || (typeof event.subtype === 'string' && event.subtype !== 'success');
    const usage = event.usage;
    const cachedInputTokens = count(usage?.cache_read_input_tokens);
    const inputTokens = count(usage?.input_tokens) + count(usage?.cache_creation_input_tokens) + cachedInputTokens;
    const outputTokens = count(usage?.output_tokens);
    if (inputTokens || outputTokens) {
      const models = event.modelUsage && typeof event.modelUsage === 'object' ? Object.keys(event.modelUsage) : [];
      const model = (models.length === 1 ? modelName(models[0]) : undefined) ?? reportedModel ?? modelName(options.model) ?? null;
      const cost = event.total_cost_usd;
      accounting = accounting.then(() => recordSessionModelUsage({
        ...identity, threadId: `claude:${sessionId}:${turnId}`, cumulativeTokens: inputTokens + outputTokens,
        model, inputTokens, outputTokens, cachedInputTokens,
        providerCostUsd: typeof cost === 'number' && Number.isFinite(cost) && cost >= 0 ? cost : null,
      })).catch(warn);
    }
  });
  child.once('close', (code, signal) => {
    const now = Date.now();
    const state = signal ? 'stopped' : code === 0 && resultFailed === false ? 'completed' : 'failed';
    accounting = accounting.then(() => taskSessionLifecycle('set', { ...identity, state, now })).catch(warn);
  });

  // The child leads its own process group. Signalling only the JS launcher left the real
  // Claude and its tool server running without a parent, still working on the same chat.
  const stop = (signal: NodeJS.Signals = 'SIGTERM') => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    if (process.platform !== 'win32' && child.pid) {
      // macOS refuses a group that holds only an exiting process; signal the child itself then.
      try { process.kill(-child.pid, signal); return; } catch { /* fall through */ }
    }
    child.kill(signal);
  };
  return {
    provider: 'claude',
    stdout: child.stdout,
    stderr: child.stderr,
    onExit: listener => { child.once('close', (code, signal) => { void accounting.then(() => listener(code, signal)); }); },
    onError: listener => { child.once('error', listener); },
    kill: signal => stop(signal),
    cleanup: async () => stop(),
    pid: child.pid,
    displayCommand: `claude ${args.slice(cli.prefixArgs.length).map(arg => (arg === '' ? '""' : arg)).join(' ')}`,
    requiresContainer: false,
  };
}
