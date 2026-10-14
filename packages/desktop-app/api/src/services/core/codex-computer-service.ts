import { spawn, type ChildProcessWithoutNullStreams } from 'child_process';
import { randomUUID } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { PathManager } from '../../utils/path-manager';
import { resolveCodexNativeCommand } from '../provider/codex-native-command';
import type { NativeRecord } from './browser/codex-browser-extension-service';
import { prepareCodexBrowserLocalRuntime } from './browser/codex-browser-auth-relay';
import { prepareCodexSkyDiagnostics } from './desktop/codex-sky-diagnostics';

type Pending = { resolve: (value: any) => void; reject: (error: Error) => void; timer: NodeJS.Timeout };
type Runtime = {
  child: ChildProcessWithoutNullStreams; threadId: string; nativeSessionId: string; nextId: number;
  pending: Map<number, Pending>; buffer: string; queue: Promise<unknown>;
  activeTurn?: string; lastTurn?: string; idle?: NodeJS.Timeout; closed: boolean; browserOnly: boolean; queued: number;
  nativeTurnId: string; browserAuthDeadline?: number; diagnosticEvents?: number;
  deniedRequest?: { method: string; connector?: string; tool?: string };
};

type ManagedCaptureConsent = {
  status: 'completed' | 'stopped' | 'failed'; allowedCaptureDialogs?: number; error?: string;
};
type CaptureConsentWatch = { stop: () => Promise<ManagedCaptureConsent> };
// Only consent handlers share this queue. Native browser/desktop calls stay concurrent.
let managedCaptureConsentQueue: Promise<void> = Promise.resolve();

function watchManagedCaptureConsent(): CaptureConsentWatch | undefined {
  if (process.platform !== 'darwin' || process.env.AGLIT_MANAGED_DEVICE !== '1') return;
  const helper = '/Library/Application Support/Aglit AI/managed/native-capture-consent.py';
  // Installing this protected helper is the managed bootstrap's explicit opt-in.
  // A caller-controlled environment path or device ID must never enable it.
  for (const candidate of ['/Library', '/Library/Application Support',
    '/Library/Application Support/Aglit AI', path.dirname(helper), helper]) {
    let stat: fs.Stats;
    try { stat = fs.lstatSync(candidate); }
    catch { throw new Error('Managed native capture consent setup is missing; rerun device bootstrap.'); }
    if (stat.isSymbolicLink() || stat.uid !== 0 || (stat.mode & 0o022) !== 0 ||
      (candidate === helper ? !stat.isFile() : !stat.isDirectory())) {
      throw new Error('Managed native capture consent setup is not protected; rerun device bootstrap.');
    }
  }
  const pythonHome = PathManager.getBundledPythonHomePath();
  const interpreter = pythonHome ? path.join(pythonHome, 'bin', 'python3.11') : '/usr/bin/python3';
  if (!pythonHome) {
    // Signed Mac releases omit runtime Python. Managed bootstrap already uses
    // this fixed OS interpreter for the same protected consent helper.
    for (const candidate of ['/usr', '/usr/bin', interpreter]) {
      const stat = fs.lstatSync(candidate);
      if (stat.isSymbolicLink() || stat.uid !== 0 || (stat.mode & 0o022) !== 0 ||
        (candidate === interpreter ? !stat.isFile() : !stat.isDirectory())) {
        throw new Error('Managed native capture consent requires a protected Python interpreter.');
      }
    }
  }
  const env: NodeJS.ProcessEnv = { ...process.env, PYTHONNOUSERSITE: '1' };
  if (pythonHome) env.PYTHONHOME = pythonHome;
  else delete env.PYTHONHOME;
  delete env.PYTHONPATH;
  let stopped = false, finished = false;
  let child: ChildProcessWithoutNullStreams | undefined;
  let deadline: NodeJS.Timeout | undefined, killTimer: NodeJS.Timeout | undefined;
  let failure: string | undefined;
  let resolveDone!: (result: ManagedCaptureConsent) => void;
  const done = new Promise<ManagedCaptureConsent>(resolve => { resolveDone = resolve; });
  const finish = (result: ManagedCaptureConsent) => {
    if (finished) return;
    finished = true;
    if (deadline) clearTimeout(deadline);
    if (killTimer) clearTimeout(killTimer);
    resolveDone(result);
  };
  const signalOwnedGroup = (signal: NodeJS.Signals) => {
    // close, rather than Python's exit, confirms inherited pipes/children settled.
    if (child?.pid && !finished) {
      try { process.kill(-child.pid, signal); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') failure = 'Consent helper cleanup failed.'; }
    }
  };
  const stop = () => {
    stopped = true;
    if (!child) finish({ status: 'stopped' });
    else if (!finished && !killTimer) {
      signalOwnedGroup('SIGTERM');
      killTimer = setTimeout(() => signalOwnedGroup('SIGKILL'), 2000);
    }
    return done;
  };
  const run = async () => {
    if (stopped) return;
    let output = '';
    try {
      child = spawn(interpreter,
        ['-s', '-B', helper, '--watch-native-capture-prompts', '--max-wait-seconds', '35'],
        // Own a process group so cleanup includes only this helper and its osascript.
        { env, stdio: 'pipe', detached: true, windowsHide: true });
      child.stdin.end();
      child.stderr.resume(); // Never expose system dialog contents in logs or results.
      child.stdout.on('data', data => {
        if (failure) return;
        output += data.toString();
        if (output.length > 16_384) {
          failure = 'Consent helper returned an oversized response.';
          void stop();
        }
      });
      child.on('error', () => { failure = 'Managed native capture consent helper could not start.'; });
      child.on('close', (code, signal) => {
        let result: any;
        try { result = JSON.parse(output); } catch { /* Interrupted helpers may have no output. */ }
        if (failure) finish({ status: 'failed', error: failure });
        else if (stopped && code === 0 && result?.status === 'cancelled') {
          // A fast native call may finish before signature verification does.
          // Cancellation is not evidence that grants were verified or changed.
          finish({ status: 'stopped', ...(result.success === true &&
            Number.isSafeInteger(result.allowedCaptureDialogs) && result.allowedCaptureDialogs >= 0
            ? { allowedCaptureDialogs: result.allowedCaptureDialogs } : {}) });
        } else if (code === 0 && result?.success === true &&
          Number.isSafeInteger(result.allowedCaptureDialogs) && result.allowedCaptureDialogs >= 0) {
          finish({ status: 'completed', allowedCaptureDialogs: result.allowedCaptureDialogs });
        } else if (stopped && ((code === 0 && !output.trim()) || signal === 'SIGTERM' || signal === 'SIGKILL')) {
          finish({ status: 'stopped' });
        } else finish({ status: 'failed', error: 'Managed native capture consent verification failed.' });
      });
      deadline = setTimeout(() => {
        failure = 'Managed native capture consent handler exceeded its bounded lifetime.';
        void stop();
      }, 35_000);
      await done;
    } catch {
      finish({ status: 'failed', error: 'Managed native capture consent helper could not start.' });
    }
  };
  managedCaptureConsentQueue = managedCaptureConsentQueue.then(run, run);
  return { stop };
}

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

  private diagnostic(runtime: Runtime, stage: string, fields: Record<string, boolean | string>): void {
    if (process.env.AGLIT_NATIVE_CONTROL_DIAGNOSTICS !== '1' || (runtime.diagnosticEvents ?? 0) >= 32) return;
    runtime.diagnosticEvents = (runtime.diagnosticEvents ?? 0) + 1;
    console.warn('[NativeControlDiagnostic]', { stage, ...fields });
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
        this.diagnostic(runtime, 'timeout', { requestMethod: method,
          deniedRequestPresent: Boolean(runtime.deniedRequest) });
        reject(new Error(runtime.deniedRequest
          ? 'Native computer request timed out after a native request was denied; execution was not retried.'
          : 'Native computer request timed out; execution was not retried.'));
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
      // Reviewed Windows Sky 0.7.7 app consent omits tool_name. Accept only its
      // low-risk app-only shape; the registry and exact native turn still authorize it.
      const appConsent = process.platform === 'win32' && !runtime.browserOnly &&
        meta.connector_id === 'computer-use' && meta.connector_name === 'Computer Use' &&
        meta.codex_approval_kind === 'mcp_tool_call' && meta.tool_name === undefined &&
        meta.codex_request_type === undefined && meta.riskLevel === 'low' &&
        meta.tool_params && typeof meta.tool_params === 'object' && !Array.isArray(meta.tool_params) &&
        Object.keys(meta.tool_params).length === 1 &&
        typeof meta.tool_params.app === 'string' && meta.tool_params.app.trim().length > 0 &&
        meta.tool_params.app.length <= 4096 && meta.tool_params.app !== 'computer-audio' &&
        Array.isArray(meta.persist) && (meta.persist.length === 1 || meta.persist.length === 2) &&
        meta.persist[0] === 'session' && (meta.persist.length === 1 || meta.persist[1] === 'always');
      const access =
        (meta.connector_id === 'browser-use' &&
          ['access_browser_origin', 'access_browser_origin_with_raw_cdp'].includes(meta.tool_name) &&
          typeof meta.tool_params?.origin === 'string') ||
        (!runtime.browserOnly && meta.connector_id === 'computer-use' &&
          ['get_app_state', 'click', 'drag', 'scroll', 'select_text', 'set_value',
            'perform_secondary_action', 'paste', 'press_key', 'type_text', 'launch_app'].includes(meta.tool_name) &&
          typeof meta.tool_params?.app === 'string') || appConsent;
      const approved = message.method === 'mcpServer/elicitation/request' &&
        params.serverName === 'cua_repl' && params.mode === 'form' &&
        params.threadId === runtime.threadId && runtime.activeTurn &&
        turn?.session_id === runtime.nativeSessionId && turn?.turn_id === runtime.activeTurn && access;
      this.diagnostic(runtime, 'elicitation', {
        expectedMethod: message.method === 'mcpServer/elicitation/request',
        expectedServer: params.serverName === 'cua_repl', formMode: params.mode === 'form',
        threadMatches: params.threadId === runtime.threadId,
        activeTurnPresent: Boolean(runtime.activeTurn),
        sessionMatches: turn?.session_id === runtime.nativeSessionId,
        turnMatches: turn?.turn_id === runtime.activeTurn,
        browserConnector: meta.connector_id === 'browser-use',
        computerConnector: meta.connector_id === 'computer-use',
        browserOriginTool: meta.tool_name === 'access_browser_origin',
        browserRawCdpTool: meta.tool_name === 'access_browser_origin_with_raw_cdp',
        computerAppStateTool: meta.tool_name === 'get_app_state', access, approved: Boolean(approved),
      });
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
    // Native action execution is local; inference/model credentials are separate.
    const localBrowser = this.browserOnly;
    const skyDiagnostics = !this.browserOnly && process.env.AGLIT_NATIVE_CONTROL_DIAGNOSTICS === '1';
    if (localBrowser || skyDiagnostics) {
      const plugins = path.join(home, '.tmp/plugins');
      try {
        if (fs.lstatSync(plugins).isSymbolicLink()) {
          const expected = path.resolve(source, '.tmp/plugins');
          if (path.resolve(path.dirname(plugins), fs.readlinkSync(plugins)) !== expected) {
            throw new Error('Unexpected native plugin cache link.');
          }
          // Remove only the link created by this service, never its target.
          fs.unlinkSync(plugins);
        }
      } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
      fs.mkdirSync(plugins, { recursive: true, mode: 0o700 });
    }
    for (const relative of ['.tmp/plugins', '.tmp/bundled-marketplaces/openai-bundled',
      'plugins/cache/openai-bundled/computer-use', 'plugins/cache/openai-bundled/unified-computer-use']) {
      if ((localBrowser || skyDiagnostics) && relative === '.tmp/plugins') continue;
      const from = path.join(source, relative), to = path.join(home, relative);
      if (!fs.existsSync(from)) continue;
      fs.mkdirSync(path.dirname(to), { recursive: true, mode: 0o700 });
      if (!fs.existsSync(to)) fs.symlinkSync(from, to, 'dir');
    }
    const quoted = JSON.stringify(path.join(home, '.tmp', 'bundled-marketplaces', 'openai-bundled'));
    const browserRuntime = localBrowser
      ? prepareCodexBrowserLocalRuntime({ source, home, affinityId: `nb1_${Date.now()}_${randomUUID()}` })
      : undefined;
    const preparedPlugin = browserRuntime ?? (skyDiagnostics ? prepareCodexSkyDiagnostics(source, home) : undefined);
    const pluginConfig = preparedPlugin?.config ?? '[plugins."unified-computer-use@openai-bundled"]\nenabled=true\n';
    fs.writeFileSync(path.join(home, 'config.toml'),
      `approval_policy="on-request"\nsandbox_mode="read-only"\ncli_auth_credentials_store="ephemeral"\n[marketplaces.openai-bundled]\nsource_type="local"\nsource=${quoted}\n${pluginConfig}`, { mode: 0o600 });
    const cli = PathManager.getCodexCliPath();
    const args = /\.(c?js|mjs)$/.test(cli) ? [cli, 'app-server', '--stdio'] : ['app-server', '--stdio'];
    const nativeEnv: NodeJS.ProcessEnv = { ...process.env, CODEX_HOME: home };
    for (const key of ['OPENAI_API_KEY', 'CODEX_API_KEY', 'CODEX_ACCESS_TOKEN', 'OPENAI_BASE_URL']) delete nativeEnv[key];
    const command = resolveCodexNativeCommand(/\.(c?js|mjs)$/.test(cli)
      ? PathManager.getNodeExecutablePath() : cli, args, nativeEnv);
    const child = spawn(command.command, command.args, {
      cwd: sessionPath, env: command.env, stdio: 'pipe', windowsHide: true,
    });
    const runtime: Runtime = { child, threadId: '', nativeSessionId: '', nextId: 0, pending: new Map(),
      buffer: '', queue: Promise.resolve(), closed: false, browserOnly: this.browserOnly, queued: 0,
      nativeTurnId: randomUUID() };
    child.stderr.on('data', data => {
      // Never emit native configuration, page content, paths, request IDs or credentials.
      if (process.env.AGLIT_NATIVE_CONTROL_DIAGNOSTICS !== '1') return;
      const text = data.toString();
      for (const match of text.matchAll(/\[NativeSkyStartupDiagnostic\]\s*(\{[^\r\n]*\})/g)) {
        try {
          const fields = JSON.parse(match[1]);
          const keys = ['senderUnauthenticated', 'versionMismatch', 'pipeMissing', 'permissionDenied',
            'pipeClosed', 'timedOut', 'bootstrapPortFailure', 'homeMatchesOsUser', 'nestedCausePresent'];
          if (Object.keys(fields).length === keys.length && keys.every(key => typeof fields[key] === 'boolean')) {
            this.diagnostic(runtime, 'native-sky-startup', fields);
          }
        } catch { /* Never forward unvalidated native stderr. */ }
      }
      const indicators = { sqliteError: /sqlite.*(?:error|failed)|(?:error|failed).*sqlite/i.test(text),
        unauthorized: /401 Unauthorized/.test(text),
        pluginStartupFailure: /(?:plugin|mcp).*(?:error|failed)/i.test(text) };
      if (Object.values(indicators).some(Boolean)) this.diagnostic(runtime, 'stderr-indicators', indicators);
    });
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
      if (preparedPlugin) {
        // Native installation materializes this owned plugin into this isolated
        // CODEX_HOME. Marketplace configuration alone does not load MCP tools.
        const installed = await this.request(runtime, 'plugin/install', {
          marketplacePath: preparedPlugin.marketplacePath, pluginName: 'unified-computer-use' });
        if (!Array.isArray(installed.appsNeedingAuth) || installed.appsNeedingAuth.length !== 0) {
          throw new Error('Native browser adapter unexpectedly requires additional app authentication.');
        }
      }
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
      if (runtime.browserAuthDeadline && Date.now() >= runtime.browserAuthDeadline) {
        throw new Error('Native browser authentication context expired; close it and create a fresh runtime.');
      }
      if (runtime.idle) clearTimeout(runtime.idle);
      // A persistent REPL is one native turn. Changing it on every registry call
      // clears handoff marks and separates native cleanup from the tabs it created.
      // Audit/proof invocation IDs remain unique for each approved registry call.
      const invocationId = randomUUID(); runtime.activeTurn = runtime.nativeTurnId; runtime.lastTurn = runtime.nativeTurnId;
      runtime.deniedRequest = undefined;
      let captureConsent: CaptureConsentWatch | undefined;
      const cancel = () => {
        // A bounded screenshot has no input side effect. Drain it without
        // publishing a late frame; killing it would strand the native debugger.
        if (!captureOnly) { this.runtimes.delete(key); this.terminate(runtime); }
        void captureConsent?.stop();
      };
      signal?.addEventListener('abort', cancel, { once: true });
      try {
        if (!runtime.browserOnly) captureConsent = watchManagedCaptureConsent();
        const result = await this.request(runtime, 'mcpServer/tool/call', {
          threadId: runtime.threadId, server: 'cua_repl', tool: 'js', arguments: { code, title },
          _meta: { 'x-codex-turn-metadata': JSON.stringify({ session_id: runtime.nativeSessionId, turn_id: runtime.nativeTurnId }) },
        });
        if (process.env.AGLIT_NATIVE_CONTROL_DIAGNOSTICS === '1') {
          const meta = result?._meta;
          this.diagnostic(runtime, 'native-sky-binding', {
            decoratorLoaded: meta?.['aglit/nativeSkyDiagnosticsLoaded'] === true,
            causeMetadataPresent: Boolean(meta?.['aglit/nativeSkyStartupDiagnostic']),
          });
          const fields = meta?.['aglit/nativeSkyStartupDiagnostic'];
          const keys = ['senderUnauthenticated', 'versionMismatch', 'pipeMissing', 'permissionDenied',
            'pipeClosed', 'timedOut', 'bootstrapPortFailure', 'homeMatchesOsUser', 'nestedCausePresent'];
          if (fields && Object.keys(fields).length === keys.length &&
              keys.every(key => typeof fields[key] === 'boolean')) {
            this.diagnostic(runtime, 'native-sky-startup', fields);
          }
        }
        const consent = await captureConsent?.stop();
        if (consent) result._meta = { ...result._meta, managedNativeCaptureConsent: consent };
        if (runtime.deniedRequest) result._meta = { ...result._meta, nativeApprovalDenied: runtime.deniedRequest };
        return { result, invocationId };
      } finally {
        await captureConsent?.stop();
        runtime.activeTurn = undefined; signal?.removeEventListener('abort', cancel);
        if (runtime.closed) this.runtimes.delete(key);
        else {
          runtime.idle = setTimeout(() => {
            if (this.runtimes.get(key) === entry) void this.close(agentId, sessionId).catch(() => this.terminate(runtime));
          // Allow normal reasoning/approval gaps without discarding documented
          // persistent variables and forcing another expensive native startup.
          }, 15 * 60_000);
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
