import { spawn, type ChildProcessWithoutNullStreams } from 'child_process';
import { randomUUID } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { StringDecoder } from 'string_decoder';
import { PathManager } from '../../utils/path-manager';
import { resolveCodexNativeCommand } from './codex-native-command';

export interface NativeExecOptions {
  cwd: string;
  env?: NodeJS.ProcessEnv;
  writableRoots?: string[];
  timeoutMs?: number;
  outputBytesCap?: number;
  abortSignal?: AbortSignal;
  onOutput?: (text: string, stream: 'stdout' | 'stderr') => void;
  /** Backend policy only; never copied from tool arguments. */
  networkAccess?: boolean;
  /** Only callers whose command is already enclosed in a managed container. */
  externalSandbox?: boolean;
}
export interface NativeExecResult { exitCode: number; stdout: string; stderr: string }
export interface NativeTerminal {
  write(data: string): void;
  resize(cols: number, rows: number): void;
  kill(signal?: string): void;
  onData(handler: (data: string) => void): { dispose(): void };
  onExit(handler: (event: { exitCode: number; signal: number }) => void): void;
}
type Pending = { method: string; resolve: (value: any) => void; reject: (error: Error) => void; timer: NodeJS.Timeout };
type Output = { stdout: StringDecoder; stderr: StringDecoder; callback: NonNullable<NativeExecOptions['onOutput']> };

/** Credential-free local executor. Registry/path authorization belongs to the caller;
 * this service owns the native sandbox, process receipts and isolated runtime. */
export class CodexNativeIoService {
  private child?: ChildProcessWithoutNullStreams;
  private home?: string;
  private startup?: Promise<void>;
  private nextId = 0;
  private buffer = '';
  private wireDecoder = new StringDecoder('utf8');
  private readonly pending = new Map<number, Pending>();
  private readonly outputs = new Map<string, Output>();
  private active = 0;
  private idle?: NodeJS.Timeout;
  private nativeCommand?: string;

  private async start(): Promise<void> {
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
        const stream = message.params?.stream;
        if (output && (stream === 'stdout' || stream === 'stderr') && typeof message.params.deltaBase64 === 'string') {
          const decoded = output[stream].write(Buffer.from(message.params.deltaBase64, 'base64'));
          if (decoded) output.callback(decoded, stream);
          if (message.params.capReached) output.callback('\n[Native output cap reached]\n', 'stderr');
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
  private request(method: string, params: unknown, timeoutMs = 15000): Promise<any> {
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
  stop(): void {
    const child = this.child; this.child = undefined; this.startup = undefined;
    for (const pending of this.pending.values()) { clearTimeout(pending.timer); pending.reject(Object.assign(new Error('Native I/O runtime stopped'), { indeterminate: true })); }
    this.pending.clear();
    this.buffer = ''; this.wireDecoder = new StringDecoder('utf8'); this.nativeCommand = undefined;
    if (this.idle) clearTimeout(this.idle);
    if (child && !child.killed) {
      if (process.platform !== 'win32' && child.pid) { try { process.kill(-child.pid, 'SIGTERM'); } catch { child.kill(); } }
      else child.kill();
    }
    const home = this.home; this.home = undefined;
    if (home) fs.rmSync(home, { recursive: true, force: true });
  }
  private release(): void {
    this.active--;
    if (this.active === 0) { this.idle = setTimeout(() => this.stop(), 30000); this.idle.unref(); }
  }
  private policy(options: NativeExecOptions): object {
    if (!path.isAbsolute(options.cwd)) throw new Error('Native execution requires an absolute authorized cwd');
    const roots = options.writableRoots || [];
    if (roots.some(root => !path.isAbsolute(root))) throw new Error('Native writable roots must be absolute');
    if (options.externalSandbox) return { type: 'externalSandbox', networkAccess: options.networkAccess ? 'enabled' : 'restricted' };
    return roots.length ? { type: 'workspaceWrite', writableRoots: roots, networkAccess: options.networkAccess === true,
      excludeSlashTmp: true, excludeTmpdirEnvVar: true } : { type: 'readOnly', networkAccess: options.networkAccess === true };
  }
  private async run(command: string[], options: NativeExecOptions, processId: string, tty?: { cols: number; rows: number }): Promise<NativeExecResult> {
    const policy = this.policy(options);
    if (!command.length || command.some(arg => typeof arg !== 'string' || arg.includes('\0'))) throw new Error('Invalid native command argv');
    if (options.abortSignal?.aborted) throw new Error('Command aborted');
    this.active++;
    let abort: (() => void) | undefined;
    let stdout = ''; let stderr = '';
    try {
      await this.start();
      if (options.onOutput) this.outputs.set(processId, { stdout: new StringDecoder('utf8'), stderr: new StringDecoder('utf8'), callback: (text, stream) => { if (stream === 'stdout') stdout += text; else stderr += text; options.onOutput!(text, stream); } });
      abort = () => { void this.request('command/exec/terminate', { processId }).catch(() => {}); };
      options.abortSignal?.addEventListener('abort', abort, { once: true });
      const env: Record<string, string | null> = {};
      for (const [key, value] of Object.entries(options.env || {})) if (value !== undefined) env[key] = value;
      // Local execution never inherits inference credentials or the user's Codex home.
      for (const key of ['OPENAI_API_KEY', 'CODEX_API_KEY', 'CODEX_ACCESS_TOKEN', 'OPENAI_BASE_URL']) env[key] = null;
      env.CODEX_HOME = this.home!;
      const result = await this.request('command/exec', {
        command, cwd: options.cwd, env, processId, sandboxPolicy: policy,
        ...(tty ? { tty: true, size: tty, disableTimeout: true, disableOutputCap: true }
          : { timeoutMs: options.timeoutMs ?? 120000, outputBytesCap: options.outputBytesCap ?? 10 * 1024 * 1024,
            streamStdoutStderr: Boolean(options.onOutput) }),
      }, tty ? 2147483647 : (options.timeoutMs ?? 120000) + 15000);
      return { exitCode: result.exitCode, stdout: result.stdout || stdout, stderr: result.stderr || stderr };
    } catch (error) {
      if ((error as Error & { indeterminate?: boolean }).indeterminate && this.child) {
        try { await this.request('command/exec/terminate', { processId }, 3000); } catch { this.stop(); }
      }
      throw error;
    } finally {
      if (abort) options.abortSignal?.removeEventListener('abort', abort);
      const output = this.outputs.get(processId);
      if (output) for (const stream of ['stdout', 'stderr'] as const) { const tail = output[stream].end(); if (tail) output.callback(tail, stream); }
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
    const ready = this.start();
    const enqueue = (method: string, params: object) => {
      queue = queue.then(() => ready).then(() => this.request(method, { processId, ...params })).then(() => {});
      queue.catch(error => { for (const handler of handlers) handler(`\r\nNative terminal control failed: ${error.message}\r\n`); });
    };
    const complete = (exitCode: number) => { finished = { exitCode, signal: 0 }; for (const handler of exits) handler(finished); };
    void this.run(command, { ...options, onOutput: text => { for (const handler of handlers) handler(text); } }, processId,
      { cols: options.cols || 120, rows: options.rows || 32 }).then(result => complete(result.exitCode), error => {
        for (const handler of handlers) handler(`\r\nNative terminal startup failed: ${error.message}\r\n`);
        complete(1);
      });
    return {
      write: data => enqueue('command/exec/write', { deltaBase64: Buffer.from(data).toString('base64') }),
      resize: (cols, rows) => {
        if (!Number.isInteger(cols) || !Number.isInteger(rows) || cols < 1 || rows < 1 || cols > 65535 || rows > 65535) throw new Error('Invalid terminal dimensions');
        enqueue('command/exec/resize', { size: { cols, rows } });
      },
      kill: () => enqueue('command/exec/terminate', {}),
      onData: handler => { handlers.add(handler); return { dispose: () => handlers.delete(handler) }; },
      onExit: handler => { exits.add(handler); if (finished) handler(finished); },
    };
  }
  private async fileRequest(method: string, params: object): Promise<any> {
    this.active++;
    try { await this.start(); return await this.request(method, params); } finally { this.release(); }
  }
  async readFile(file: string): Promise<Buffer> {
    if (!path.isAbsolute(file)) throw new Error('Native file path must be absolute');
    const result = await this.fileRequest('fs/readFile', { path: file }); return Buffer.from(result.dataBase64, 'base64');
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
  async executePatch(patch: string, cwd: string, writableRoots: string[]): Promise<NativeExecResult> {
    await this.start();
    return this.exec([this.nativeCommand!, '--codex-run-as-apply-patch', patch], { cwd, writableRoots });
  }
}
let singleton: CodexNativeIoService | undefined;
export const getCodexNativeIoService = (): CodexNativeIoService => singleton ??= new CodexNativeIoService();
