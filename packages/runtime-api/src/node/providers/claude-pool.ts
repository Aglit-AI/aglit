import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RuntimeApi } from '@aglit-ai/types';
import { NativeProviderError, nativePrompt, nativeResponse, readReply } from './native-responses';

// A CLI error or JSON parse exception can include the prompt. Return only local
// reason codes, never provider text, stderr, paths or command arguments.
export function claudeFailureReason(error: unknown): string | undefined {
  if (error instanceof NativeProviderError) return error.reason;
  if (!(error instanceof Error)) return;
  const code = (error as NodeJS.ErrnoException).code;
  if (code && ['EACCES', 'ENOENT', 'ENOSPC', 'EMFILE', 'EAGAIN', 'EPERM', 'E2BIG',
    'ERR_CHILD_PROCESS_STDIO_MAXBUFFER'].includes(code)) return code.toLowerCase();
  if (error instanceof SyntaxError) return 'cli_invalid_json';
  if (error instanceof TypeError) return 'type_error';
}

// Claude Code can exit with a status-less error when the host is signed out.
// Confirm with the same CLI and home. A failed probe alone says nothing about the login.
function signedOut(command: string, prefixArgs: readonly string[], cwd: string,
  env: NodeJS.ProcessEnv, signal: AbortSignal): Promise<boolean> {
  return new Promise(resolve => {
    execFile(command, [...prefixArgs, 'auth', 'status', '--json'],
      { cwd, env, signal, timeout: 5000, maxBuffer: 65536, windowsHide: true }, (err, stdout) => {
        // The CLI exits 1 with a JSON status when signed out. Never log account details.
        if (signal.aborted || (err && err.code !== 1)) return resolve(false);
        try {
          const status = JSON.parse(stdout);
          resolve(status?.loggedIn === false && status.authMethod === 'none');
        } catch { resolve(false); }
      });
  });
}

let active = 0;
// The desktop resolver may supply its sealed Node launcher and wrapper path.
// Neither the executable nor its launcher prefix comes from the request.
export async function dispatchClaudePool(command: string, body: RuntimeApi.ModelResponseRequest,
  caller: AbortSignal, prefixArgs: readonly string[] = []): Promise<Response> {
  if (!/^claude-[a-z0-9.-]+$/.test(body.model) || body.previous_response_id)
    return Response.json({ error: 'Claude requires the selected model and full conversation.' }, { status: 400 });
  if (active >= 8) return Response.json({ error: 'Claude pool is busy.' }, { status: 503 });
  const { prompt, tools, toolRequired } = nativePrompt(body);
  active++;
  let cwd: string | undefined;
  try {
    cwd = await mkdtemp(join(tmpdir(), 'aglit-claude-pool-'));
    const args = [...prefixArgs, '-p', '--restricted', '--tools', '', '--no-chrome', '--disable-slash-commands',
      '--setting-sources', '', '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}',
      '--no-session-persistence', '--model', body.model, '--output-format', 'json'];
    const signal = AbortSignal.any([caller, AbortSignal.timeout(90000)]);
    const env = { HOME: process.env.HOME, PATH: process.env.PATH };
    const output = await new Promise<string>((resolve, reject) => {
      const child = execFile(command, args, { cwd, env,
        signal, maxBuffer: 8 * 1024 * 1024 }, (err, stdout) => {
        if (signal.aborted) {
          reject(new NativeProviderError(caller.aborted ? 'cancelled' : 'timeout', 'Claude process unavailable'));
        } else if (err && (!stdout || typeof err.code !== 'number')) {
          const reason = claudeFailureReason(err) ?? (err.signal ? 'cli_killed' :
            typeof err.code === 'number' ? 'cli_exit_' + err.code : 'cli_spawn_failed');
          reject(new NativeProviderError(reason, 'Claude process unavailable'));
        } else resolve(stdout);
      });
      child.stdin?.on('error', () => {});
      child.stdin?.end(prompt);
    });
    const result = JSON.parse(output);
    if (result?.type !== 'result') throw new NativeProviderError('cli_missing_result', 'Claude result unavailable');
    if (result.is_error) {
      const status = result.api_error_status ?? (result.error === 'rate_limit' ? 429 : undefined);
      if (status == null && await signedOut(command, prefixArgs, cwd, env, signal)) {
        return Response.json({ error: {
          code: 'claude_sign_in_required', fallback_allowed: false,
          message: 'The account owner needs to sign in to Claude Code on the computer serving this model.',
        } }, { status: 403 });
      }
      if (status === 429) {
        // Report only an explicit category, never the prompt, account or provider text.
        const detail = typeof result.result === 'string' ? result.result.slice(0, 2048) : '';
        const reason = result.error?.details?.error_code === 'enforced_spend_limit_reached' ||
          /monthly API usage threshold/i.test(detail) ? 'spend_limit' :
          /hit your weekly limit/i.test(detail) ? 'weekly_limit' :
          /(?:requests|tokens) per minute/i.test(detail) ? 'per_minute_limit' : 'unspecified';
        console.warn('[ClaudePool] Claude Code refused a request', { status, reason });
      }
      return Response.json({ error: { code: status === 429 ? 'rate_limit_exceeded' : 'claude_request_failed',
        message: status === 429 ? 'The Claude account reached its provider quota.' : 'Claude could not complete the request.' } },
        { status: Number.isInteger(status) && status >= 400 && status <= 599 ? status : 502 });
    }
    const u = result.usage;
    const counts = [u?.input_tokens, u?.cache_creation_input_tokens ?? 0, u?.cache_read_input_tokens ?? 0, u?.output_tokens];
    if (!counts.every(n => Number.isSafeInteger(n) && n >= 0) || !counts.some(n => n > 0))
      throw new NativeProviderError('invalid_usage', 'Claude output or usage unavailable');
    if (typeof result.result !== 'string' || !result.result.trim())
      throw new NativeProviderError('empty_output', 'Claude output or usage unavailable');
    const input = counts[0] + counts[1] + counts[2];
    const reply = readReply(result.result, tools, toolRequired);
    return nativeResponse(body, reply.text, reply.tool, { input_tokens: input, output_tokens: counts[3], total_tokens: input + counts[3] });
  } finally {
    active--;
    if (cwd) await rm(cwd, { recursive: true, force: true });
  }
}
