import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { macSystemPromptProgram } from './mac-system-prompt-program';
import { windowsSystemPromptProgram } from './windows-system-prompt-program';
import { requestWindowsSystemPromptBroker } from './windows-system-prompt-broker';

type Scope = { agentId: string; sessionId: string };
type Response = 'allow_once' | 'deny';
type NativeRequest = { operation: 'inspect' } | { operation: 'respond'; expected: string; response: Response };
type NativeResult =
  | { status: 'prompt'; identity: string; kind: 'keychain_access' | 'elevation'; summary: string }
  | { status: 'none' | 'responded' }
  | { status: 'unavailable'; reason: string; stage?: string; nativeError?: number };
type Challenge = { scope: string; identity: string; expires: number };

const reasons = new Set(['secure_desktop_unavailable', 'accessibility_permission_required',
  'credential_required', 'unsupported_prompt', 'ambiguous_prompt', 'prompt_changed',
  'prompt_dismissal_unverified', 'native_helper_unavailable', 'unsupported_platform']);

/** Fixed, first-party programs only. No executable, code, selectors or credentials
 * from a tool call reach either interpreter. Native identity stays in this process. */
async function nativeRequest(request: NativeRequest, signal?: AbortSignal): Promise<NativeResult> {
  signal?.throwIfAborted();
  if (process.platform !== 'darwin' && process.platform !== 'win32') {
    return { status: 'unavailable', reason: 'unsupported_platform' };
  }
  const mac = process.platform === 'darwin';
  const executable = mac ? '/usr/bin/osascript' : 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
  const args = mac ? ['-l', 'JavaScript', '-e', macSystemPromptProgram, JSON.stringify(request)] :
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-STA', '-EncodedCommand',
      Buffer.from(windowsSystemPromptProgram, 'utf16le').toString('base64')];
  const env = { ...process.env };
  // A PowerShell 7 controller's module path cannot load the Windows PowerShell
  // signature module. Let the system interpreter select its own modules.
  if (!mac) for (const key of Object.keys(env)) if (key.toLowerCase() === 'psmodulepath') delete env[key];
  const raw = await new Promise<string>((resolve, reject) => {
    const child = execFile(executable, args, { timeout: 12000, maxBuffer: 32768,
      windowsHide: true, signal, env }, (error, stdout) => {
      if (error) reject(new Error('Native system prompt helper unavailable.'));
      else resolve(String(stdout));
    });
    child.stdin?.on('error', () => {});
    child.stdin?.end(mac ? undefined : JSON.stringify(request));
  });
  let value = JSON.parse(raw);
  if (!mac && value?.status === 'unavailable' && value.reason === 'secure_desktop_unavailable') {
    value = await requestWindowsSystemPromptBroker(request, signal) ?? value;
  }
  const keys = Object.keys(value).sort().join(',');
  if (keys === 'status' && ['none', 'responded'].includes(value.status)) return value;
  if (keys === 'reason,status' && value.status === 'unavailable' && reasons.has(value.reason)) return value;
  if (['reason,stage,status', 'nativeError,reason,stage,status'].includes(keys) &&
      value.status === 'unavailable' && reasons.has(value.reason) &&
      ['desktop_access', 'window_inventory', 'process_identity', 'accessibility_tree', 'dialog_layout',
        'control_pattern', 'invoke', 'dismissal', 'start', 'token', 'session', 'create', 'job', 'connect', 'result'].includes(value.stage) &&
      (value.nativeError === undefined || Number.isSafeInteger(value.nativeError))) return value;
  if (keys === 'identity,kind,status,summary' && value.status === 'prompt' &&
      ['keychain_access', 'elevation'].includes(value.kind) && typeof value.identity === 'string' &&
      value.identity.length > 0 && value.identity.length <= 16000 && typeof value.summary === 'string' &&
      value.summary.length > 0 && value.summary.length <= 2000) return value;
  throw new Error('Invalid native system prompt receipt.');
}

export class SystemPromptService {
  private challenges = new Map<string, Challenge>();
  private busy = false;
  private generation = 0;
  private active?: { scope: string; abort: AbortController };
  private closed = false;

  close(scope?: Scope): void {
    if (!scope || this.active?.scope === JSON.stringify([scope.agentId, scope.sessionId])) {
      this.generation++;
      this.active?.abort.abort();
    }
    if (!scope) { this.closed = true; this.challenges.clear(); return; }
    this.clearScope(scope);
  }

  private clearScope(scope: Scope): void {
    const key = JSON.stringify([scope.agentId, scope.sessionId]);
    for (const [id, challenge] of this.challenges) if (challenge.scope === key) this.challenges.delete(id);
  }

  async execute(scope: Scope, args: Record<string, unknown>, authorize: () => Promise<void>, signal?: AbortSignal) {
    const platform = process.platform === 'darwin' ? 'mac' : process.platform === 'win32' ? 'windows' : 'unsupported';
    const failure = (reason: string) => ({ success: false, platform, reason });
    // Validate independently of the tool registry, before consuming a challenge
    // or launching native code. Approval metadata remains the registry's concern.
    const fields = args.action === 'inspect_system_prompt' ? ['action'] : ['action', 'challenge_id', 'response'];
    if (!scope.agentId || !scope.sessionId || Object.keys(args).some(key => !fields.includes(key)) ||
        !['inspect_system_prompt', 'respond_system_prompt'].includes(String(args.action)) ||
        (args.action === 'respond_system_prompt' && (typeof args.challenge_id !== 'string' ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(args.challenge_id) ||
        typeof args.response !== 'string' || !['allow_once', 'deny'].includes(args.response)))) throw new Error('Invalid system prompt request.');
    if (this.closed) return failure('system_prompt_closed');
    if (this.busy) return failure('system_prompt_busy');
    this.busy = true;
    const generation = this.generation;
    const key = JSON.stringify([scope.agentId, scope.sessionId]);
    const active = this.active = { scope: key, abort: new AbortController() };
    signal = signal ? AbortSignal.any([signal, active.abort.signal]) : active.abort.signal;
    let authorizationDenied = false;
    const assertAuthorized = async () => {
      try { await authorize(); }
      catch (error) { authorizationDenied = true; throw error; }
    };
    try {
      await assertAuthorized(); signal?.throwIfAborted();
      if (generation !== this.generation) return failure('system_prompt_closed');
      const now = performance.now();
      // Bound memory without timers or disk persistence. Old IDs never revive.
      const challenge = typeof args.challenge_id === 'string' ? this.challenges.get(args.challenge_id) : undefined;
      for (const [id, entry] of this.challenges) if (entry.expires <= now) this.challenges.delete(id);
      if (args.action === 'respond_system_prompt') {
        if (!challenge || challenge.scope !== key) return failure('invalid_challenge');
        this.challenges.delete(args.challenge_id as string);
        if (challenge.expires <= now) return failure('challenge_expired');
        // Consume before input, including unsuccessful/cancelled attempts. The
        // helper freshly compares the original process/window/content itself.
        await assertAuthorized(); signal?.throwIfAborted();
        if (generation !== this.generation) return failure('system_prompt_closed');
        const result = await nativeRequest({ operation: 'respond', expected: challenge.identity,
          response: args.response as Response }, signal);
        signal.throwIfAborted();
        if (result.status !== 'responded') return result.status === 'unavailable' ?
          { ...failure(result.reason), native_stage: result.stage, native_error: result.nativeError } : failure('prompt_changed');
        return { success: true, platform, status: 'responded', response: args.response };
      }
      // Reinspection replaces this session's outstanding challenge.
      this.clearScope(scope);
      const result = await nativeRequest({ operation: 'inspect' }, signal);
      signal?.throwIfAborted();
      await assertAuthorized();
      if (generation !== this.generation) return failure('system_prompt_closed');
      if (result.status === 'unavailable') return { ...failure(result.reason), supported: false,
        native_stage: result.stage, native_error: result.nativeError };
      if (result.status === 'none') return { success: true, platform, status: 'no_prompt' };
      if (result.status !== 'prompt') throw new Error('Invalid native inspection receipt.');
      if (this.challenges.size >= 128) return failure('system_prompt_capacity');
      const id = randomUUID();
      this.challenges.set(id, { scope: key, identity: result.identity, expires: performance.now() + 30000 });
      return { success: true, platform, status: 'prompt', kind: result.kind, summary: result.summary,
        challenge_id: id, expires_in_seconds: 30, responses: ['allow_once', 'deny'] };
    } catch {
      return failure(signal?.aborted ? 'system_prompt_cancelled' :
        authorizationDenied ? 'authorization_denied' : 'native_helper_unavailable');
    } finally { this.active = undefined; this.busy = false; }
  }
}
