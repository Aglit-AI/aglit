import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'child_process';
import { randomUUID } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { StringDecoder } from 'string_decoder';
import { PathManager } from '../../utils/path-manager';
import { resolveCodexNativeCommand } from './codex-native-command';
import { isNativeVmGrant, type NativeIoPolicyGrant } from './native-io-policy';

export interface NativeExecOptions {
  cwd: string;
  /** Opaque in-memory receipt issued only from authenticated registry admission. */
  policyGrant?: NativeIoPolicyGrant;
  env?: NodeJS.ProcessEnv;
  /** Backend-supplied stdin bytes, sent through the native process receipt. */
  stdin?: Buffer;
  writableRoots?: string[];
  timeoutMs?: number;
  outputBytesCap?: number;
  abortSignal?: AbortSignal;
  onOutput?: (text: string, stream: 'stdout' | 'stderr') => void;
  /** Backend policy only; never copied from tool arguments. */
  networkAccess?: boolean;
}
export interface NativeExecResult { exitCode: number; stdout: string; stderr: string; outputTruncated?: boolean; outputDeliveryFailed?: boolean }
export interface NativeTerminal {
  isAlive(): boolean;
  write(data: string): void;
  resize(cols: number, rows: number): void;
  kill(signal?: string): void;
  onData(handler: (data: string) => void): { dispose(): void };
  onExit(handler: (event: { exitCode: number; signal: number }) => void): void;
}
export interface NativeIdleTerminalReleaseGuard {
  /** Rechecks the exact retained handle after the asynchronous native inventory. */
  canRelease(terminal: NativeTerminal): boolean;
}
/** Replaceable execution boundary. Registry authorization and Aglit's stream/proof
 * projection stay outside the implementation; callers never supply raw sandboxes. */
export interface NativeIoBackend {
  exec(command: string[], options: NativeExecOptions): Promise<NativeExecResult>;
  spawnTerminal(command: string[], options: NativeExecOptions & { cols?: number; rows?: number }): NativeTerminal;
  readFile(file: string): Promise<Buffer>;
  writeFile(file: string, data: Buffer): Promise<void>;
  removeFile(file: string): Promise<void>;
  copyFile(source: string, destination: string): Promise<void>;
  createDirectory(directory: string): Promise<void>;
  executePatch(patch: string, cwd: string, writableRoots: string[], policyGrant?: NativeIoPolicyGrant): Promise<NativeExecResult>;
  execRipgrep(args: string[], options: NativeExecOptions): Promise<NativeExecResult>;
  getIdleTerminalReleaseGuard(): Promise<NativeIdleTerminalReleaseGuard | null>;
  stop(): void;
  shutdown(): Promise<void>;
}
type Pending = { method: string; resolve: (value: any) => void; reject: (error: Error) => void; timer: NodeJS.Timeout };
type Output = { stdout: StringDecoder; stderr: StringDecoder; capReached: boolean; deliveryFailed: boolean; terminalCommand?: string; startedAtMs?: number; callback: NonNullable<NativeExecOptions['onOutput']> };

/** BSD ps etime: [[dd-]hh:]mm:ss. */
const parseElapsedSeconds = (value: string): number | null => {
  const match = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/.exec(value);
  if (!match) return null;
  return Number(match[1] ?? 0) * 86_400 + Number(match[2] ?? 0) * 3_600 +
    Number(match[3]) * 60 + Number(match[4]);
};

/** Credential-free local executor. Registry/path authorization belongs to the caller;
 * this service owns the native sandbox, process receipts and isolated runtime. */
export class CodexNativeIoService implements NativeIoBackend {
  private child?: ChildProcessWithoutNullStreams;
  private home?: string;
  private startup?: Promise<void>;
  private nextId = 0;
  private buffer = '';
  private wireDecoder = new StringDecoder('utf8');
  private readonly pending = new Map<number, Pending>();
  private readonly outputs = new Map<string, Output>();
  private readonly terminalHandles = new WeakMap<NativeTerminal, string>();
  private activityRevision = 0;
  private active = 0;
  private drainingReads = false;
  private idle?: NodeJS.Timeout;
  private nativeCommand?: string;
  private applyPatchAlias?: string;
  private closing = false;
  private cleanup = Promise.resolve();

  private async start(): Promise<void> {
    if (this.closing) throw new Error('Native I/O backend is shutting down');
    if (this.idle) clearTimeout(this.idle);
    if (this.startup) return this.startup;
    this.startup = this.launch();
    try { await this.startup; } catch (error) { this.stop(); throw error; }
  }

  private async launch(): Promise<void> {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-codex-io-'));
    this.home = home;
    fs.writeFileSync(path.join(home, 'config.toml'),
      'approval_policy="on-request"\nsandbox_mode="read-only"\ncli_auth_credentials_store="ephemeral"\n', { mode: 0o600 });
    const env: NodeJS.ProcessEnv = {};
    for (const key of ['PATH', 'Path', 'HOME', 'USERPROFILE', 'TMPDIR', 'TEMP', 'TMP', 'LANG', 'USER', 'LOGNAME', 'SHELL', 'SystemRoot', 'COMSPEC']) {
      if (process.env[key] !== undefined) env[key] = process.env[key];
    }
    env.CODEX_HOME = home;
    const cli = PathManager.getCodexCliPath();
    const js = /\.(c?js|mjs)$/.test(cli);
    const command = resolveCodexNativeCommand(js ? PathManager.getNodeExecutablePath() : cli,
      js ? [cli, 'app-server', '--stdio'] : ['app-server', '--stdio'], env);
    // The internal apply-patch entrypoint belongs to the native binary, not its JS launcher.
    if (/\.(c?js|mjs)$/.test(command.args[0] || '')) throw new Error('Reviewed native Codex executable unavailable');
    this.nativeCommand = command.command;
    const child = spawn(command.command, command.args, { cwd: home, env: command.env, stdio: 'pipe', windowsHide: true, detached: process.platform !== 'win32' });
    this.child = child;
    child.stdout.on('data', chunk => { if (this.child === child) this.consume(this.wireDecoder.write(chunk)); });
    child.stderr.on('data', () => { /* Native diagnostic output may contain paths; never forward it. */ });
    child.once('error', error => { if (this.child === child) this.fail(error); });
    child.once('exit', () => { if (this.child === child) this.fail(new Error('Native I/O runtime exited')); });
    await this.request('initialize', { clientInfo: { name: 'aglit_native_io', version: '1.0.0' }, capabilities: { experimentalApi: true } });
    this.send({ method: 'initialized' });
  }

  private send(message: unknown): void {
    if (!this.child || this.child.stdin.destroyed) throw new Error('Native I/O runtime unavailable');
    this.child.stdin.write(JSON.stringify(message) + '\n');
  }
  private consume(text: string): void {
    this.buffer += text;
    if (Buffer.byteLength(this.buffer) > ([...this.pending.values()].some(pending => pending.method === 'fs/readFile') ? 150 : 32) * 1024 * 1024) { this.fail(new Error('Oversized native I/O message')); return; }
    let newline: number;
    while ((newline = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, newline); this.buffer = this.buffer.slice(newline + 1);
      if (!line.trim()) continue;
      let message: any;
      try { message = JSON.parse(line); } catch { this.fail(new Error('Malformed native I/O response')); return; }
      if (message.method && message.id !== undefined) {
        // No login or native approval is silently granted by this layer.
        this.send({ id: message.id, error: { code: -32601, message: 'Native interactive requests are not authorized in local I/O' } });
      } else if (message.method === 'command/exec/outputDelta') {
        const output = this.outputs.get(message.params?.processId);
        const stream: unknown = message.params?.stream;
        if (output && (stream === 'stdout' || stream === 'stderr') && typeof message.params.deltaBase64 === 'string') {
          const decoded = output[stream].write(Buffer.from(message.params.deltaBase64, 'base64'));
          if (decoded) this.deliver(output, decoded, stream);
          if (message.params.capReached) output.capReached = true;
        }
      } else if (typeof message.id === 'number') {
        const pending = this.pending.get(message.id);
        if (!pending) continue;
        clearTimeout(pending.timer); this.pending.delete(message.id);
        if (message.error) pending.reject(new Error(message.error.message || 'Native I/O request failed'));
        else pending.resolve(message.result);
      }
    }
  }
  private deliver(output: Output, text: string, stream: 'stdout' | 'stderr'): void {
    try { output.callback(text, stream); } catch {
      output.deliveryFailed = true;
      console.warn('[CodexNativeIo] An owned output subscriber failed; command output remains captured.');
    }
  }
  private request(method: string, params: unknown, timeoutMs = 15000): Promise<any> {
    // Closing an already inspected handle cannot start new work. Every other
    // native operation invalidates any outstanding idle-release snapshot.
    if (method !== 'command/exec/terminate') this.activityRevision++;
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(Object.assign(new Error(`Native ${method} request timed out`), { indeterminate: true })); }, timeoutMs);
      this.pending.set(id, { method, resolve, reject, timer });
      try { this.send({ id, method, params }); } catch (error) { clearTimeout(timer); this.pending.delete(id); reject(error); }
    });
  }
  private fail(error: Error): void {
    Object.assign(error, { indeterminate: true });
    for (const pending of this.pending.values()) { clearTimeout(pending.timer); pending.reject(error); }
    this.pending.clear(); this.stop();
  }
  async shutdown(): Promise<void> {
    this.closing = true;
    try {
      if (this.startup) await this.startup.catch(() => {});
      const handles = [...this.outputs.keys()];
      await Promise.allSettled(handles.map(processId => this.request('command/exec/terminate', { processId }, 3000)));
      const deadline = Date.now() + 2000;
      while ([...this.pending.values()].some(pending => pending.method === 'command/exec') && Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 20));
      }
    } finally { this.stop(); await this.cleanup; }
  }
  stop(): void {
    const child = this.child; this.child = undefined; this.startup = undefined;
    for (const pending of this.pending.values()) { clearTimeout(pending.timer); pending.reject(Object.assign(new Error('Native I/O runtime stopped'), { indeterminate: true, code: 'NATIVE_IO_STOPPED' })); }
    this.pending.clear();
    this.buffer = ''; this.wireDecoder = new StringDecoder('utf8'); this.nativeCommand = undefined; this.applyPatchAlias = undefined;
    if (this.idle) clearTimeout(this.idle);
    const home = this.home; this.home = undefined;
    const removeHome = () => {
      if (home) fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    };
    // TerminateProcess is asynchronous on Windows. Keep the private home until
    // the actual child closes, rather than deleting its still-open cwd.
    if (child && child.exitCode === null && child.signalCode === null) {
      const closed = new Promise<void>(resolve => child.once('close', () => resolve()));
      const cleanup = closed.then(removeHome);
      this.cleanup = Promise.all([this.cleanup, cleanup]).then(() => {});
      // stop() also serves synchronous failure/idle callers; shutdown awaits it.
      this.cleanup.catch(() => console.warn('[CodexNativeIo] Temporary home cleanup failed after native exit.'));
      if (!child.killed) {
        if (process.platform !== 'win32' && child.pid) { try { process.kill(-child.pid, 'SIGTERM'); } catch { child.kill(); } }
        else child.kill();
      }
    } else {
      const cleanup = Promise.resolve().then(removeHome);
      this.cleanup = Promise.all([this.cleanup, cleanup]).then(() => {});
      this.cleanup.catch(() => console.warn('[CodexNativeIo] Temporary home cleanup failed after native exit.'));
    }
  }

  private release(): void {
    this.active--;
    if (this.active === 0) { this.idle = setTimeout(() => this.stop(), 30000); this.idle.unref(); }
  }
  async getIdleTerminalReleaseGuard(): Promise<NativeIdleTerminalReleaseGuard | null> {
    if (process.platform === 'win32') return null;
    const child = this.child;
    const command = this.nativeCommand;
    const revision = this.activityRevision;
    const available = () => this.child === child && Boolean(child?.pid) && !child!.killed &&
      child!.exitCode === null && child!.signalCode === null && !this.closing &&
      this.activityRevision === revision && this.outputs.size > 0 && this.active === this.outputs.size &&
      [...this.outputs.values()].every(output => Boolean(output.terminalCommand) &&
        output.startedAtMs !== undefined) &&
      [...this.pending.values()].every(pending => pending.method === 'command/exec');
    if (!child?.pid || !command || !available()) return null;
    try {
      // command/exec's processId is opaque and is not an OS PID. Inspect the
      // backend's actual ChildProcess receipt instead and identify each shell
      // individually. The previous cohort rule (every helper child had to be a
      // childless known shell and no other native job could be running) held
      // every idle shell whenever any one terminal ran a command, so busy
      // devices accumulated dozens of login shells until the app restarted.
      const stdout = await new Promise<string>((resolve, reject) => {
        execFile('/bin/ps', ['-ww', '-axo', 'pid=,ppid=,uid=,etime=,comm='],
          { timeout: 2000, maxBuffer: 4 * 1024 * 1024, encoding: 'utf8' },
          (error, output) => error ? reject(error) : resolve(output));
      });
      const sampledAtMs = Date.now();
      if (!available()) return null;
      const rows = stdout.trim().split('\n').map(line => {
        const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(.+)$/.exec(line);
        if (!match) throw new Error('Native process inventory is incomplete');
        return { pid: Number(match[1]), parent: Number(match[2]), uid: Number(match[3]),
          elapsedSeconds: parseElapsedSeconds(match[4]), command: match[5].trim() };
      });
      const owner = rows.find(row => row.pid === child.pid);
      const uid = process.getuid?.();
      if (!owner || uid === undefined || owner.uid !== uid || owner.parent !== process.pid ||
          fs.realpathSync(owner.command) !== fs.realpathSync(command)) return null;
      const parents = new Set(rows.map(row => row.parent));
      const realpath = (file: string): string | null => {
        try { return fs.realpathSync(file); } catch { return null; }
      };
      const children = rows.filter(row => row.parent === child.pid);
      if (children.length !== this.outputs.size || children.some(row =>
        row.uid !== uid || row.elapsedSeconds === null)) return null;
      const shells = children.map(row => ({
        ...row,
        executable: realpath(row.command),
        startedAtMs: sampledAtMs - row.elapsedSeconds! * 1000,
      }));
      // Match each owned terminal to the helper children that can be its shell: same
      // executable, started within the dispatch window. A shell with its own children
      // is never released.
      const candidatesByOutput = new Map<string, number[]>();
      const outputsByShell = new Map<number, string[]>();
      for (const [processId, output] of this.outputs) {
        if (!output.terminalCommand || output.startedAtMs === undefined) return null;
        if (!['bash', 'zsh', 'sh', 'fish', 'dash', 'ksh', 'csh', 'tcsh'].includes(path.basename(output.terminalCommand))) return null;
        const executable = realpath(output.terminalCommand);
        if (!executable) return null;
        const candidates = shells.filter(shell => shell.executable === executable &&
          shell.startedAtMs >= output.startedAtMs! - 2_000 &&
          shell.startedAtMs <= output.startedAtMs! + 15_000);
        candidatesByOutput.set(processId, candidates.map(shell => shell.pid));
        for (const shell of candidates)
          outputsByShell.set(shell.pid, [...(outputsByShell.get(shell.pid) ?? []), processId]);
      }
      // Opaque terminal IDs have no OS PID receipt. An unmatched exec-replaced terminal or
      // non-TTY job must not stand in for another shell, so every one of them needs a match.
      if ([...candidatesByOutput.values()].some(pids => pids.length === 0) ||
          shells.some(shell => !outputsByShell.has(shell.pid))) return null;
      // Terminals reopened together after an app restart match each other's shells. Which one
      // is which does not matter when the group has as many terminals as shells and none of
      // those shells has a child: every terminal in it is idle. Otherwise hold that group
      // only. Holding every terminal instead kept all idle shells until the app restarted
      // (2026-12-22: 0 of 17 released, 16 of them idle).
      const releasable = new Set<string>();
      const grouped = new Set<string>();
      for (const first of candidatesByOutput.keys()) {
        if (grouped.has(first)) continue;
        const groupOutputs = new Set([first]);
        const groupShells = new Set<number>();
        for (const processId of groupOutputs) {
          for (const pid of candidatesByOutput.get(processId)!) {
            groupShells.add(pid);
            for (const other of outputsByShell.get(pid)!) groupOutputs.add(other);
          }
        }
        for (const processId of groupOutputs) grouped.add(processId);
        if (groupOutputs.size !== groupShells.size || [...groupShells].some(pid => parents.has(pid))) continue;
        for (const processId of groupOutputs) releasable.add(processId);
      }
      if (!available() || releasable.size === 0) return null;
      return { canRelease: terminal => {
        const processId = this.terminalHandles.get(terminal);
        return available() && Boolean(processId && releasable.has(processId) &&
          this.outputs.has(processId)) && terminal.isAlive();
      } };
    } catch {
      // A failed or unknown native inventory is never evidence of an idle shell.
      return null;
    }
  }
  private policy(options: NativeExecOptions, command: string[]): object {
    if (!path.isAbsolute(options.cwd)) throw new Error('Native execution requires an absolute authorized cwd');
    if (options.policyGrant !== undefined) {
      if (!isNativeVmGrant(options.policyGrant, (command.length === 3 && command[0] === this.nativeCommand && command[1] === '--codex-run-as-apply-patch') || (command.length === 1 && command[0] === this.applyPatchAlias))) throw new Error('Invalid native execution policy receipt');
      return { type: 'dangerFullAccess' };
    }
    const roots = options.writableRoots || [];
    if (roots.some(root => !path.isAbsolute(root))) throw new Error('Native writable roots must be absolute');
    return roots.length ? { type: 'workspaceWrite', writableRoots: roots, networkAccess: options.networkAccess === true,
      excludeSlashTmp: true, excludeTmpdirEnvVar: true } : { type: 'readOnly', networkAccess: options.networkAccess === true };
  }
  private async run(command: string[], options: NativeExecOptions, processId: string, tty?: { cols: number; rows: number }, onDispatch?: () => void): Promise<NativeExecResult> {
    let policy = this.policy(options, command);
    if (!command.length || command.some(arg => typeof arg !== 'string' || arg.includes('\0'))) throw new Error('Invalid native command argv');
    if (options.abortSignal?.aborted) throw new Error('Command aborted');
    this.active++;
    let abort: (() => void) | undefined;
    let stdout = ''; let stderr = '';
    try {
      await this.start();
      if (this.closing) throw new Error('Native I/O backend is shutting down');
      policy = this.policy(options, command);
      if (options.abortSignal?.aborted) throw new Error('Command aborted');
      this.outputs.set(processId, { stdout: new StringDecoder('utf8'), stderr: new StringDecoder('utf8'), capReached: false, deliveryFailed: false, ...(tty ? { terminalCommand: command[0], startedAtMs: Date.now() } : {}), callback: (text, stream) => { if (!tty) { if (stream === 'stdout') stdout += text; else stderr += text; } options.onOutput?.(text, stream); } });
      abort = () => { void this.request('command/exec/terminate', { processId }).catch(() => {}); };
      options.abortSignal?.addEventListener('abort', abort, { once: true });
      const env: Record<string, string | null> = {};
      for (const [key, value] of Object.entries(options.env || {})) if (value !== undefined) env[key] = value;
      // The I/O server itself stays credential-free. Explicit backend-selected
      // child environment belongs to the authorized program (including model/proxy
      // configuration) and must not be replaced with the executor's private home.
      const response = this.request('command/exec', {
        command, cwd: options.cwd, env, processId, sandboxPolicy: policy,
        ...(options.stdin ? { streamStdin: true } : {}),
        ...(tty ? { tty: true, size: tty, disableTimeout: true, disableOutputCap: true }
          : { timeoutMs: options.timeoutMs ?? 120000, outputBytesCap: options.outputBytesCap ?? 10 * 1024 * 1024,
            streamStdoutStderr: true }),
      }, tty ? 2147483647 : (options.timeoutMs ?? 120000) + 15000);
      response.catch(() => {});
      onDispatch?.();
      if (options.stdin) await this.request('command/exec/write', { processId, deltaBase64: options.stdin.toString('base64'), closeStdin: true });
      const result = await response;
      const output = this.outputs.get(processId);
      if (output) for (const stream of ['stdout', 'stderr'] as const) { const tail = output[stream].end(); if (tail) this.deliver(output, tail, stream); }
      return { exitCode: result.exitCode, stdout: result.stdout || stdout, stderr: result.stderr || stderr, outputTruncated: output?.capReached === true, outputDeliveryFailed: output?.deliveryFailed === true };
    } catch (error) {
      if (options.stdin) Object.assign(error as object, { indeterminate: true });
      if ((error as Error & { indeterminate?: boolean }).indeterminate && this.child) {
        try { await this.request('command/exec/terminate', { processId }, 3000); } catch { this.stop(); }
      }
      throw error;
    } finally {
      if (abort) options.abortSignal?.removeEventListener('abort', abort);
      const output = this.outputs.get(processId);
      if (output) for (const stream of ['stdout', 'stderr'] as const) { const tail = output[stream].end(); if (tail) this.deliver(output, tail, stream); }
      this.outputs.delete(processId); this.release();
    }
  }
  exec(command: string[], options: NativeExecOptions): Promise<NativeExecResult> { return this.run(command, options, randomUUID()); }
  spawnTerminal(command: string[], options: NativeExecOptions & { cols?: number; rows?: number }): NativeTerminal {
    const processId = randomUUID();
    const handlers = new Set<(data: string) => void>();
    const exits = new Set<(event: { exitCode: number; signal: number }) => void>();
    let finished: { exitCode: number; signal: number } | undefined;
    let queue = Promise.resolve();
    let killed = false;
    const notifyData = (text: string) => {
      for (const handler of handlers) { try { handler(text); } catch { console.warn('[CodexNativeIo] An owned terminal subscriber failed.'); } }
    };
    let dispatched!: () => void; let dispatchFailed!: (error: Error) => void;
    const ready = new Promise<void>((resolve, reject) => { dispatched = resolve; dispatchFailed = reject; });
    ready.catch(() => {});
    const enqueue = (method: string, params: object) => {
      this.activityRevision++;
      queue = queue.catch(() => {}).then(() => ready).then(() => this.request(method, { processId, ...params })).then(() => {});
      queue.catch(error => { notifyData(`\r\nNative terminal control failed: ${error.message}\r\n`); });
    };
    const complete = (exitCode: number) => { if (finished) return; finished = { exitCode, signal: 0 }; for (const handler of exits) { try { handler(finished); } catch { console.warn('[CodexNativeIo] An owned terminal exit subscriber failed.'); } } };
    void this.run(command, { ...options, onOutput: notifyData }, processId,
      { cols: options.cols || 120, rows: options.rows || 32 }, dispatched).then(result => complete(result.exitCode), error => {
        dispatchFailed(error);
        if (error.code !== 'NATIVE_IO_STOPPED') {
          notifyData(`\r\nNative terminal startup failed: ${error.message}\r\n`);
        }
        complete(1);
      });
    const terminal: NativeTerminal = {
      isAlive: () => !finished && !killed && this.outputs.has(processId),
      write: data => { if (killed) throw new Error('Native terminal closed'); enqueue('command/exec/write', { deltaBase64: Buffer.from(data).toString('base64') }); },
      resize: (cols, rows) => {
        if (killed) throw new Error('Native terminal closed');
        if (!Number.isInteger(cols) || !Number.isInteger(rows) || cols < 1 || rows < 1 || cols > 65535 || rows > 65535) throw new Error('Invalid terminal dimensions');
        enqueue('command/exec/resize', { size: { cols, rows } });
      },
      kill: () => {
        if (killed) return; killed = true;
        // Close must not wait behind a failed input/resize request.
        void ready.then(() => this.request('command/exec/terminate', { processId })).catch(() => complete(1));
      },
      onData: handler => { handlers.add(handler); return { dispose: () => handlers.delete(handler) }; },
      onExit: handler => { exits.add(handler); if (finished) handler(finished); },
    };
    this.terminalHandles.set(terminal, processId);
    return terminal;
  }
  private async fileRequest(method: string, params: object): Promise<any> {
    this.active++;
    try { await this.start(); if (this.closing) throw new Error('Native I/O backend is shutting down'); return await this.request(method, params); } finally { this.release(); }
  }
  async readFile(file: string): Promise<Buffer> {
    if (!path.isAbsolute(file)) throw new Error('Native file path must be absolute');
    // A blocked SMB read can outlive its RPC deadline. Keep those reads off
    // the app server that owns local files, terminals and mutations.
    const network = process.platform === 'win32' && (file.startsWith('\\\\') ||
      file.toLowerCase().startsWith(path.join(os.homedir(), '.aglit-ai', 'windows-drive', path.sep).toLowerCase()));
    if (this.closing) throw new Error('Native I/O backend is shutting down');
    const reader = network ? windowsReader ??= new CodexNativeIoService() : this;
    if (reader.drainingReads) throw new Error('Project file reader is recovering. Retry the read shortly.');
    try {
      const result = await reader.fileRequest('fs/readFile', { path: file });
      return Buffer.from(result.dataBase64, 'base64');
    } catch (error) {
      if (network && error instanceof Error && error.message === 'Native fs/readFile request timed out')
        reader.drainingReads = true;
      throw error;
    } finally {
      // Do not interrupt sibling reads or replay a request against a changed mount.
      if (reader.drainingReads && reader.active === 0) {
        reader.stop();
        reader.drainingReads = false;
      }
    }
  }
  async writeFile(file: string, data: Buffer): Promise<void> {
    if (!path.isAbsolute(file)) throw new Error('Native file path must be absolute');
    await this.fileRequest('fs/writeFile', { path: file, dataBase64: data.toString('base64') });
  }
  async removeFile(file: string): Promise<void> {
    if (!path.isAbsolute(file)) throw new Error('Native file path must be absolute');
    await this.fileRequest('fs/remove', { path: file, recursive: false, force: false });
  }
  async copyFile(source: string, destination: string): Promise<void> {
    if (!path.isAbsolute(source) || !path.isAbsolute(destination)) throw new Error('Native file paths must be absolute');
    await this.fileRequest('fs/copy', { sourcePath: source, destinationPath: destination, recursive: false });
  }
  async createDirectory(directory: string): Promise<void> {
    if (!path.isAbsolute(directory)) throw new Error('Native directory path must be absolute');
    await this.fileRequest('fs/createDirectory', { path: directory, recursive: true });
  }
  async execRipgrep(args: string[], options: NativeExecOptions): Promise<NativeExecResult> {
    this.active++;
    try {
      await this.start();
      const executable = ['codex-path', 'path'].map(directory => path.join(path.dirname(this.nativeCommand!), '..', directory, process.platform === 'win32' ? 'rg.exe' : 'rg')).find(candidate => {
        try { return fs.statSync(candidate).isFile(); } catch { return false; }
      });
      if (!executable) throw new Error('Bundled native ripgrep unavailable');
      fs.accessSync(executable, process.platform === 'win32' ? fs.constants.F_OK : fs.constants.X_OK);
      return await this.exec([executable, ...args], options);
    } finally { this.release(); }
  }
  async executePatch(patch: string, cwd: string, writableRoots: string[], policyGrant?: NativeIoPolicyGrant): Promise<NativeExecResult> {
    this.active++;
    try {
      await this.start();
      if (!this.applyPatchAlias) {
        const alias = path.join(this.home!, process.platform === 'win32' ? 'apply_patch.exe' : 'apply_patch');
        if (process.platform === 'win32') fs.linkSync(this.nativeCommand!, alias);
        else fs.symlinkSync(this.nativeCommand!, alias);
        this.applyPatchAlias = alias;
      }
      const aliasStat = fs.statSync(this.applyPatchAlias); const nativeStat = fs.statSync(this.nativeCommand!);
      if (aliasStat.dev !== nativeStat.dev || aliasStat.ino !== nativeStat.ino) throw new Error('Native apply-patch alias was replaced');
      return await this.exec([this.applyPatchAlias!], { cwd, writableRoots, policyGrant, stdin: Buffer.from(patch) });
    } finally { this.release(); }
  }

}
let singleton: NativeIoBackend | undefined;
let windowsReader: CodexNativeIoService | undefined;
// Selection is backend-owned. No request, tool argument or stream receipt can replace it.
const createNativeIoBackend = (): NativeIoBackend => new CodexNativeIoService();
let exitCleanupRegistered = false;
export const getCodexNativeIoService = (): NativeIoBackend => {
  if (!exitCleanupRegistered) { exitCleanupRegistered = true; process.once('exit', () => { windowsReader?.stop(); singleton?.stop(); }); }
  return singleton ??= createNativeIoBackend();
};
export async function shutdownNativeIoBackend(): Promise<void> {
  const current = singleton;
  const reader = windowsReader;
  try {
    await Promise.all([current?.shutdown(), reader?.shutdown()]);
  } finally {
    if (singleton === current) singleton = undefined;
    if (windowsReader === reader) windowsReader = undefined;
  }
}
