import { spawn, type ChildProcessWithoutNullStreams } from 'child_process';
import { randomUUID } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { PathManager } from '../../utils/path-manager';
import { resolveCodexNativeCommand } from '../provider/codex-native-command';
import type { NativeRecord } from './browser/codex-browser-extension-service';
import { prepareCodexBrowserAuthRelay } from './browser/codex-browser-auth-relay';
import { resolveCustomerNativeBrowserClient, assertCustomerNativeBrowserSession } from './browser/customer-native-browser-client';
import { resolveCustomerGuestNativePluginAssets } from './browser/customer-native-plugin-assets';
import { prepareCodexSkyDiagnostics } from './desktop/codex-sky-diagnostics';

type Pending = { resolve: (value: any) => void; reject: (error: Error) => void; timer: NodeJS.Timeout };
type Runtime = {
  child: ChildProcessWithoutNullStreams; threadId: string; nativeSessionId: string; nextId: number;
  pending: Map<number, Pending>; buffer: string; queue: Promise<unknown>;
  activeTurn?: string; lastTurn?: string; idle?: NodeJS.Timeout; closed: boolean; browserOnly: boolean; queued: number;
  nativeTurnId: string; browserAuthDeadline?: number; diagnosticEvents?: number;
  customerBrowser?: { assertLive(): Promise<void>; cancellation: AbortController };
  deniedRequest?: { method: string; connector?: string; tool?: string };
};

export type CustomerRegistryNativeObservation = {
  agentId: string; sessionId: string; threadId: string; nativeSessionId: string;
  invocationId: string; completedAt: number; browserOnly: boolean;
};
const customerRegistryExecutions = new Map<string, {
  runtime: Runtime; observation: CustomerRegistryNativeObservation;
}>();
/** Native composition only. Observes an existing approved execution; starts nothing. */
export async function inspectExecutedCustomerNativeRuntime(agentId: string, sessionId: string,
  assertAuthorized: () => Promise<void>): Promise<CustomerRegistryNativeObservation | undefined> {
  if (process.env.AGLIT_LOCAL_GUEST !== '1') throw new Error('Native customer guest required');
  await assertAuthorized();
  await assertCustomerNativeBrowserSession(PathManager.getUserDataPath(), sessionId, AbortSignal.timeout(8000));
  const key = `${agentId}/${sessionId}`, entry = customerRegistryExecutions.get(key);
  if (!entry || entry.runtime.closed || entry.runtime.child.exitCode !== null || entry.runtime.child.signalCode !== null) return;
  await entry.runtime.customerBrowser?.assertLive();
  await assertAuthorized();
  if (customerRegistryExecutions.get(key) !== entry || entry.runtime.closed) return;
  return Object.freeze({ ...entry.observation });
}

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
  if (!pythonHome) throw new Error('Managed native capture consent requires the bundled Python runtime.');
  const env: NodeJS.ProcessEnv = { ...process.env, PYTHONHOME: pythonHome, PYTHONNOUSERSITE: '1' };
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
      child = spawn(path.join(pythonHome, 'bin', 'python3.11'),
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
    for (const [key, entry] of customerRegistryExecutions) if (entry.runtime === runtime) customerRegistryExecutions.delete(key);
    runtime.customerBrowser?.cancellation.abort();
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
    const configured = process.env.AGLIT_LOCAL_GUEST === '1' ? resolveCustomerGuestNativePluginAssets()
      : process.env.AGLIT_CODEX_NATIVE_PLUGIN_SOURCE?.trim();
    if (process.env.AGLIT_LOCAL_GUEST === '1' && !configured)
      throw new Error('Complete Computer Use onboarding in the installed OpenAI app inside this VM');
    const source = configured || [PathManager.getCodexConfigDir(), path.join(os.homedir(), '.codex')]
      .find(directory => fs.existsSync(path.join(directory, '.tmp', 'bundled-marketplaces', 'openai-bundled')));
    if (!source) throw new Error('Preinstalled native Codex plugin assets unavailable.');
    if (!path.isAbsolute(source)) throw new Error('Native plugin assets require an absolute path.');
    const marketplace = path.join(source, '.tmp', 'bundled-marketplaces', 'openai-bundled');
    if (!fs.statSync(marketplace).isDirectory()) throw new Error('Native Codex plugin assets unavailable.');
    const sessionPath = path.join(PathManager.getUserDataPath(), 'agents', agentId, 'sessions', sessionId);
    const home = path.join(sessionPath, this.browserOnly ? '.codex-browser' : '.codex-computer');
    fs.mkdirSync(home, { recursive: true, mode: 0o700 });
    // Browser authentication must not make desktop app control depend on a
    // particular browser bundle version or on the model proxy being available.
    let relayBaseUrl: string | undefined;
    let customerBrowser: Awaited<ReturnType<typeof resolveCustomerNativeBrowserClient>> | undefined;
    let customerCancellation: AbortController | undefined;
    if (this.browserOnly) {
      if (process.env.AGLIT_LOCAL_GUEST === '1') {
        // Windows resolution is a held native worker capability; no macOS UID claims.
        customerCancellation = new AbortController();
        customerBrowser = await resolveCustomerNativeBrowserClient({
          profile: PathManager.getUserDataPath(), sessionId, signal: customerCancellation.signal,
          assertGuestSession: () => assertCustomerNativeBrowserSession(PathManager.getUserDataPath(), sessionId, customerCancellation!.signal),
        });
        relayBaseUrl = customerBrowser.proxyBaseUrl;
      } else {
      const managed = process.env.AGLIT_MANAGED_DEVICE === '1';
      const deviceId = process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID?.trim();
      if (managed && !deviceId) throw new Error('Native browser relay requires the managed device identity.');
      const { resolveHealthyLocalCodexSignedProxy } = await import('../provider/provider-request-handler');
      relayBaseUrl = await resolveHealthyLocalCodexSignedProxy({ expectedDeviceId: deviceId }) ?? undefined;
      if (!relayBaseUrl && (managed || process.env.AGLIT_LOCAL_MODEL_PROXY_BASE_URL?.trim())) {
        throw new Error('Native browser device authentication is unavailable; verify the managed signed proxy.');
      }
      }
    }
    const skyDiagnostics = !this.browserOnly && process.env.AGLIT_NATIVE_CONTROL_DIAGNOSTICS === '1';
    if (relayBaseUrl || skyDiagnostics) {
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
      if ((relayBaseUrl || skyDiagnostics) && relative === '.tmp/plugins') continue;
      const from = path.join(source, relative), to = path.join(home, relative);
      if (!fs.existsSync(from)) continue;
      fs.mkdirSync(path.dirname(to), { recursive: true, mode: 0o700 });
      if (!fs.existsSync(to)) fs.symlinkSync(from, to, 'dir');
    }
    const quoted = JSON.stringify(path.join(home, '.tmp', 'bundled-marketplaces', 'openai-bundled'));
    const affinityId = `nb1_${Date.now()}_${randomUUID()}`;
    const browserRelay = relayBaseUrl
      ? prepareCodexBrowserAuthRelay({ source, home, affinityId, proxyBaseUrl: relayBaseUrl,
          ...(customerBrowser ? { customerHeaders: customerBrowser.headers(affinityId) } : {}) })
      : undefined;
    const preparedPlugin = browserRelay ?? (skyDiagnostics ? prepareCodexSkyDiagnostics(source, home) : undefined);
    const pluginConfig = preparedPlugin?.config ?? '[plugins."unified-computer-use@openai-bundled"]\nenabled=true\n';
    fs.writeFileSync(path.join(home, 'config.toml'),
      `approval_policy="on-request"\nsandbox_mode="read-only"\n[marketplaces.openai-bundled]\nsource_type="local"\nsource=${quoted}\n${pluginConfig}`, { mode: 0o600 });
    const cli = PathManager.getCodexCliPath();
    const args = /\.(c?js|mjs)$/.test(cli) ? [cli, 'app-server', '--stdio'] : ['app-server', '--stdio'];
    const command = resolveCodexNativeCommand(/\.(c?js|mjs)$/.test(cli)
      ? PathManager.getNodeExecutablePath() : cli, args, { ...process.env, CODEX_HOME: home });
    const child = spawn(command.command, command.args, {
      cwd: sessionPath, env: command.env, stdio: 'pipe', windowsHide: true,
    });
    const runtime: Runtime = { child, threadId: '', nativeSessionId: '', nextId: 0, pending: new Map(),
      buffer: '', queue: Promise.resolve(), closed: false, browserOnly: this.browserOnly, queued: 0,
      nativeTurnId: randomUUID(), ...(customerBrowser && customerCancellation
        ? { customerBrowser: { assertLive: customerBrowser.assertLive, cancellation: customerCancellation } } : {}) };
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
        if (browserRelay) runtime.browserAuthDeadline = Date.now() + 24 * 60 * 60_000 - 60_000;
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

  /** Native composition only. Catalog admission is necessary, not browser-action proof. */
  async inspectNativeTools(agentId: string, sessionId: string): Promise<{
    runtimeId: string; nativeSessionId: string; server: 'cua_repl'; available: boolean; tools: string[];
  }> {
    const key = this.key(agentId, sessionId);
    let entry = this.runtimes.get(key);
    if (!entry) {
      if (this.runtimes.size >= 8) throw new Error('Native runtime capacity reached');
      entry = this.start(agentId, sessionId); this.runtimes.set(key, entry);
    }
    let runtime: Runtime;
    try { runtime = await entry; } catch (error) { this.runtimes.delete(key); throw error; }
    const inspection = runtime.queue.catch(() => {}).then(async () => {
      await runtime.customerBrowser?.assertLive();
      const status = await this.request(runtime, 'mcpServerStatus/list', {
        threadId: runtime.threadId, serverName: 'cua_repl',
      });
      const servers = Array.isArray(status.data) ? status.data : [];
      const server = servers.find((s: any) => s?.name === 'cua_repl');
      const tools: string[] = server && server.tools && typeof server.tools === 'object'
        ? (Array.isArray(server.tools) ? server.tools.map((t: any) => typeof t === 'string' ? t : t?.name) : Object.keys(server.tools))
          .filter((name: unknown): name is string => typeof name === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(name))
        : [];
      return { runtimeId: runtime.threadId, nativeSessionId: runtime.nativeSessionId,
        server: 'cua_repl' as const, available: Boolean(server && !server.error && tools.includes('js')), tools };
    });
    runtime.queue = inspection;
    try { return await inspection; }
    finally {
      if (!runtime.closed && !runtime.activeTurn && runtime.queued === 0) {
        if (runtime.idle) clearTimeout(runtime.idle);
        runtime.idle = setTimeout(() => {
          if (this.runtimes.get(key) === entry) void this.close(agentId, sessionId).catch(() => this.terminate(runtime));
        }, 120000);
        runtime.idle.unref();
      }
    }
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
      if (runtime.customerBrowser) {
        try { await runtime.customerBrowser.assertLive(); }
        catch (error) { this.runtimes.delete(key); this.terminate(runtime); throw error; }
      }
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
        if (process.env.AGLIT_LOCAL_GUEST === '1' && !result.isError && !runtime.deniedRequest && !signal?.aborted && !runtime.closed) {
          await assertCustomerNativeBrowserSession(PathManager.getUserDataPath(), sessionId, signal ?? AbortSignal.timeout(8000));
          customerRegistryExecutions.set(key, { runtime, observation: { agentId, sessionId,
            threadId: runtime.threadId, nativeSessionId: runtime.nativeSessionId,
            invocationId, completedAt: Date.now(), browserOnly: runtime.browserOnly } });
        }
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
