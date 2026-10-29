import fs from 'fs';
import path from 'path';
import { createHash, randomUUID } from 'crypto';
import { execFile } from 'child_process';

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
function processQuery(command: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => execFile(command, args, {
    encoding: 'utf8', timeout: 3000, maxBuffer: 8192, windowsHide: true,
    env: { ...process.env, LC_ALL: 'C' },
  }, (error, stdout) => error ? reject(error) : resolve(stdout.trim())));
}
async function windowsChildFacts(pid: number): Promise<{ start: string; path: string }> {
  const text = await processQuery('powershell.exe', ['-NoProfile','-NonInteractive','-Command',
    '$p=Get-Process -Id ' + pid + ' -ErrorAction Stop;try{' +
    '$held=$p.Handle;$start=$p.StartTime.ToUniversalTime().Ticks.ToString();$path=$p.Path;' +
    '$again=Get-Process -Id ' + pid + ' -ErrorAction Stop;try{' +
    'if($p.HasExited -or $again.StartTime.ToUniversalTime().Ticks.ToString() -cne $start){throw "Native process changed"};' +
    '[Console]::Write((@{start=$start;path=$path}|ConvertTo-Json -Compress))' +
    '}finally{$again.Dispose()}}finally{$p.Dispose()}']);
  const facts: unknown = JSON.parse(text);
  exact(facts, ['start','path']);
  if (typeof facts.start !== 'string' || !/^[0-9]{1,24}$/.test(facts.start) ||
      typeof facts.path !== 'string' || facts.path.length > 4096 || !path.isAbsolute(facts.path))
    throw new Error('Unknown native Windows process facts');
  return facts as { start: string; path: string };
}
export async function captureNativeMcpChildStart(pid: number): Promise<string | null> {
  if (!Number.isSafeInteger(pid) || pid <= 0) return null;
  try {
    const value = process.platform === 'win32'
      ? await processQuery('powershell.exe', ['-NoProfile','-NonInteractive','-Command',
          '(Get-Process -Id ' + pid + ' -ErrorAction Stop).StartTime.ToUniversalTime().Ticks.ToString()'])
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
    const buffer = Buffer.allocUnsafe(64 * 1024);
    const deadline = Date.now() + 15000;
    let position = 0, magic = '';
    while (position < before.size) {
      if (Date.now() > deadline) throw new Error('Native executable inspection unavailable');
      const { bytesRead } = await handle.read(buffer, 0, Math.min(buffer.length, before.size - position), position);
      if (!bytesRead) throw new Error('Native executable changed');
      if (!position) magic = buffer.subarray(0, Math.min(4, bytesRead)).toString('hex');
      digest.update(buffer.subarray(0, bytesRead));
      position += bytesRead;
      // Bound main-thread CPU slices as well as I/O buffers.
      await new Promise<void>(resolve => setImmediate(resolve));
    }
    const after = await handle.stat(), current = await fs.promises.stat(file);
    const identity = (stat: fs.Stats) => [stat.dev,stat.ino,stat.size,stat.mtimeMs,stat.ctimeMs].join(':');
    if (identity(before) !== identity(after) || identity(before) !== identity(current)) throw new Error('Native executable changed');
    return { sha256: digest.digest('hex'), magic };
  } finally { await handle.close(); }
}
export async function captureNativeMcpChildBinding(pid: number, command: string): Promise<
  Pick<NativeMcpOwner, 'childPid' | 'processStartIdentity' | 'executablePath' | 'executableSha256' | 'processRole'> | null> {
  try {
    if (!Number.isSafeInteger(pid) || pid <= 0) return null;
    // Retain the same process while measuring birth and image together, on both
    // sides of the full executable digest. No per-process facts are cached.
    const windowsBefore = process.platform === 'win32' ? await windowsChildFacts(pid) : null;
    const processStartIdentity = windowsBefore ? 'win32:' + windowsBefore.start
      : await captureNativeMcpChildStart(pid);
    if (!processStartIdentity) return null;
    const measured = process.platform === 'win32'
      ? windowsBefore!.path
      : await processQuery('ps', ['-p', String(pid), '-o', 'comm=']);
    if (!path.isAbsolute(measured) || !path.isAbsolute(command)) return null;
    const executablePath = await fs.promises.realpath(measured);
    const selected = await fs.promises.realpath(command);
    const equal = process.platform === 'win32'
      ? executablePath.toLowerCase() === selected.toLowerCase() : executablePath === selected;
    if (!equal || (!windowsBefore && await captureNativeMcpChildStart(pid) !== processStartIdentity)) return null;
    const fingerprint = await fingerprintNativeMcpExecutable(executablePath);
    const windowsAfter = windowsBefore ? await windowsChildFacts(pid) : null;
    const measuredAfter = process.platform === 'win32'
      ? windowsAfter!.path
      : await processQuery('ps', ['-p', String(pid), '-o', 'comm=']);
    if (await fs.promises.realpath(measuredAfter) !== executablePath ||
        (windowsAfter ? 'win32:' + windowsAfter.start : await captureNativeMcpChildStart(pid)) !== processStartIdentity) return null;
    const leaf = path.basename(executablePath).toLowerCase();
    const magic = fingerprint.magic;
    const binary = magic.startsWith('4d5a') ||
      ['7f454c46','cffaedfe','feedfacf','cafebabe','bebafeca'].includes(magic);
    const processRole = binary && /^(codex|codex.exe)$/.test(leaf) ? 'native'
      : /^(node|node.exe|electron|electron.exe)$/.test(leaf) ? 'launcher' : 'unknown';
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
