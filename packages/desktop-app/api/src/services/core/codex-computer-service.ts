import { spawn, type ChildProcessWithoutNullStreams } from 'child_process';
import { randomUUID } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { PathManager } from '../../utils/path-manager';
import { resolveCodexNativeCommand } from '../provider/codex-native-command';
import type { NativeRecord } from './browser/codex-browser-extension-service';

type Pending = { resolve: (value: any) => void; reject: (error: Error) => void; timer: NodeJS.Timeout };
type Runtime = {
  child: ChildProcessWithoutNullStreams; threadId: string; nativeSessionId: string; nextId: number;
  pending: Map<number, Pending>; buffer: string; queue: Promise<unknown>;
  activeTurn?: string; lastTurn?: string; idle?: NodeJS.Timeout; closed: boolean; browserOnly: boolean; queued: number;
  nativeTurnId: string;
  deniedRequest?: { method: string; connector?: string; tool?: string };
};

/** Native execution only. The registry owns authentication, approval and audit;
 * this service neither invokes a model nor imports a user's Codex credentials. */
export class CodexComputerService {
  private runtimes = new Map<string, Promise<Runtime>>();
  constructor(private readonly browserOnly = false) {}
  private key(agentId: string, sessionId: string): string {
    if (![agentId, sessionId].every(id => /^[a-zA-Z0-9_-]+$/.test(id))) {
      throw new Error('Native computer control requires an authenticated agent/session.');
    }
    return `${agentId}/${sessionId}`;
  }

  private send(runtime: Runtime, message: unknown): void {
    if (runtime.closed) throw new Error('Native computer runtime closed.');
    runtime.child.stdin.write(JSON.stringify(message) + '\n');
  }

  private request(runtime: Runtime, method: string, params: unknown): Promise<any> {
    const id = ++runtime.nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        runtime.pending.delete(id);
        this.terminate(runtime);
        reject(new Error('Native computer request timed out; execution was not retried.'));
      }, 35_000);
      runtime.pending.set(id, { resolve, reject, timer });
      try { this.send(runtime, { id, method, params }); }
      catch (error) { clearTimeout(timer); runtime.pending.delete(id); reject(error); }
    });
  }

  private receive(runtime: Runtime, message: any): void {
    if (message.method && message.id !== undefined) {
      const params = message.params ?? {}, meta = params._meta ?? {};
      let turn: any;
      try { turn = JSON.parse(meta['x-codex-turn-metadata']); } catch { /* deny */ }
      // Only access prompts for this exact already-approved registry execution.
      // Native filesystem/network grants and unknown request kinds remain denied.
      const access =
        (meta.connector_id === 'browser-use' && meta.tool_name === 'access_browser_origin' &&
          typeof meta.tool_params?.origin === 'string') ||
        (!runtime.browserOnly && meta.connector_id === 'computer-use' &&
          ['get_app_state', 'click', 'drag', 'scroll', 'select_text', 'set_value',
            'perform_secondary_action', 'paste', 'press_key', 'type_text', 'launch_app'].includes(meta.tool_name) &&
          typeof meta.tool_params?.app === 'string');
      const approved = message.method === 'mcpServer/elicitation/request' &&
        params.serverName === 'cua_repl' && params.mode === 'form' &&
        params.threadId === runtime.threadId && runtime.activeTurn &&
        turn?.session_id === runtime.nativeSessionId && turn?.turn_id === runtime.activeTurn && access;
      if (!approved) runtime.deniedRequest = { method: String(message.method),
        connector: typeof meta.connector_id === 'string' ? meta.connector_id : undefined,
        tool: typeof meta.tool_name === 'string' ? meta.tool_name : undefined };
      this.send(runtime, message.method === 'mcpServer/elicitation/request'
        ? { id: message.id, result: { action: approved ? 'accept' : 'decline' } }
        : { id: message.id, error: { code: -32601, message: 'Unsupported native request.' } });
      return;
    }
    const pending = runtime.pending.get(message.id);
    if (!pending) return;
    clearTimeout(pending.timer); runtime.pending.delete(message.id);
    if (message.error) pending.reject(new Error(message.error.message));
    else pending.resolve(message.result);
  }

  private terminate(runtime: Runtime): void {
    if (runtime.closed) return;
    runtime.closed = true;
    if (runtime.idle) clearTimeout(runtime.idle);
    for (const pending of runtime.pending.values()) {
      clearTimeout(pending.timer); pending.reject(new Error('Native computer runtime stopped.'));
    }
    runtime.pending.clear(); runtime.child.stdin.end();
    if (runtime.child.exitCode === null) runtime.child.kill('SIGTERM');
    const child = runtime.child;
    const timer = setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    }, 2000);
    timer.unref();
  }

  private async start(agentId: string, sessionId: string): Promise<Runtime> {
    const configured = process.env.AGLIT_CODEX_NATIVE_PLUGIN_SOURCE?.trim();
    const source = configured || [PathManager.getCodexConfigDir(), path.join(os.homedir(), '.codex')]
      .find(directory => fs.existsSync(path.join(directory, '.tmp', 'bundled-marketplaces', 'openai-bundled')));
    if (!source) throw new Error('Preinstalled native Codex plugin assets unavailable.');
    if (!path.isAbsolute(source)) throw new Error('Native plugin assets require an absolute path.');
    const marketplace = path.join(source, '.tmp', 'bundled-marketplaces', 'openai-bundled');
    if (!fs.statSync(marketplace).isDirectory()) throw new Error('Native Codex plugin assets unavailable.');
    const sessionPath = path.join(PathManager.getUserDataPath(), 'agents', agentId, 'sessions', sessionId);
    const home = path.join(sessionPath, this.browserOnly ? '.codex-browser' : '.codex-computer');
    fs.mkdirSync(home, { recursive: true, mode: 0o700 });
    for (const relative of ['.tmp/plugins', '.tmp/bundled-marketplaces/openai-bundled',
      'plugins/cache/openai-bundled/computer-use', 'plugins/cache/openai-bundled/unified-computer-use']) {
      const from = path.join(source, relative), to = path.join(home, relative);
      if (!fs.existsSync(from)) continue;
      fs.mkdirSync(path.dirname(to), { recursive: true, mode: 0o700 });
      if (!fs.existsSync(to)) fs.symlinkSync(from, to, 'dir');
    }
    const quoted = JSON.stringify(path.join(home, '.tmp', 'bundled-marketplaces', 'openai-bundled'));
    fs.writeFileSync(path.join(home, 'config.toml'),
      `approval_policy="on-request"\nsandbox_mode="read-only"\n[marketplaces.openai-bundled]\nsource_type="local"\nsource=${quoted}\n[plugins."unified-computer-use@openai-bundled"]\nenabled=true\n`, { mode: 0o600 });
    const cli = PathManager.getCodexCliPath();
    const args = /\.(c?js|mjs)$/.test(cli) ? [cli, 'app-server', '--stdio'] : ['app-server', '--stdio'];
    const command = resolveCodexNativeCommand(/\.(c?js|mjs)$/.test(cli)
      ? PathManager.getNodeExecutablePath() : cli, args, { ...process.env, CODEX_HOME: home });
    const child = spawn(command.command, command.args, {
      cwd: sessionPath, env: command.env, stdio: 'pipe', windowsHide: true,
    });
    const runtime: Runtime = { child, threadId: '', nativeSessionId: '', nextId: 0, pending: new Map(),
      buffer: '', queue: Promise.resolve(), closed: false, browserOnly: this.browserOnly, queued: 0,
      nativeTurnId: randomUUID() };
    child.stderr.on('data', () => {}); // Do not log native configuration or page content.
    child.on('error', () => this.terminate(runtime));
    child.on('exit', () => this.terminate(runtime));
    child.stdout.on('data', data => {
      runtime.buffer += data.toString();
      if (runtime.buffer.length > 32 * 1024 * 1024) { this.terminate(runtime); return; }
      let newline: number;
      while ((newline = runtime.buffer.indexOf('\n')) !== -1) {
        const line = runtime.buffer.slice(0, newline); runtime.buffer = runtime.buffer.slice(newline + 1);
        try { this.receive(runtime, JSON.parse(line)); }
        catch { this.terminate(runtime); return; }
      }
    });
    try {
      await this.request(runtime, 'initialize', { clientInfo: { name: 'aglit_codex_computer', version: '1' },
        capabilities: { experimentalApi: true, mcpServerOpenaiFormElicitation: true } });
      this.send(runtime, { method: 'initialized', params: {} });
      const scopePath = path.join(home, 'aglit-native-scope.json');
      const priorScopePath = path.join(home, 'aglit-native-thread.json');
      const storedPath = fs.existsSync(scopePath) ? scopePath : priorScopePath;
      if (fs.existsSync(storedPath)) {
        const stored = JSON.parse(fs.readFileSync(storedPath, 'utf8'));
        const id = stored.nativeSessionId ?? stored.threadId;
        if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(id)) {
          throw new Error('Invalid stored native scope binding.');
        }
        runtime.nativeSessionId = id;
      } else {
        runtime.nativeSessionId = randomUUID();
      }
      // No inference means no resumable rollout. The host owns a stable MCP scope,
      // independently of the temporary RPC thread; callers cannot supply either ID.
      fs.writeFileSync(scopePath, JSON.stringify({ nativeSessionId: runtime.nativeSessionId }), { mode: 0o600 });
      const thread = await this.request(runtime, 'thread/start', {
        cwd: sessionPath, ephemeral: true, approvalPolicy: 'on-request', sandbox: 'read-only' });
      runtime.threadId = thread.thread.id;
      return runtime;
    } catch (error) { this.terminate(runtime); throw error; }
  }

  async execute(agentId: string, sessionId: string, code: string, title: string,
    signal?: AbortSignal, captureOnly = false): Promise<{ result: NativeRecord; invocationId: string }> {
    const key = this.key(agentId, sessionId);
    if (signal?.aborted) throw new Error('Native computer execution cancelled.');
    let entry = this.runtimes.get(key);
    if (!entry) {
      if (this.runtimes.size >= 8) throw new Error('Native runtime capacity reached; close an idle runtime.');
      entry = this.start(agentId, sessionId); this.runtimes.set(key, entry);
    }
    let runtime: Runtime;
    try { runtime = await entry; } catch (error) { this.runtimes.delete(key); throw error; }
    if (signal?.aborted) {
      if (!runtime.lastTurn) { this.runtimes.delete(key); this.terminate(runtime); }
      throw new Error('Native computer execution cancelled.');
    }
    if (runtime.queued >= 8) throw new Error('Native execution queue is full; execution was not started.');
    runtime.queued++;
    const operation = runtime.queue.catch(() => {}).then(async () => {
      if (signal?.aborted) {
        if (!runtime.lastTurn) { this.runtimes.delete(key); this.terminate(runtime); }
        throw new Error('Native computer execution cancelled.');
      }
      if (runtime.idle) clearTimeout(runtime.idle);
      // A persistent REPL is one native turn. Changing it on every registry call
      // clears handoff marks and separates native cleanup from the tabs it created.
      // Audit/proof invocation IDs remain unique for each approved registry call.
      const invocationId = randomUUID(); runtime.activeTurn = runtime.nativeTurnId; runtime.lastTurn = runtime.nativeTurnId;
      runtime.deniedRequest = undefined;
      const cancel = () => {
        // A bounded screenshot has no input side effect. Drain it without
        // publishing a late frame; killing it would strand the native debugger.
        if (!captureOnly) { this.runtimes.delete(key); this.terminate(runtime); }
      };
      signal?.addEventListener('abort', cancel, { once: true });
      try {
        const result = await this.request(runtime, 'mcpServer/tool/call', {
          threadId: runtime.threadId, server: 'cua_repl', tool: 'js', arguments: { code, title },
          _meta: { 'x-codex-turn-metadata': JSON.stringify({ session_id: runtime.nativeSessionId, turn_id: runtime.nativeTurnId }) },
        });
        if (runtime.deniedRequest) result._meta = { ...result._meta, nativeApprovalDenied: runtime.deniedRequest };
        return { result, invocationId };
      } finally {
        runtime.activeTurn = undefined; signal?.removeEventListener('abort', cancel);
        if (runtime.closed) this.runtimes.delete(key);
        else {
          runtime.idle = setTimeout(() => {
            if (this.runtimes.get(key) === entry) void this.close(agentId, sessionId).catch(() => this.terminate(runtime));
          }, 120_000);
          runtime.idle.unref();
        }
      }
    });
    runtime.queue = operation;
    return operation.finally(() => { runtime.queued--; });
  }

  async close(agentId: string, sessionId: string): Promise<void> {
    const key = this.key(agentId, sessionId), entry = this.runtimes.get(key);
    this.runtimes.delete(key);
    if (entry) {
      const runtime = await entry;
      try {
        if (!runtime.closed && runtime.queued === 0) {
          const status = await this.request(runtime, 'mcpServerStatus/list', {
            threadId: runtime.threadId, serverName: 'cua_repl' });
          const servers = Array.isArray(status.data) ? status.data : [];
          const server = servers.find((value: any) => value.name === 'cua_repl');
          if (server?.tools?.turn_ended) {
            // Native cleanup tracks the actual last operation. A fresh ID silently
            // misses its registered cleanup callback and leaves debugger state behind.
            const turnId = runtime.lastTurn;
            if (!turnId) return;
            await this.request(runtime, 'mcpServer/tool/call', { threadId: runtime.threadId,
              server: 'cua_repl', tool: 'turn_ended', arguments: {
                hook_event_name: 'Stop', session_id: runtime.nativeSessionId, turn_id: turnId },
              _meta: { 'x-codex-turn-metadata': JSON.stringify({ session_id: runtime.nativeSessionId, turn_id: turnId }) } });
          }
        }
      } finally { this.terminate(runtime); }
    }
  }
}
