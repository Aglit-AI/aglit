import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { macSystemPromptSource } from './mac-system-prompt-source';

type Result = { status: string; challenge_id?: string; expires_at?: string;
  prompt?: { pid: number; window_id: number; text: string; buttons: string[]; requires_authentication: boolean; allowed_responses: ('allow_once' | 'deny')[] };
  response?: 'allow_once' | 'deny' };
type NativeResult = Result & { fingerprint?: string; decision?: 'allow_once' | 'deny' };
type Worker = {
  child: ChildProcessWithoutNullStreams; stopped: boolean;
  next?: { resolve(value: NativeResult): void; timer: ReturnType<typeof setTimeout> };
  stop(): void; removeAbort?: () => void;
};
type Challenge = { worker: Worker; fingerprint: string; scope: string; expires: number; timer: ReturnType<typeof setTimeout> };
const lifetimeMs = 45_000;
const statuses = new Set(['pending', 'no_prompt', 'ambiguous_prompt', 'unsupported_prompt',
  'accessibility_unavailable', 'native_unavailable', 'invalid_input', 'stale_challenge',
  'response_unconfirmed', 'responded', 'authentication_required']);

/** Only the existing unrestricted computer authorization may reach this service.
 * The native child retains the original AX window/button objects until one response or expiry. */
export class SystemPromptService {
  private challenges = new Map<string, Challenge>();
  private workers = new Map<string, Worker>();

  close(scope?: string): void {
    for (const [key, worker] of this.workers) {
      if (scope === undefined || scope === key) { this.workers.delete(key); worker.stop(); }
    }
    for (const [id, challenge] of this.challenges) {
      if (scope === undefined || challenge.scope === scope) {
        this.challenges.delete(id); clearTimeout(challenge.timer); challenge.worker.stop();
      }
    }
  }

  private start(): Worker {
    const child = spawn('/usr/bin/osascript', ['-l', 'JavaScript', '-e', macSystemPromptSource],
      { stdio: 'pipe', env: { HOME: process.env.HOME, PATH: '/usr/bin:/bin:/usr/sbin:/sbin' } });
    let output = '';
    const worker: Worker = {
      child, stopped: false,
      stop() {
        if (worker.stopped) return;
        worker.stopped = true; worker.removeAbort?.();
        if (worker.next) {
          clearTimeout(worker.next.timer); worker.next.resolve({ status: 'native_unavailable' }); worker.next = undefined;
        }
        child.stdin.destroy();
        if (child.exitCode === null && child.signalCode === null) {
          child.kill('SIGTERM');
          const kill = setTimeout(() => {
            if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
          }, 2000);
          kill.unref(); child.once('close', () => clearTimeout(kill));
        }
      },
    };
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', bytes => {
      output += bytes.toString('utf8');
      if (output.length > 24_000 || !worker.next) { worker.stop(); return; }
      const newline = output.indexOf('\n');
      if (newline < 0) return;
      const line = output.slice(0, newline); output = output.slice(newline + 1);
      let value: NativeResult;
      try { value = JSON.parse(line); }
      catch { worker.stop(); return; }
      if (!value || !statuses.has(value.status) || output.length) { worker.stop(); return; }
      const pending = worker.next; worker.next = undefined; clearTimeout(pending.timer); pending.resolve(value);
    });
    // Never log OS diagnostic text or input values.
    child.stderr.resume();
    child.stdin.on('error', () => worker.stop());
    child.once('error', () => worker.stop());
    child.once('close', () => worker.stop());
    return worker;
  }

  private send(worker: Worker, value: object): Promise<NativeResult> {
    if (worker.stopped || worker.next) return Promise.resolve({ status: 'native_unavailable' });
    return new Promise(resolve => {
      worker.next = { resolve, timer: setTimeout(() => worker.stop(), 10_000) };
      const json = JSON.stringify(value).replace(/[\u007f-\uffff]/g,
        character => '\\u' + character.charCodeAt(0).toString(16).padStart(4, '0'));
      worker.child.stdin.write(json + '\n');
    });
  }

  async execute(args: Record<string, unknown>, scope: string, authorize: () => Promise<void>,
    signal?: AbortSignal): Promise<Result> {
    const inspect = args.action === 'inspect_system_prompt';
    const allowed = ['action', 'x_aglit_ai_tool_reason', 'x_aglit_ai_risk_score',
      'x_aglit_ai_approval_request', 'x_aglit_ai_tool_approval_image',
      ...(!inspect ? ['challenge_id', 'response'] : [])];
    if (!scope || !['inspect_system_prompt', 'respond_system_prompt'].includes(String(args.action)) ||
        Object.keys(args).some(key => !allowed.includes(key)) ||
        (!inspect && (typeof args.challenge_id !== 'string' ||
          !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(args.challenge_id) || !['allow_once', 'deny'].includes(String(args.response))))) {
      return { status: 'invalid_input' };
    }
    await authorize(); signal?.throwIfAborted();
    if (process.platform !== 'darwin') {
      return { status: process.platform === 'win32' ? 'secure_desktop_unavailable' : 'platform_unavailable' };
    }
    if (!inspect) {
      const id = args.challenge_id as string, challenge = this.challenges.get(id);
      if (!challenge || challenge.scope !== scope || challenge.expires <= Date.now() || challenge.worker.stopped) {
        return { status: 'stale_challenge' };
      }
      // Consume before any await/write. Concurrent requests and retries cannot press twice.
      this.challenges.delete(id); clearTimeout(challenge.timer);
      const abort = () => challenge.worker.stop();
      signal?.addEventListener('abort', abort, { once: true });
      try {
        await authorize(); signal?.throwIfAborted();
        const result = await this.send(challenge.worker, { action: 'respond',
          fingerprint: challenge.fingerprint, decision: args.response });
        return result.status === 'native_unavailable' ? { status: 'response_unconfirmed' } : { status: result.status, response: result.decision };
      } finally { signal?.removeEventListener('abort', abort); challenge.worker.stop();
        if (this.workers.get(scope) === challenge.worker) this.workers.delete(scope);
      }
    }
    this.close(scope);
    if (this.workers.size >= 8) return { status: 'native_busy' };
    const worker = this.start(), abort = () => {
      if (this.workers.get(scope) === worker) this.close(scope); else worker.stop();
    };
    this.workers.set(scope, worker);
    worker.removeAbort = () => signal?.removeEventListener('abort', abort);
    signal?.addEventListener('abort', abort, { once: true });
    try {
      const result = await this.send(worker, { action: 'inspect' });
      signal?.throwIfAborted();
      if (result.status !== 'pending') return { status: result.status };
      if (!result.prompt || typeof result.fingerprint !== 'string' ||
          result.fingerprint.length > 8192 || worker.stopped) return { status: 'native_unavailable' };
      await authorize(); signal?.throwIfAborted();
      if (worker.stopped || this.workers.get(scope) !== worker) return { status: 'native_unavailable' };
      const id = randomUUID(), expires = Date.now() + lifetimeMs;
      const timer = setTimeout(() => {
        this.challenges.delete(id); worker.stop();
        if (this.workers.get(scope) === worker) this.workers.delete(scope);
      }, lifetimeMs);
      timer.unref();
      this.challenges.set(id, { worker, fingerprint: result.fingerprint, scope, expires, timer });
      return { status: 'pending', challenge_id: id, expires_at: new Date(expires).toISOString(), prompt: result.prompt };
    } finally {
      if (![...this.challenges.values()].some(entry => entry.worker === worker)) {
        worker.stop(); if (this.workers.get(scope) === worker) this.workers.delete(scope);
      }
    }
  }
}
