import fs from 'fs';
import path from 'path';
import { createHash, randomUUID } from 'crypto';
import { execFile, spawn } from 'child_process';
import { resolveWindowsProcessHelper } from '@aglit-ai/runtime-api/node/approvals/native-mcp-durable-json';
import { PathManager } from '../../utils/path-manager';

export interface NativeMcpOwner {
  schemaVersion: 2;
  generationId: string;
  sessionId: string;
  invocationId: string;
  childPid: number;
  processStartIdentity: string;
  executablePath: string;
  executableSha256: string;
  processRole: 'native' | 'launcher' | 'unknown';
}
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
function exact(value: unknown, keys: string[]): asserts value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).sort().join(',') !== keys.sort().join(',')) throw new Error('Unknown native MCP evidence schema');
}
function owner(value: unknown): NativeMcpOwner {
  exact(value, ['schemaVersion','generationId','sessionId','invocationId','childPid','processStartIdentity','executablePath','executableSha256','processRole']);
  if (value.schemaVersion !== 2 || typeof value.generationId !== 'string' || !uuid.test(value.generationId) ||
      typeof value.invocationId !== 'string' || !uuid.test(value.invocationId) ||
      typeof value.sessionId !== 'string' || !value.sessionId || value.sessionId.length > 256 ||
      !Number.isSafeInteger(value.childPid) || Number(value.childPid) <= 0 ||
      typeof value.processStartIdentity !== 'string' || !value.processStartIdentity ||
      value.processStartIdentity.length > 256 ||
      typeof value.executablePath !== 'string' || !path.isAbsolute(value.executablePath) ||
      typeof value.executableSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(value.executableSha256) ||
      !['native','launcher','unknown'].includes(String(value.processRole))) throw new Error('Unknown native MCP owner');
  return value as unknown as NativeMcpOwner;
}
function evidencePath(statePath: string, id: string, suffix: string): string {
  if (!uuid.test(id)) throw new Error('Invalid native MCP generation');
  return path.join(statePath + '.owners', id + suffix);
}
function read(file: string): Buffer {
  const directory = fs.lstatSync(path.dirname(file));
  if (!directory.isDirectory() || directory.isSymbolicLink()) throw new Error('Invalid native MCP evidence directory');
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 64 * 1024) throw new Error('Invalid native MCP evidence file');
  return fs.readFileSync(file);
}
function immutable(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const fd = fs.openSync(file, 'wx', 0o600);
  try { fs.writeFileSync(fd, JSON.stringify(value)); fs.fsyncSync(fd); }
  finally { fs.closeSync(fd); }
}
function processQuery(command: string, args: string[], env: NodeJS.ProcessEnv = { ...process.env, LC_ALL: 'C' }, timeout = 3000): Promise<string> {
  return new Promise((resolve, reject) => execFile(command, args, {
    encoding: 'utf8', timeout, maxBuffer: 8192, windowsHide: true,
    env,
  }, (error, stdout) => error ? reject(error) : resolve(stdout.trim())));
}
type WindowsImage = { start: string; path: string };
type MeasuredWindowsImage = WindowsImage & { sha256: string; magic: string };
// Keep at most one helper and one locked executable between adjacent turns.
// A concurrent request must never consume another child's measurement.
type MeasurementChannel = {
  helper: string;
  busy: boolean;
  lastMeasuredPid?: number;
  originalChildIsLive?: () => boolean;
  close: () => void;
  measure: (pid: number) => Promise<string>;
};
// A cold Windows VM can spend more than 15s reading the executable. Give
// the original measurement time to finish within the 120s initialize deadline.
// Never restart a partial hash or substitute facts from a previous process.
const WINDOWS_IMAGE_MEASUREMENT_MS = 45_000;
const WINDOWS_HELPER_IDLE_MS = 120_000;
let channel: MeasurementChannel | undefined;
function measureWindowsChildOnce(helper: string, pid: number): Promise<string> {
  return processQuery(helper, ['measure-image', String(pid)], { SystemRoot: process.env.SystemRoot }, WINDOWS_IMAGE_MEASUREMENT_MS);
}
function measureWindowsChild(helper: string, pid: number): Promise<string> {
  if (channel?.busy) return measureWindowsChildOnce(helper, pid);
  if (channel?.helper === helper) return channel.measure(pid);
  return openMeasurementChannel(helper).measure(pid);
}

// Overlap only helper startup with Codex setup. No PID or image evidence
// is supplied until the normal post-spawn measurement resolves the helper again.
export function prepareWindowsChildMeasurement(): void {
  if (process.platform !== 'win32' || channel) return;
  try {
    const helper = resolveWindowsProcessHelper(PathManager.getCanonicalRuntimeRootOrThrow());
    if (helper) openMeasurementChannel(helper);
  } catch {
    // Speculation is optional. The binding path still requires the bundled helper.
  }
}

function openMeasurementChannel(helper: string): MeasurementChannel {
  channel?.close();

  const env = { SystemRoot: process.env.SystemRoot };
  const child = spawn(helper, ['measure-images'], {
    env, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'],
  });
  let timer: NodeJS.Timeout;
  let pending: { pid: number; prefix: string; resolve: (value: string) => void; reject: (error: Error) => void } | undefined;
  let output = '';
  function close() {
    if (channel !== current) return;
    channel = undefined;
    clearTimeout(timer);
    child.stdin.destroy();
    child.stdout.destroy();
    if (child.exitCode === null) child.kill();
    pending?.reject(new Error('Windows process measurement unavailable'));
    pending = undefined;
  }
  function expireIdleChannel() {
    if (channel !== current || current.busy) return;
    // The native helper pins the verified file against replacement. Keep that
    // handle while its original ChildProcess is still alive, including a parked
    // conversation. Every request still measures the live process and file ID.
    // Never prolong a request timeout, a speculative launch or a stale owner.
    if (!current.originalChildIsLive?.()) return close();
    timer = setTimeout(expireIdleChannel, WINDOWS_HELPER_IDLE_MS);
    timer.unref();
  }
  const current: MeasurementChannel = {
    helper, busy: false, close,
    measure(requestPid) {
      clearTimeout(timer);
      current.busy = true;
      current.lastMeasuredPid = undefined;
      current.originalChildIsLive = undefined;
      return new Promise<string>((resolve, reject) => {
        pending = { pid: requestPid, prefix: String(requestPid) + '\t', resolve, reject };
        timer = setTimeout(close, WINDOWS_IMAGE_MEASUREMENT_MS);
        child.stdin.write(String(requestPid) + '\n');
      });
    },
  };
  channel = current;
  child.on('error', close);
  // An unsupported helper may close stdin before its exit code arrives.
  child.stdin.on('error', () => { child.stdin.destroy(); });
  child.stdout.on('error', close);
  child.once('close', code => {
    // An older bundled helper reports an unsupported verb with exit code 2.
    if (code === 2 && pending && !output) {
      const request = pending;
      pending = undefined;
      measureWindowsChildOnce(helper, request.pid).then(request.resolve, request.reject);
    }
    close();
  });
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk: string) => {
    output += chunk;
    if (!pending || Buffer.byteLength(output) > 8192) return close();
    if (!output.includes('\n')) return;
    if (!output.startsWith(pending.prefix) || output.indexOf('\n') !== output.length - 1) return close();
    clearTimeout(timer);
    current.lastMeasuredPid = pending.pid;
    pending.resolve(output.slice(pending.prefix.length).trim());
    pending = undefined;
    output = '';
    current.busy = false;
    timer = setTimeout(expireIdleChannel, WINDOWS_HELPER_IDLE_MS);
    timer.unref();
  });
  // Idle pipes must not keep the desktop API alive. EOF also releases the pin.
  child.unref();
  for (const stream of [child.stdin, child.stdout]) {
    if ('unref' in stream && typeof stream.unref === 'function') stream.unref();
  }
  // Account and project setup may outlast a single measurement. Keep the
  // prewarmed helper available for the same idle window as a reused helper.
  timer = setTimeout(close, WINDOWS_HELPER_IDLE_MS);
  timer.unref();
  return current;
}
async function windowsChildFacts(pid: number, measure: true): Promise<MeasuredWindowsImage>;
async function windowsChildFacts(pid: number): Promise<WindowsImage>;
async function windowsChildFacts(pid: number, measure = false): Promise<WindowsImage | MeasuredWindowsImage> {
  const helper = resolveWindowsProcessHelper(PathManager.getCanonicalRuntimeRootOrThrow());
  if (!helper) throw new Error('Bundled Windows process helper required');
  const text = measure ? await measureWindowsChild(helper, pid)
    : await processQuery(helper, ['image', String(pid)], { SystemRoot: process.env.SystemRoot });
  const facts: unknown = JSON.parse(text);
  exact(facts, measure ? ['start', 'path', 'sha256', 'magic'] : ['start', 'path']);
  if (typeof facts.start !== 'string' || !/^[0-9]{1,24}$/.test(facts.start) ||
      typeof facts.path !== 'string' || facts.path.length > 4096 || !path.isAbsolute(facts.path))
    throw new Error('Unknown native Windows process facts');
  const image = { start: facts.start, path: facts.path };
  if (!measure) return image;
  if (typeof facts.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(facts.sha256) ||
      typeof facts.magic !== 'string' || !/^[0-9a-f]{8}$/.test(facts.magic))
    throw new Error('Unknown native Windows executable fingerprint');
  return { ...image, sha256: facts.sha256, magic: facts.magic };
}
export async function captureNativeMcpChildStart(pid: number): Promise<string | null> {
  if (!Number.isSafeInteger(pid) || pid <= 0) return null;
  try {
    const value = process.platform === 'win32'
      ? (await windowsChildFacts(pid)).start
      : await processQuery('ps', ['-p', String(pid), '-o', 'lstart=']);
    if (!value || value.length > 128) return null;
    return process.platform + ':' + value;
  } catch { return null; } // Failed inspection is unknown, never terminal evidence.
}
export function persistNativeMcpOwner(statePath: string, value: NativeMcpOwner): void {
  immutable(evidencePath(statePath, value.generationId, '.owner.json'), owner(value));
}
/** Measure the exact spawned OS process; never call a Node launcher its native descendant. */
export async function fingerprintNativeMcpExecutable(file: string): Promise<{ sha256: string; magic: string }> {
  const handle = await fs.promises.open(file, 'r');
  try {
    const before = await handle.stat();
    if (!before.isFile() || before.size < 4 || before.size > 512 * 1024 * 1024) throw new Error('Unsupported native executable size');
    const digest = createHash('sha256');
    // Read the next block while hashing the last one. Each asynchronous read
    // yields to the event loop. Keep the full digest and both identity checks.
    const blockSize = 1024 * 1024;
    const buffers = [Buffer.allocUnsafe(blockSize), Buffer.allocUnsafe(blockSize)];
    const deadline = Date.now() + 15000;
    let position = 0, magic = '', index = 0;
    let previous: Buffer | undefined;
    while (position < before.size) {
      if (Date.now() > deadline) throw new Error('Native executable inspection unavailable');
      const buffer = buffers[index];
      const reading = handle.read(buffer, 0, Math.min(blockSize, before.size - position), position);
      if (previous) digest.update(previous);
      const { bytesRead } = await reading;
      if (!bytesRead) throw new Error('Native executable changed');
      if (magic.length < 8) magic += buffer.subarray(0, Math.min(4 - magic.length / 2, bytesRead)).toString('hex');
      previous = buffer.subarray(0, bytesRead);
      position += bytesRead;
      index = 1 - index;
    }
    if (previous) digest.update(previous);
    const after = await handle.stat(), current = await fs.promises.stat(file);
    const identity = (stat: fs.Stats) => [stat.dev,stat.ino,stat.size,stat.mtimeMs,stat.ctimeMs].join(':');
    if (identity(before) !== identity(after) || identity(before) !== identity(current)) throw new Error('Native executable changed');
    return { sha256: digest.digest('hex'), magic };
  } finally { await handle.close(); }
}
export async function captureNativeMcpChildBinding(
  pid: number, command: string, originalChildIsLive?: () => boolean
): Promise<
  Pick<NativeMcpOwner, 'childPid' | 'processStartIdentity' | 'executablePath' | 'executableSha256' | 'processRole'> | null> {
  try {
    if (!Number.isSafeInteger(pid) || pid <= 0) return null;
    if (!path.isAbsolute(command)) return null;
    const windows = process.platform === 'win32' ? await windowsChildFacts(pid, true) : null;
    const processStartIdentity = windows ? 'win32:' + windows.start : await captureNativeMcpChildStart(pid);
    if (!processStartIdentity) return null;
    const measured = windows?.path ?? await processQuery('ps', ['-p', String(pid), '-o', 'comm=']);
    if (!path.isAbsolute(measured)) return null;
    const executablePath = await fs.promises.realpath(measured);
    const selected = await fs.promises.realpath(command);
    const equal = windows ? executablePath.toLowerCase() === selected.toLowerCase() : executablePath === selected;
    if (!equal) return null;
    // Windows verifies the live process and held image for each request, even
    // when reusing the digest. POSIX keeps its existing repeated OS checks.
    if (!windows && await captureNativeMcpChildStart(pid) !== processStartIdentity) return null;
    const fingerprint = windows ?? await fingerprintNativeMcpExecutable(executablePath);
    if (!windows) {
      const measuredAfter = await processQuery('ps', ['-p', String(pid), '-o', 'comm=']);
      if (await fs.promises.realpath(measuredAfter) !== executablePath ||
          await captureNativeMcpChildStart(pid) !== processStartIdentity) return null;
    }
    const leaf = path.basename(executablePath).toLowerCase();
    const magic = fingerprint.magic;
    const binary = magic.startsWith('4d5a') ||
      ['7f454c46','cffaedfe','feedfacf','cafebabe','bebafeca'].includes(magic);
    const processRole = binary && /^(codex|codex.exe)$/.test(leaf) ? 'native'
      : /^(node|node.exe|electron|electron.exe)$/.test(leaf) ? 'launcher' : 'unknown';
    if (windows && processRole === 'native' && channel?.lastMeasuredPid === pid &&
        !channel.busy && originalChildIsLive?.()) {
      channel.originalChildIsLive = originalChildIsLive;
    }
    return { childPid: pid, processStartIdentity, executablePath,
      executableSha256: fingerprint.sha256, processRole };
  } catch { return null; }
}
export function bindNativeMcpThread(statePath: string, generationId: string, threadId: string): void {
  if (!threadId || threadId.length > 256) throw new Error('Invalid native thread');
  const original = owner(JSON.parse(read(evidencePath(statePath, generationId, '.owner.json')).toString()));
  immutable(evidencePath(statePath, generationId, '.thread.json'), {
    schemaVersion: 1, generationId, invocationId: original.invocationId, threadId,
  });
}
/** Only the original ChildProcess close listener supplies this receipt. Stop/kill intent cannot. */
export function persistNativeMcpClose(
  statePath: string, generationId: string, expected: NativeMcpOwner,
  exitCode: number | null, signal: NodeJS.Signals | null
): void {
  const original = owner(JSON.parse(read(evidencePath(statePath, generationId, '.owner.json')).toString()));
  if (JSON.stringify(original) !== JSON.stringify(owner(expected))) throw new Error('Native MCP owner changed');
  if (original.processRole !== 'native') throw new Error('Native descendant terminal ownership is unknown');
  const pending = read(path.join(statePath + '.generations', generationId + '.json'));
  const thread = read(evidencePath(statePath, generationId, '.thread.json'));
  immutable(evidencePath(statePath, generationId, '.close.json'), {
    schemaVersion: 1, owner: original, event: 'child.close', eventId: randomUUID(),
    observedAt: new Date().toISOString(), exitCode, signal, pendingSha256: hash(pending), threadSha256: hash(thread),
  });
}
export function reconcileNativeMcpGeneration(
  statePath: string, generationId: string, sessionId: string,
  mode: 'inspect' | 'reconcile', approvalState: () => 'pending' | 'clear' | 'unknown'
): { status: 'terminal_verified' | 'retired' } {
  if (mode !== 'inspect' && mode !== 'reconcile') throw new Error('Unknown native MCP recovery mode');
  const original = owner(JSON.parse(read(evidencePath(statePath, generationId, '.owner.json')).toString()));
  if (original.generationId !== generationId || original.sessionId !== sessionId) throw new Error('Native MCP session ownership mismatch');
  if (original.processRole !== 'native') throw new Error('Native descendant terminal ownership is unknown');
  const threadBytes = read(evidencePath(statePath, generationId, '.thread.json'));
  const thread = JSON.parse(threadBytes.toString());
  exact(thread, ['schemaVersion','generationId','invocationId','threadId']);
  if (thread.schemaVersion !== 1 || thread.generationId !== generationId ||
      thread.invocationId !== original.invocationId || typeof thread.threadId !== 'string' || !thread.threadId) throw new Error('Native MCP thread ownership mismatch');
  const terminal = JSON.parse(read(evidencePath(statePath, generationId, '.close.json')).toString());
  exact(terminal, ['schemaVersion','owner','event','eventId','observedAt','exitCode','signal','pendingSha256','threadSha256']);
  if (terminal.schemaVersion !== 1 || terminal.event !== 'child.close' ||
      typeof terminal.eventId !== 'string' || !uuid.test(terminal.eventId) ||
      typeof terminal.observedAt !== 'string' || !Number.isFinite(Date.parse(terminal.observedAt)) ||
      !(terminal.exitCode === null || Number.isSafeInteger(terminal.exitCode)) ||
      !(terminal.signal === null || (typeof terminal.signal === 'string' && /^SIG[A-Z0-9]+$/.test(terminal.signal))) ||
      terminal.threadSha256 !== hash(threadBytes) ||
      typeof terminal.pendingSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(terminal.pendingSha256) ||
      JSON.stringify(owner(terminal.owner)) !== JSON.stringify(original)) throw new Error('Native MCP terminal ownership mismatch');
  const pendingPath = path.join(statePath + '.generations', generationId + '.json');
  const pending = read(pendingPath);
  const ids = JSON.parse(pending.toString());
  if (!Array.isArray(ids) || ids.some(id => typeof id !== 'string') ||
      hash(pending) !== terminal.pendingSha256) throw new Error('Native MCP terminal snapshot mismatch');
  const temporaryPath = pendingPath + '.tmp';
  const hasTemporary = fs.existsSync(temporaryPath);
  if (hasTemporary && hash(read(temporaryPath)) !== terminal.pendingSha256) throw new Error('Native MCP temporary snapshot mismatch');
  // Approval state is checked by the authenticated runtime, not a caller-supplied assertion.
  if (approvalState() !== 'clear') throw new Error('Pending or unknown approval prevents native MCP reconciliation');
  if (mode === 'inspect') return { status: 'terminal_verified' };
  // Persist audit before mutation. A retry never invents an owner or overwrites terminal proof.
  const audit = evidencePath(statePath, generationId, '.retirement-intent.json');
  try { immutable(audit, { schemaVersion: 1, owner: original, eventId: terminal.eventId, pendingSha256: terminal.pendingSha256 }); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST' ||
        read(audit).toString() !== JSON.stringify({ schemaVersion: 1, owner: original, eventId: terminal.eventId, pendingSha256: terminal.pendingSha256 })) throw error;
  }
  if (approvalState() !== 'clear' || hash(read(pendingPath)) !== terminal.pendingSha256) throw new Error('Native MCP recovery state changed');
  if (hasTemporary) {
    if (hash(read(temporaryPath)) !== terminal.pendingSha256) throw new Error('Native MCP temporary state changed');
    fs.unlinkSync(temporaryPath);
  }
  fs.unlinkSync(pendingPath);
  return { status: 'retired' };
}
