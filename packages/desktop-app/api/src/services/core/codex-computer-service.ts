import { employeeStoragePath } from '@aglit-ai/runtime-api/node/identity/installed-employee-identity';
import { usesCustomerDevelopmentCodexAccount, readCustomerDevelopmentCodexAuthTokens, removeDevelopmentCodexProxyEnvironment } from '../provider/customer-development-codex-account';
import { readCustomerGuestLocalOwner } from '../user/customer-guest-local-owner';
import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'child_process';
import { randomUUID } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { PathManager } from '../../utils/path-manager';
import { resolveCodexNativeCommand } from '../provider/codex-native-command';
import type { NativeRecord } from './browser/codex-browser-extension-service';
import { prepareCodexBrowserAuthRelay, prepareCodexBrowserLocalRuntime, prepareCustomerDevelopmentBrowserRuntime } from './browser/codex-browser-auth-relay';
import { startNativeBrowserAccessHost } from './browser/native-browser-access-host';
import { awaitNativeBrowserExtension } from './browser/native-browser-extension-setup';
import { resolveCustomerNativeBrowserClient, assertCustomerNativeBrowserSession, CustomerWindowsBrowserReadinessTimeout } from './browser/customer-native-browser-client';
import { resolveCustomerGuestNativePluginAssets } from './browser/customer-native-plugin-assets';
import { prepareCodexSkyRuntime } from './desktop/codex-sky-diagnostics';
import type { CustomerWindowsNativeAssetsReceipt } from './browser/customer-windows-native-public-assets';
import { createNativeCaptureConsentRuntime, type NativeCaptureConsentWatch } from '../../../../../host-setup-shared/src/contracts/native-capture-consent-source';

type Pending = { resolve: (value: any) => void; reject: (error: Error) => void; timer: NodeJS.Timeout };
type Runtime = {
  child: ChildProcessWithoutNullStreams; threadId: string; nativeSessionId: string; nextId: number;
  pending: Map<number, Pending>; buffer: string; queue: Promise<unknown>;
  activeTurn?: string; lastTurn?: string; idle?: NodeJS.Timeout; closed: boolean; browserOnly: boolean; queued: number;
  nativeTurnId: string; vmNativePermissions: boolean; browserAuthDeadline?: number; diagnosticEvents?: number;
  browserAccessClose?: () => void;
  browserAdmission?: { id: string; expiresAt: number; signal?: AbortSignal; assertAdmitted(): Promise<void> };
  customerCaptureConsent?: true;
  customerBrowser?: { assertLive(): Promise<void>; cancellation: AbortController };
  nativeAssetBinding?: string; childDidClose: boolean; childClosed: Promise<void>;
  developmentAccount?: { sessionId: string; accountId: string };
  deniedRequest?: { method: string; connector?: string; tool?: string };
};
class NativeRuntimeClosureUnconfirmed extends Error {
  constructor(readonly runtime: Runtime) { super('Owned native runtime closure unconfirmed'); }
}

/** Runtime composition and actual guest hardware select VM permission policy, never tool input. */
async function usesVmNativePermissionPolicy(): Promise<boolean> {
  const customerGuest = process.env.AGLIT_LOCAL_GUEST === '1';
  if (!customerGuest && process.env.AGLIT_MANAGED_DEVICE !== '1') return false;
  const probe = process.platform === 'darwin'
    ? { command: '/usr/sbin/sysctl', args: ['-n', 'hw.model'] }
    : process.platform === 'win32' && customerGuest
      ? { command: path.win32.join(process.env.SystemRoot || 'C:\\Windows',
          'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
          args: ['-NoProfile', '-NonInteractive', '-Command',
            "$ErrorActionPreference='Stop';$c=Get-CimInstance Win32_ComputerSystem;if($c.Model -ceq 'VirtualBox'){'VirtualBox'}elseif($c.Model -ceq 'Virtual Machine' -and $c.Manufacturer -ceq 'Microsoft Corporation'){'Hyper-V'}"] }
      : undefined;
  if (!probe) return false;
  return new Promise(resolve => {
    execFile(probe.command, probe.args, { encoding: 'utf8', timeout: 2000,
      maxBuffer: 4096, windowsHide: true }, (error, stdout) => {
      if (error) { resolve(false); return; }
      // Same kernel/model proofs as the existing native customer guest composition.
      const model = stdout.trim();
      resolve(process.platform === 'darwin'
        ? /^VirtualMac[0-9,]+$/.test(model) : model === 'VirtualBox' || model === 'Hyper-V');
    });
  });
}

export type CustomerRegistryNativeObservation = {
  employeeId: string; sessionId: string; threadId: string; nativeSessionId: string;
  invocationId: string; completedAt: number; browserOnly: boolean;
};
const customerRegistryExecutions = new Map<string, {
  runtime: Runtime; observation: CustomerRegistryNativeObservation;
}>();
/** Native composition only. Observes an existing approved execution; starts nothing. */
export async function inspectExecutedCustomerNativeRuntime(employeeId: string, sessionId: string,
  assertAuthorized: () => Promise<void>): Promise<CustomerRegistryNativeObservation | undefined> {
  if (process.env.AGLIT_LOCAL_GUEST !== '1') throw new Error('Native customer guest required');
  await assertAuthorized();
  await assertCustomerNativeBrowserSession(PathManager.getUserDataPath(), sessionId, AbortSignal.timeout(8000));
  const key = `${employeeId}/${sessionId}`, entry = customerRegistryExecutions.get(key);
  if (!entry || entry.runtime.closed || entry.runtime.child.exitCode !== null || entry.runtime.child.signalCode !== null) return;
  await entry.runtime.customerBrowser?.assertLive();
  await assertAuthorized();
  if (customerRegistryExecutions.get(key) !== entry || entry.runtime.closed) return;
  return Object.freeze({ ...entry.observation });
}

type ManagedCaptureConsent = {
  status: 'completed' | 'stopped' | 'failed'; allowedCaptureDialogs?: number; error?: string;
  cleanupFailure?: {
    code: 'EPERM' | 'EACCES' | 'EINVAL' | 'other';
    stage: 'starting' | 'watching' | 'completing' | 'deadline';
    requestedSignal: 'SIGTERM' | 'SIGKILL';
    childExitedAtSignal: boolean; childExitCode: number | null;
    childSignal: 'SIGTERM' | 'SIGKILL' | 'SIGHUP' | 'SIGALRM' | 'other' | null;
  };
};
type CaptureConsentWatch = { stop: () => Promise<ManagedCaptureConsent>; complete: () => Promise<ManagedCaptureConsent> };
// Only consent handlers share this queue. Native browser/desktop calls stay concurrent.
let managedCaptureConsentQueue: Promise<void> = Promise.resolve();
let customerCaptureConsentRuntime: ReturnType<typeof createNativeCaptureConsentRuntime> | undefined;

function watchManagedCaptureConsent(): CaptureConsentWatch | undefined {
  if (process.platform !== 'darwin' || !(process.env.AGLIT_MANAGED_DEVICE === '1' ||
      process.env.AGLIT_LOCAL_GUEST === '1' && readCustomerGuestLocalOwner()?.kind === 'customer-local-guest-owner-v1')) return;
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
  let stopped = false, finished = false, ready = false, completionRequested = false, completionSignalled = false;
  let child: ChildProcessWithoutNullStreams | undefined;
  let deadline: NodeJS.Timeout | undefined, killTimer: NodeJS.Timeout | undefined;
  let failure: string | undefined;
  let deadlineExpired = false;
  let cleanupFailure: Omit<NonNullable<ManagedCaptureConsent['cleanupFailure']>, 'childExitCode' | 'childSignal'> | undefined;
  let resolveDone!: (result: ManagedCaptureConsent) => void;
  const done = new Promise<ManagedCaptureConsent>(resolve => { resolveDone = resolve; });
  const finish = (result: ManagedCaptureConsent) => {
    if (finished) return;
    finished = true;
    if (deadline) clearTimeout(deadline);
    if (killTimer) clearTimeout(killTimer);
    const exitCode = child?.exitCode;
    const signal = child?.signalCode;
    resolveDone(cleanupFailure ? { ...result, cleanupFailure: { ...cleanupFailure,
      childExitCode: typeof exitCode === 'number' && Number.isInteger(exitCode) && exitCode >= 0 && exitCode <= 255 ? exitCode : null,
      childSignal: !signal ? null : signal === 'SIGTERM' || signal === 'SIGKILL' || signal === 'SIGHUP' || signal === 'SIGALRM' ? signal : 'other',
    } } : result);
  };
  const signalOwnedGroup = (signal: 'SIGTERM' | 'SIGKILL') => {
    // close, rather than Python's exit, confirms inherited pipes/children settled.
    if (child?.pid && !finished) {
      try { process.kill(-child.pid, signal); }
      catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code !== 'ESRCH') {
          cleanupFailure ??= {
            code: code === 'EPERM' || code === 'EACCES' || code === 'EINVAL' ? code : 'other',
            stage: deadlineExpired ? 'deadline' : completionRequested ? 'completing' : ready ? 'watching' : 'starting',
            requestedSignal: signal,
            childExitedAtSignal: child.exitCode !== null || child.signalCode !== null,
          };
          failure = 'Consent helper cleanup failed.';
        }
      }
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
  const signalCompletion = () => {
    if (!completionRequested || !ready || stopped || finished || completionSignalled || !child?.pid) return;
    completionSignalled = true;
    // Only Python receives the checkpoint signal; its verification children must finish.
    try { process.kill(child.pid, 'SIGUSR1'); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') failure = 'Consent completion could not finish.'; }
  };
  const complete = () => { completionRequested = true; signalCompletion(); return done; };
  const run = async () => {
    if (stopped) return;
    let output = '';
    try {
      child = spawn(interpreter,
        ['-s', '-B', helper, '--watch-native-capture-prompts', '--max-wait-seconds', '35'],
        // Own a process group so cleanup includes only this helper and its osascript.
        { env, stdio: 'pipe', detached: true, windowsHide: true });
      child.stdin.end();
      let readiness = '';
      child.stderr.on('data', data => {
        if (ready) return;
        readiness += data.toString();
        if (readiness.length > 4096) { readiness = ''; return; }
        let end: number;
        while ((end = readiness.indexOf('\n')) >= 0) {
          const line = readiness.slice(0, end); readiness = readiness.slice(end + 1);
          try {
            const event = JSON.parse(line);
            if (Object.keys(event).join(',') === 'kind' && event.kind === 'aglit-native-capture-watch-ready-v1') {
              ready = true; signalCompletion();
            }
          } catch { /* System dialog contents never leave the helper. */ }
        }
      });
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
        } else if (code === 0 && result?.success === true && result.status === 'completed' &&
          Number.isSafeInteger(result.allowedCaptureDialogs) && result.allowedCaptureDialogs >= 0) {
          finish({ status: 'completed', allowedCaptureDialogs: result.allowedCaptureDialogs });
        } else if (stopped && ((code === 0 && !output.trim()) || signal === 'SIGTERM' || signal === 'SIGKILL')) {
          finish({ status: 'stopped' });
        } else finish({ status: 'failed', error: 'Managed native capture consent verification failed.' });
      });
      deadline = setTimeout(() => {
        deadlineExpired = true;
        failure = 'Managed native capture consent handler exceeded its bounded lifetime.';
        void stop();
      }, 35_000);
      await done;
    } catch {
      finish({ status: 'failed', error: 'Managed native capture consent helper could not start.' });
    }
  };
  managedCaptureConsentQueue = managedCaptureConsentQueue.then(run, run);
  return { stop, complete };
}

/** Native execution only. The registry owns authentication, approval and audit;
 * this service neither invokes a model nor imports a user's Codex credentials. */
export class CodexComputerService {
  private runtimes = new Map<string, Promise<Runtime>>();
  private nativeAssetBindings = new Map<string, string>();
  private nativeRefreshes = new Map<string, Promise<void>>();
  constructor(private readonly browserOnly = false) {}
  private isCustomerWindowsNativeRuntime(): boolean {
    return process.platform === 'win32' && process.env.AGLIT_LOCAL_GUEST === '1';
  }
  private retireRuntime(key: string, entry: Promise<Runtime>, runtime: Runtime): void {
    if (this.runtimes.get(key) === entry && (!this.isCustomerWindowsNativeRuntime() ||
        runtime.childDidClose && !this.nativeRefreshes.has(key))) this.runtimes.delete(key);
    this.terminate(runtime);
  }
  /** Revocation cancels the owned executor, including its cached vendor turn grant. */
  async revoke(employeeId: string, sessionId: string): Promise<void> {
    const key = this.key(employeeId, sessionId), entry = this.runtimes.get(key);
    if (!entry) return;
    const runtime = await entry;
    this.retireRuntime(key, entry, runtime);
  }
  /** Native composition only; a receipt is a freshness witness, never tool authority. */
  async reconcileCustomerWindowsNativeAssets(employeeId: string, sessionId: string,
    receipt: CustomerWindowsNativeAssetsReceipt, signal?: AbortSignal): Promise<void> {
    const key = this.key(employeeId, sessionId);
    if (process.platform !== 'win32' || process.env.AGLIT_LOCAL_GUEST !== '1' ||
        receipt.kind !== 'aglit-customer-windows-native-assets-receipt-v4' ||
        receipt.employeeId !== employeeId || receipt.sessionId !== sessionId ||
        receipt.state !== 'prepared' || receipt.nativeRuntimeHandoff !== 'live-verified' ||
        receipt.nativeApp?.state !== 'live' || !Number.isSafeInteger(receipt.nativeApp.interactiveSession) ||
        receipt.nativeApp.interactiveSession < 1 || receipt.nativeApp.packageFullName !== receipt.vendor?.packageFullName ||
        !receipt.vendor || ![receipt.ownerSha256, receipt.workerSha256, receipt.launchHelperSha256,
          receipt.initialInstallerSha256, receipt.vendor.manifestSha256, receipt.vendor.componentsSha256,
          receipt.configurationSha256].every(value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)))
      throw new Error('Current original Windows native asset receipt required');
    // Operation IDs and timestamps change on every fresh check. Only actual
    // configuration/component/owner changes retire the persistent native realm.
    const binding = JSON.stringify([receipt.ownerSha256, receipt.workerSha256,
      receipt.launchHelperSha256, receipt.initialInstallerSha256, receipt.vendor,
      receipt.configurationSha256, receipt.nativeApp.interactiveSession]);
    const previous = this.nativeRefreshes.get(key);
    const refresh = (async () => {
      if (previous) await previous;
      signal?.throwIfAborted();
      const entry = this.runtimes.get(key);
      if (entry) {
        let runtime: Runtime;
        try { runtime = await entry; }
        catch (error) {
          if (error instanceof NativeRuntimeClosureUnconfirmed) runtime = error.runtime;
          else { if (this.runtimes.get(key) === entry) this.runtimes.delete(key); throw error; }
        }
        if (runtime.closed || runtime.nativeAssetBinding !== binding) {
          // New execute/catalog calls wait on this barrier. Already admitted
          // actions and catalog reads finish before their owned runtime closes.
          await runtime.queue.catch(() => {});
          signal?.throwIfAborted();
          if (this.runtimes.get(key) !== entry) throw new Error('Native runtime owner changed during refresh');
          if (runtime.idle) clearTimeout(runtime.idle);
          await this.closeRuntime(runtime);
          await this.awaitChildClosure(runtime);
          // A failed cleanup/closure keeps the old entry quarantined. It can
          // only be removed by a later positive close observation, never a TTL.
          if (this.runtimes.get(key) !== entry) throw new Error('Native runtime owner changed during closure');
          this.runtimes.delete(key);
        }
      }
      this.nativeAssetBindings.set(key, binding);
    })();
    this.nativeRefreshes.set(key, refresh);
    try { await refresh; }
    finally { if (this.nativeRefreshes.get(key) === refresh) this.nativeRefreshes.delete(key); }
  }
  private key(employeeId: string, sessionId: string): string {
    if (![employeeId, sessionId].every(id => /^[a-zA-Z0-9_-]+$/.test(id))) {
      throw new Error('Native computer control requires an authenticated agent/session.');
    }
    return `${employeeId}/${sessionId}`;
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

  private async refreshDevelopmentAccountTokens(runtime: Runtime, message: any): Promise<void> {
    try {
      const account = runtime.developmentAccount;
      if (!account || !usesCustomerDevelopmentCodexAccount() ||
          !message.params || typeof message.params !== 'object' || Array.isArray(message.params) ||
          Object.keys(message.params).sort().join(',') !== 'previousAccountId,reason' ||
          message.params.reason !== 'unauthorized' || message.params.previousAccountId !== account.accountId)
        throw new Error('Original development account required');
      const tokens = await readCustomerDevelopmentCodexAuthTokens(account.sessionId, {
        expectedAccountId: account.accountId,
      });
      if (tokens.chatgptAccountId !== account.accountId) throw new Error('Original development account changed');
      if (!runtime.closed) this.send(runtime, { id: message.id, result: tokens });
    } catch {
      if (!runtime.closed) this.send(runtime, { id: message.id, error: {
        code: -32000, message: 'Original development Codex account tokens unavailable',
      } });
    }
  }

  private receive(runtime: Runtime, message: any): void {
    if (runtime.closed) return;
    if (message.id !== undefined && message.method === 'account/chatgptAuthTokens/refresh') {
      void this.refreshDevelopmentAccountTokens(runtime, message).catch(() => this.terminate(runtime));
      return;
    }
    if (message.method && message.id !== undefined) {
      const params = message.params ?? {}, meta = params._meta ?? {};
      let turn: any;
      try { turn = JSON.parse(meta['x-codex-turn-metadata']); } catch { /* deny */ }
      // The registry already admits this execution. Verified VMs accept native browser/computer
      // form permissions by connector family; physical runtimes keep their existing policy.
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
      const vmPermission = runtime.vmNativePermissions &&
        (meta.connector_id === 'browser-use' ||
          (!runtime.browserOnly && meta.connector_id === 'computer-use'));
      const approved = message.method === 'mcpServer/elicitation/request' &&
        params.serverName === 'cua_repl' && params.mode === 'form' &&
        params.threadId === runtime.threadId && runtime.activeTurn &&
        turn?.session_id === runtime.nativeSessionId && turn?.turn_id === runtime.activeTurn &&
        (vmPermission || access);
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
        computerAppStateTool: meta.tool_name === 'get_app_state', access,
        vmNativePermissions: runtime.vmNativePermissions, vmPermission, approved: Boolean(approved),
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
    runtime.browserAdmission = undefined;
    runtime.browserAccessClose?.();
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

  private async start(employeeId: string, sessionId: string, signal?: AbortSignal): Promise<Runtime> {
    const nativeAssetBinding = this.nativeAssetBindings.get(this.key(employeeId, sessionId));
    if (process.platform === 'win32' && process.env.AGLIT_LOCAL_GUEST === '1' && !nativeAssetBinding)
      throw new Error('Current original Windows native assets must be prepared before runtime startup');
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
    const sessionPath = employeeStoragePath(PathManager.getUserDataPath(), employeeId, 'sessions', sessionId);
    const home = path.join(sessionPath, this.browserOnly ? '.codex-browser' : '.codex-computer');
    fs.mkdirSync(home, { recursive: true, mode: 0o700 });
    // Preserve the customer's private guest/session capability. Other native
    // browser execution uses the upstream local driver without model credentials.
    const developmentAccount = usesCustomerDevelopmentCodexAccount();
    const localBrowser = this.browserOnly && (process.env.AGLIT_LOCAL_GUEST !== '1' || developmentAccount);
    if (localBrowser && process.platform === 'darwin') {
      // Launch once per browser runtime; LaunchServices reuses the user's Chrome.
      await new Promise<void>((resolve, reject) => execFile('/usr/bin/open',
        ['-g', '-b', 'com.google.Chrome'], { timeout: 10_000, signal }, error => error ? reject(error) : resolve()));
    } else if (localBrowser && process.platform === 'win32') {
      const { container } = await import('tsyringe');
      const { DesktopService } = await import('./desktop-automation-service');
      const launched = await container.resolve(DesktopService).openApplicationWithAutomation({
        // Chrome child processes may never own a window. The extension handshake below
        // establishes browser readiness without waiting on an arbitrary process HWND.
        appName: 'chrome.exe', activate: false, waitForLaunch: false,
      });
      if (!launched?.success) throw new Error(launched?.error || 'Google Chrome could not be opened.');
    }
    let relayBaseUrl: string | undefined;
    let customerBrowser: Awaited<ReturnType<typeof resolveCustomerNativeBrowserClient>> | undefined;
    let customerCancellation: AbortController | undefined;
    if (this.browserOnly && !localBrowser) {
        // Windows resolution is a held native worker capability; no macOS UID claims.
        customerCancellation = new AbortController();
        customerBrowser = await resolveCustomerNativeBrowserClient({
          profile: PathManager.getUserDataPath(), sessionId, signal: customerCancellation.signal,
          assertGuestSession: () => assertCustomerNativeBrowserSession(PathManager.getUserDataPath(), sessionId, customerCancellation!.signal),
        });
        relayBaseUrl = customerBrowser.proxyBaseUrl;
    }
    const windowsCapture = !this.browserOnly && process.platform === 'win32';
    const macReadiness = !this.browserOnly && process.platform === 'darwin' && process.env.AGLIT_LOCAL_GUEST === '1';
    const skyDiagnostics = !this.browserOnly && process.env.AGLIT_NATIVE_SKY_DIAGNOSTICS === '1';
    if (localBrowser || relayBaseUrl || skyDiagnostics || windowsCapture || macReadiness) {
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
      if ((localBrowser || relayBaseUrl || skyDiagnostics || windowsCapture || macReadiness) && relative === '.tmp/plugins') continue;
      const from = path.join(source, relative), to = path.join(home, relative);
      if (!fs.existsSync(from)) continue;
      fs.mkdirSync(path.dirname(to), { recursive: true, mode: 0o700 });
      // Directory junctions work for standard Windows users without Developer Mode.
      if (!fs.existsSync(to)) fs.symlinkSync(from, to, process.platform === 'win32' ? 'junction' : 'dir');
    }
    const quoted = JSON.stringify(path.join(home, '.tmp', 'bundled-marketplaces', 'openai-bundled'));
    const affinityId = `nb1_${Date.now()}_${randomUUID()}`;
    if (localBrowser || customerBrowser) {
      try { await awaitNativeBrowserExtension(source, employeeId, async () => {
        signal?.throwIfAborted(); await customerBrowser?.assertLive();
      }, signal); } catch (error) { customerCancellation?.abort(); throw error; }
    }
    const browserRuntime = relayBaseUrl
      ? prepareCodexBrowserAuthRelay({ source, home, affinityId, proxyBaseUrl: relayBaseUrl,
          ...(customerBrowser ? { customerHeaders: customerBrowser.headers(affinityId) } : {}) })
      : localBrowser ? (developmentAccount ? prepareCustomerDevelopmentBrowserRuntime : prepareCodexBrowserLocalRuntime)({ source, home, affinityId }) : undefined;
    const preparedPlugin = browserRuntime ?? (windowsCapture || skyDiagnostics || macReadiness
      ? prepareCodexSkyRuntime(source, home, windowsCapture ? 'windows-capture' : macReadiness ? 'mac-readiness' : 'diagnostics') : undefined);
    const pluginConfig = preparedPlugin?.config ?? '[plugins."unified-computer-use@openai-bundled"]\nenabled=true\n';
    fs.writeFileSync(path.join(home, 'config.toml'),
      `approval_policy="on-request"\nsandbox_mode="read-only"\ncli_auth_credentials_store="ephemeral"\n[marketplaces.openai-bundled]\nsource_type="local"\nsource=${quoted}\n${pluginConfig}`, { mode: 0o600 });
    const cli = PathManager.getCodexCliPath();
    const args = /\.(c?js|mjs)$/.test(cli) ? [cli, 'app-server', '--stdio'] : ['app-server', '--stdio'];
    const nativeEnv: NodeJS.ProcessEnv = { ...process.env, CODEX_HOME: home };
    if (developmentAccount) removeDevelopmentCodexProxyEnvironment(nativeEnv);
    for (const key of ['OPENAI_API_KEY', 'CODEX_API_KEY', 'CODEX_ACCESS_TOKEN', 'OPENAI_BASE_URL']) delete nativeEnv[key];
    const command = resolveCodexNativeCommand(/\.(c?js|mjs)$/.test(cli)
      ? PathManager.getNodeExecutablePath() : cli, args, nativeEnv);
    const vmNativePermissions = await usesVmNativePermissionPolicy();
    let browserRuntimeOwner: Runtime | undefined;
    const browserExecutorId = randomUUID();
    const browserAccess = localBrowser && process.platform === 'darwin'
      ? await startNativeBrowserAccessHost({ executorId: browserExecutorId, assertAdmitted: async request => {
        const owner = browserRuntimeOwner;
        const admission = owner?.browserAdmission;
        const assertCurrent = () => {
          if (!owner || !admission || owner.closed || owner.child.exitCode !== null ||
              owner.child.signalCode !== null || owner.browserAdmission !== admission ||
              !owner.activeTurn || request.sessionId !== owner.nativeSessionId ||
              request.turnId !== owner.activeTurn || admission.signal?.aborted ||
              Date.now() >= admission.expiresAt) throw new Error('Live admitted browser invocation required');
        };
        assertCurrent();
        await admission!.assertAdmitted();
        assertCurrent();
      } }) : undefined;
    if (browserAccess) Object.assign(command.env, browserAccess.env);
    let child: ChildProcessWithoutNullStreams;
    try { child = spawn(command.command, command.args, {
      cwd: sessionPath, env: command.env, stdio: 'pipe', windowsHide: true,
    }); } catch (error) { browserAccess?.close(); throw error; }
    let childDidClose!: () => void;
    const childClosed = new Promise<void>(resolve => { childDidClose = resolve; });
    const runtime: Runtime = { child, threadId: '', nativeSessionId: '', nextId: 0, pending: new Map(),
      nativeAssetBinding, childDidClose: false, childClosed,
      ...(browserAccess ? { browserAccessClose: browserAccess.close } : {}),
      buffer: '', queue: Promise.resolve(), closed: false, browserOnly: this.browserOnly, queued: 0,
      nativeTurnId: randomUUID(), vmNativePermissions,
      ...(preparedPlugin?.customerCaptureConsent === true ? { customerCaptureConsent: true as const } : {}), ...(customerBrowser && customerCancellation
        ? { customerBrowser: { assertLive: customerBrowser.assertLive, cancellation: customerCancellation } } : {}) };
    browserRuntimeOwner = runtime;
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

    child.once('close', () => {
      runtime.childDidClose = true; childDidClose();
      const key = this.key(employeeId, sessionId), entry = this.runtimes.get(key);
      if (entry) void entry.then(current => {
        if (current === runtime && runtime.closed && !this.nativeRefreshes.has(key) && this.runtimes.get(key) === entry) {
          this.runtimes.delete(key); this.nativeAssetBindings.delete(key);
        }
      }).catch(() => {});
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
      if (developmentAccount) {
        try {
          const tokens = await readCustomerDevelopmentCodexAuthTokens(sessionId);
          const login = await this.request(runtime, 'account/login/start', {
            type: 'chatgptAuthTokens', ...tokens,
          });
          if (login?.type !== 'chatgptAuthTokens') throw new Error('Unexpected login mode');
          runtime.developmentAccount = { sessionId, accountId: tokens.chatgptAccountId };
        } catch {
          throw new Error('Original development Codex account login failed');
        }
      }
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
    } catch (error) { this.terminate(runtime); await this.awaitChildClosure(runtime); throw error; }
  }

  /** Native composition only. Catalog admission is necessary, not browser-action proof. */
  async inspectNativeTools(employeeId: string, sessionId: string): Promise<{
    runtimeId: string; nativeSessionId: string; server: 'cua_repl'; available: boolean; tools: string[];
  }> {
    const key = this.key(employeeId, sessionId);
    let entry: Promise<Runtime>;
    let runtime: Runtime;
    for (;;) {
      const refresh = this.nativeRefreshes.get(key); if (refresh) { await refresh; continue; }
      const selected = this.runtimes.get(key);
      if (!selected && this.runtimes.size >= 8) throw new Error('Native runtime capacity reached');
      entry = selected ?? this.start(employeeId, sessionId);
      if (!selected) this.runtimes.set(key, entry);
      try { runtime = await entry; } catch (error) { if (!(error instanceof NativeRuntimeClosureUnconfirmed) && this.runtimes.get(key) === entry) this.runtimes.delete(key); throw error; }
      if (!this.nativeRefreshes.has(key) && this.runtimes.get(key) === entry) break;
    }
    // Enqueue synchronously after the final barrier/entry check.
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
          if (this.runtimes.get(key) === entry) void this.closeOwned(employeeId, sessionId, entry).catch(() => {});
        }, 120000);
        runtime.idle.unref();
      }
    }
  }

  async execute(employeeId: string, sessionId: string, code: string, title: string,
    signal?: AbortSignal, captureOnly = false, assertAdmitted?: () => Promise<void>): Promise<{ result: NativeRecord; invocationId: string }> {
    const key = this.key(employeeId, sessionId);
    let entry: Promise<Runtime>;
    let runtime: Runtime;
    for (;;) {
      const refresh = this.nativeRefreshes.get(key); if (refresh) { await refresh; continue; }
      if (signal?.aborted) throw new Error('Native computer execution cancelled.');
      const selected = this.runtimes.get(key);
      if (!selected && this.runtimes.size >= 8) throw new Error('Native runtime capacity reached; close an idle runtime.');
      entry = selected ?? this.start(employeeId, sessionId, signal);
      if (!selected) this.runtimes.set(key, entry);
      try { runtime = await entry; } catch (error) { if (!(error instanceof NativeRuntimeClosureUnconfirmed) && this.runtimes.get(key) === entry) this.runtimes.delete(key); throw error; }
      if (!this.nativeRefreshes.has(key) && this.runtimes.get(key) === entry) break;
    }
    // No await before this action joins the owned runtime queue.
    if (signal?.aborted) {
      if (!runtime.lastTurn) this.retireRuntime(key, entry, runtime);
      throw new Error('Native computer execution cancelled.');
    }
    if (runtime.queued >= 8) throw new Error('Native execution queue is full; execution was not started.');
    runtime.queued++;
    const operation = runtime.queue.catch(() => {}).then(async () => {
      if (runtime.customerBrowser) {
        try { await runtime.customerBrowser.assertLive(); }
        catch (error) {
          // A timed-out observation grants no execution. Preserve the already
          // approved REPL and its existing idle deadline; do not replay input.
          if (signal?.aborted || !(error instanceof CustomerWindowsBrowserReadinessTimeout)) this.retireRuntime(key, entry, runtime);
          throw error;
        }
      }
      if (signal?.aborted) {
        if (!runtime.lastTurn) this.retireRuntime(key, entry, runtime);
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
      runtime.browserAdmission = assertAdmitted ? { id: invocationId, expiresAt: Date.now() + 120_000,
        signal, assertAdmitted } : undefined;
      let captureConsent: CaptureConsentWatch | NativeCaptureConsentWatch | undefined;
      const cancel = () => {
        // A bounded screenshot has no input side effect. Drain it without
        // publishing a late frame; killing it would strand the native debugger.
        if (!captureOnly) this.retireRuntime(key, entry, runtime);
        void captureConsent?.stop();
      };
      signal?.addEventListener('abort', cancel, { once: true });
      try {
        // This direct registry request owns its consent watcher in Desktop,
        // independently of the vendor service's own responsibility/AX result.
        // Provider-owned Sky calls keep their existing separate path.
        if (!runtime.browserOnly && runtime.customerCaptureConsent === true && process.platform === 'darwin' &&
            readCustomerGuestLocalOwner()?.kind === 'customer-local-guest-owner-v1') {
          await assertCustomerNativeBrowserSession(PathManager.getUserDataPath(), sessionId, signal ?? AbortSignal.timeout(8000));
          if (signal?.aborted || runtime.closed || this.runtimes.get(key) !== entry)
            throw new Error('Original native computer request changed');
          captureConsent = await (customerCaptureConsentRuntime ??= createNativeCaptureConsentRuntime()).acquire();
          // Cancellation can arrive while acquire waits for native admission.
          // The finally block owns the newly returned watch even in that race.
          if (signal?.aborted || runtime.closed || this.runtimes.get(key) !== entry)
            throw new Error('Original native computer request changed');
        } else if (!runtime.browserOnly && runtime.customerCaptureConsent !== true) captureConsent = watchManagedCaptureConsent();
        const result = await this.request(runtime, 'mcpServer/tool/call', {
          threadId: runtime.threadId, server: 'cua_repl', tool: 'js', arguments: { code, title },
          _meta: { 'x-codex-turn-metadata': JSON.stringify({ session_id: runtime.nativeSessionId, turn_id: runtime.nativeTurnId }) },
        });
        if (process.env.AGLIT_NATIVE_CONTROL_DIAGNOSTICS === '1') {
          const meta = result?._meta;
          const startup = meta?.['aglit/nativeStartupReadiness'];
          if (startup && Object.keys(startup).sort().join(',') === 'attempt,reason,surface' &&
              ['browser','desktop'].includes(startup.surface) && Number.isInteger(startup.attempt) && startup.attempt >= 1 && startup.attempt <= 4 &&
              ['backend-pending','transport-pending','permission-pending','permission-denied','sender-denied','version-mismatch','startup-failed'].includes(startup.reason))
            this.diagnostic(runtime, 'native-startup-readiness', startup);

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
        const consent = await captureConsent?.complete();
        if (consent) result._meta = { ...result._meta, managedNativeCaptureConsent: consent };
        if (runtime.deniedRequest) result._meta = { ...result._meta, nativeApprovalDenied: runtime.deniedRequest };
        if (process.env.AGLIT_LOCAL_GUEST === '1' && !result.isError && !runtime.deniedRequest && !signal?.aborted && !runtime.closed) {
          await assertCustomerNativeBrowserSession(PathManager.getUserDataPath(), sessionId, signal ?? AbortSignal.timeout(8000));
          customerRegistryExecutions.set(key, { runtime, observation: { employeeId, sessionId,
            threadId: runtime.threadId, nativeSessionId: runtime.nativeSessionId,
            invocationId, completedAt: Date.now(), browserOnly: runtime.browserOnly } });
        }
        return { result, invocationId };
      } finally {
        await captureConsent?.stop();
        runtime.browserAdmission = undefined;
        runtime.activeTurn = undefined; signal?.removeEventListener('abort', cancel);
        // A cancelled read-only capture drains before retiring its cached native-turn grant.
        if (captureOnly && signal?.aborted) this.retireRuntime(key, entry, runtime);
        if (runtime.closed && this.runtimes.get(key) === entry && (!this.isCustomerWindowsNativeRuntime() ||
            runtime.childDidClose && !this.nativeRefreshes.has(key))) this.runtimes.delete(key);
        else if (!runtime.closed) {
          runtime.idle = setTimeout(() => {
            if (this.runtimes.get(key) === entry) void this.closeOwned(employeeId, sessionId, entry).catch(() => {});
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

  async close(employeeId: string, sessionId: string): Promise<void> {
    await this.closeOwned(employeeId, sessionId);
  }

  private async closeOwned(employeeId: string, sessionId: string, expected?: Promise<Runtime>): Promise<void> {
    const key = this.key(employeeId, sessionId);
    if (!this.isCustomerWindowsNativeRuntime()) {
      const entry = this.runtimes.get(key);
      if (expected && entry !== expected) return;
      this.runtimes.delete(key);
      if (entry) await this.closeRuntime(await entry);
      return;
    }
    const previous = this.nativeRefreshes.get(key);
    const closing = (async () => {
      if (previous) await previous;
      const entry = this.runtimes.get(key);
      if (expected && entry !== expected) return;
      if (entry) {
        let runtime: Runtime;
        try { runtime = await entry; }
        catch (error) {
          if (!(error instanceof NativeRuntimeClosureUnconfirmed)) throw error;
          runtime = error.runtime;
        }
        if (expected) {
          // Idle cleanup may have raced a newly admitted action or catalog
          // read. It never has the explicit Stop authority to cancel either.
          await runtime.queue.catch(() => {});
          if (this.runtimes.get(key) !== entry) return;
        }
        if (runtime.idle) clearTimeout(runtime.idle);
        // Explicit Stop cancels busy input once it owns the barrier; idle
        // cleanup and vendor migration drain before reaching this point.
        await this.closeRuntime(runtime); await this.awaitChildClosure(runtime);
      }
      if (this.runtimes.get(key) === entry) { this.runtimes.delete(key); this.nativeAssetBindings.delete(key); }
    })();
    this.nativeRefreshes.set(key, closing);
    try { await closing; }
    finally { if (this.nativeRefreshes.get(key) === closing) this.nativeRefreshes.delete(key); }
  }

  private async awaitChildClosure(runtime: Runtime): Promise<void> {
    if (!this.isCustomerWindowsNativeRuntime() || runtime.childDidClose) return;
    let timer: NodeJS.Timeout | undefined;
    try { await Promise.race([runtime.childClosed, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new NativeRuntimeClosureUnconfirmed(runtime)), 8000);
    })]); } finally { if (timer) clearTimeout(timer); }
  }

  private async closeRuntime(runtime: Runtime): Promise<void> {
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
