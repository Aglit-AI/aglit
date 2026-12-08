import fs from 'fs';
import path from 'path';
import { createHash, randomUUID } from 'crypto';
import { execFile, spawnSync } from 'child_process';
import { MAX_DURABLE_JSON_BYTES } from './native-mcp-durable-json-limits';

// Only this bounded bridge performs Windows replacement. No delete/in-place fallback.
// All callers must already own the session mutation fence.
const WINDOWS_REPLACE = String.raw`
$ErrorActionPreference = 'Stop'
try {
  $request = [Console]::In.ReadToEnd() | ConvertFrom-Json
  if (@($request.PSObject.Properties.Name | Where-Object { $_ -notin @('source','target','beforeSource','beforeTarget','nonce','payload','priorHash') }).Count -ne 0) { throw 'Unknown replacement input' }
  Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.ComponentModel;
using System.Security.AccessControl;
using System.Security.Cryptography;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;
public static class AglitDurableReplacement {
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
  static extern SafeFileHandle CreateFileW(string name, uint access, uint share, IntPtr security, uint disposition, uint flags, IntPtr template);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool FlushFileBuffers(SafeFileHandle handle);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
  static extern bool MoveFileExW(string source, string target, uint flags);
  static void ValidateDirectoryChain(string file) {
    var full = Path.GetFullPath(file);
    var root = Path.GetPathRoot(full);
    if (root.StartsWith(@"\\") || new DriveInfo(root).DriveType != DriveType.Fixed ||
        !String.Equals(new DriveInfo(root).DriveFormat, "NTFS", StringComparison.OrdinalIgnoreCase))
      throw new IOException("Unsupported replacement filesystem");
    var directory = Path.GetDirectoryName(full);
    for (var depth = 0; ; depth++) {
      if (depth >= 256 || String.IsNullOrEmpty(directory))
        throw new IOException("Unknown replacement ancestor");
      var attributes = File.GetAttributes(directory);
      if ((attributes & FileAttributes.Directory) == 0 ||
          (attributes & FileAttributes.ReparsePoint) != 0)
        throw new IOException("Reparse replacement ancestor refused");
      if (String.Equals(directory, root, StringComparison.OrdinalIgnoreCase)) break;
      directory = Path.GetDirectoryName(directory);
    }
  }
  static void Stage(string name, byte[] bytes, FileSecurity originalSecurity) {
    // Create empty before installing original DACL: never write data under broader permissions.
    using (var empty = new FileStream(name, FileMode.CreateNew, FileAccess.Write, FileShare.None)) {}
    if (originalSecurity != null) {
      var copied = new FileSecurity();
      copied.SetSecurityDescriptorBinaryForm(originalSecurity.GetSecurityDescriptorBinaryForm(), AccessControlSections.Access);
      File.SetAccessControl(name, copied);
    }
    using (var staged = new FileStream(name, FileMode.Open, FileAccess.Write, FileShare.None, 4096, FileOptions.WriteThrough)) {
      staged.Write(bytes, 0, bytes.Length); staged.Flush(true);
    }
  }
  public static void Prepare(string source, string target, string beforeSource, string payload, string expectedHash) {
    // Reject every ancestor before creating either staged file or reading prior data.
    ValidateDirectoryChain(target);
    ValidateDirectoryChain(source);
    if (!String.IsNullOrEmpty(beforeSource)) ValidateDirectoryChain(beforeSource);
    var next = Convert.FromBase64String(payload);
    if (next.Length > ${MAX_DURABLE_JSON_BYTES}) throw new IOException("Oversize metadata");
    byte[] prior = null; FileSecurity security = null;
    if (File.Exists(target)) {
      if ((File.GetAttributes(target) & FileAttributes.ReparsePoint) != 0) throw new IOException("Reparse replacement refused");
      using (var original = new FileStream(target, FileMode.Open, FileAccess.Read, FileShare.Read)) {
        if (original.Length > ${MAX_DURABLE_JSON_BYTES}) throw new IOException("Oversize prior metadata");
        using (var memory = new MemoryStream()) { original.CopyTo(memory); prior = memory.ToArray(); }
      }
      string hash;
      using (var digest = SHA256.Create()) { hash = BitConverter.ToString(digest.ComputeHash(prior)).Replace("-", "").ToLowerInvariant(); }
      if (!String.Equals(hash, expectedHash, StringComparison.Ordinal)) throw new IOException("Prior metadata changed");
      security = File.GetAccessControl(target, AccessControlSections.Access);
    } else if (!String.IsNullOrEmpty(expectedHash)) throw new IOException("Prior metadata disappeared");
    if (prior != null) Stage(beforeSource, prior, security);
    Stage(source, next, security);
  }
  public static void Replace(string source, string target) {
    source = Path.GetFullPath(source); target = Path.GetFullPath(target);
    if (!String.Equals(Path.GetDirectoryName(source), Path.GetDirectoryName(target), StringComparison.OrdinalIgnoreCase))
      throw new IOException("Replacement must stay in the same directory");
    ValidateDirectoryChain(source);
    ValidateDirectoryChain(target);
    if ((File.GetAttributes(Path.GetDirectoryName(source)) & FileAttributes.ReparsePoint) != 0 ||
        (File.GetAttributes(source) & FileAttributes.ReparsePoint) != 0 ||
        (File.Exists(target) && (File.GetAttributes(target) & FileAttributes.ReparsePoint) != 0))
      throw new IOException("Reparse replacement refused");
    // Flush staged data using a native write handle before namespace replacement.
    using (var handle = CreateFileW(source, 0x40000000, 1, IntPtr.Zero, 3, 0x80000000, IntPtr.Zero)) {
      if (handle.IsInvalid) throw new Win32Exception(Marshal.GetLastWin32Error());
      if (!FlushFileBuffers(handle)) throw new Win32Exception(Marshal.GetLastWin32Error());
    }
    // SAME VOLUME only; REPLACE_EXISTING | WRITE_THROUGH. Never COPY_ALLOWED.
    // Recheck the complete chain after flush, immediately before namespace replacement.
    ValidateDirectoryChain(source);
    ValidateDirectoryChain(target);
    if ((File.GetAttributes(source) & FileAttributes.ReparsePoint) != 0 ||
        (File.Exists(target) && (File.GetAttributes(target) & FileAttributes.ReparsePoint) != 0))
      throw new IOException("Reparse replacement refused");
    if (!MoveFileExW(source, target, 0x1 | 0x8)) throw new Win32Exception(Marshal.GetLastWin32Error());
  }
}
'@
  [AglitDurableReplacement]::Prepare($request.source, $request.target, $request.beforeSource, $request.payload, $request.priorHash)
  if ($request.beforeSource) { [AglitDurableReplacement]::Replace($request.beforeSource, $request.beforeTarget) }
  [AglitDurableReplacement]::Replace($request.source, $request.target)
  [Console]::Out.WriteLine($request.nonce)
} catch { [Console]::Error.WriteLine($_.Exception.ToString()); exit 1 }
`;

const sha = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');
type Plan = { source: string; target: string; beforeSource?: string; beforeTarget?: string; nonce: string; priorHash?: string; payload?: string };
function plan(target: string): Plan {
  if (!path.isAbsolute(target) || !target.endsWith('.json')) throw new Error('Unknown JSON replacement scope');
  if (process.platform === 'win32') {
    let ancestor = path.dirname(path.resolve(target));
    for (let depth = 0; ; depth++) {
      if (depth >= 256) throw new Error('Unknown replacement ancestor');
      const stat = fs.lstatSync(ancestor);
      if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('Reparse replacement ancestor refused');
      const parent = path.dirname(ancestor);
      if (parent === ancestor) break;
      ancestor = parent;
    }
  }
  const directory = fs.lstatSync(path.dirname(target));
  if (!directory.isDirectory() || directory.isSymbolicLink()) throw new Error('Unknown replacement directory');
  const nonce = randomUUID();
  // Windows FileStream still limits staging paths on default installations.
  // Bind short siblings to the target name without copying that long name.
  const sibling = process.platform === 'win32'
    ? '.json-' + sha(path.basename(target)).slice(0, 12) + '.' + nonce
    : '.' + path.basename(target) + '.' + nonce;
  const prefix = path.join(path.dirname(target), sibling);
  return { source: prefix + '.next.tmp', target, nonce, beforeSource: prefix + '.before.tmp', beforeTarget: prefix + '.before' };
}
function bytes(payload: string): Buffer {
  const value = Buffer.from(payload, 'utf8');
  if (value.length > MAX_DURABLE_JSON_BYTES) throw new Error('Replacement exceeds bounded metadata size');
  return value;
}
function priorSync(p: Plan): Buffer | undefined {
  let stat: fs.Stats;
  try { stat = fs.lstatSync(p.target); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error; }
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_DURABLE_JSON_BYTES) throw new Error('Unknown prior replacement evidence');
  const value = fs.readFileSync(p.target);
  if (value.length > MAX_DURABLE_JSON_BYTES) throw new Error('Unknown prior replacement evidence');
  return value;
}
async function priorAsync(p: Plan): Promise<Buffer | undefined> {
  let stat: fs.Stats;
  try { stat = await fs.promises.lstat(p.target); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error; }
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_DURABLE_JSON_BYTES) throw new Error('Unknown prior replacement evidence');
  const value = await fs.promises.readFile(p.target);
  if (value.length > MAX_DURABLE_JSON_BYTES) throw new Error('Unknown prior replacement evidence');
  return value;
}
function stageSync(file: string, value: Buffer): void {
  const fd = fs.openSync(file, 'wx', 0o600);
  try { fs.writeFileSync(fd, value); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}
async function stageAsync(file: string, value: Buffer): Promise<void> {
  const handle = await fs.promises.open(file, 'wx', 0o600);
  try { await handle.writeFile(value); await handle.sync(); } finally { await handle.close(); }
}
export function resolveWindowsProcessHelper(runtimeRoot = process.env.AGLIT_RUNTIME_ROOT): string | undefined {
  // Source launches already select a compiled generation. Use it directly
  // instead of invoking the helper through the emulated ASAR junction.
  const devDist = process.env.NODE_ENV === 'development' ? process.env.AGLIT_ELECTRON_DIST_DIR : undefined;
  const dist = devDist ?? (runtimeRoot && path.isAbsolute(runtimeRoot) ? path.join(runtimeRoot, 'dist-electron') : undefined);
  if (!dist) return undefined;
  if (!path.isAbsolute(dist)) throw new Error('Absolute Windows helper build directory required');
  const helper = path.join(dist, 'desktop-app', 'electron', 'pipeline-resources', 'WindowsProcessHelper.exe');
  const stat = fs.lstatSync(helper, { throwIfNoEntry: false });
  if (!stat && !devDist) return undefined;
  if (!stat?.isFile() || stat.isSymbolicLink()) throw new Error('Bundled Windows process helper required');
  return helper;
}

function windowsInvocation(p: Plan): { bridge: 'helper' | 'powershell'; command: string; args: string[]; input: string } {
  const input = JSON.stringify({ source:p.source,target:p.target,beforeSource:p.beforeSource,beforeTarget:p.beforeTarget,nonce:p.nonce,payload:p.payload,priorHash:p.priorHash });
  const helper = resolveWindowsProcessHelper();
  if (helper) return { bridge: 'helper', command: helper, args: ['replace-json'], input };
  // Standalone callers outside a Desktop runtime keep the same durable bridge.
  const systemRoot = process.env.SystemRoot;
  if (!systemRoot || !path.isAbsolute(systemRoot)) throw new Error('Windows system bridge unavailable');
  return { bridge: 'powershell', command: path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    args: ['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(WINDOWS_REPLACE,'utf16le').toString('base64')], input };
}
/**
 * Name the real cause of an unconfirmed Windows replacement. Never return an
 * empty detail: callers surface this text to the person who sent the message.
 */
export function windowsReplacementFailure(outcome: {
  bridge: 'helper' | 'powershell'; status?: number | null; signal?: string | null;
  error?: (Error & { code?: unknown }) | null; stdout?: string; stderr?: string;
}): Error {
  const stderr = (outcome.stderr ?? '').trim().split(/\r?\n/).filter(Boolean).slice(-3).join(' ');
  const code = outcome.error?.code;
  const exit = outcome.signal ? `signal ${outcome.signal}`
    : typeof outcome.status === 'number' ? `exit ${outcome.status}`
    : typeof code === 'number' ? `exit ${code}` : 'no exit status';
  const reason = stderr
    || (code === 'ETIMEDOUT' || outcome.signal === 'SIGTERM' ? 'timed out after 15 s' : '')
    || (typeof code === 'string' ? code : '')
    || outcome.error?.message.trim().split(/\r?\n/).pop()
    || ((outcome.stdout ?? '').trim() ? 'replacement confirmation did not match' : 'no replacement confirmation was printed');
  return new Error(`Windows replacement unconfirmed (${outcome.bridge}, ${exit}): ${reason}`);
}
function commitSync(p: Plan): void {
  if (process.platform === 'win32') {
    const call = windowsInvocation(p);
    const result = spawnSync(call.command,call.args,{input:call.input,encoding:'utf8',windowsHide:true,timeout:15000,maxBuffer:65536});
    if (result.error || result.status !== 0 || result.stdout.trim() !== p.nonce)
      throw windowsReplacementFailure({ bridge: call.bridge, status: result.status, signal: result.signal, error: result.error, stdout: result.stdout, stderr: result.stderr });
    return;
  }
  if (p.beforeSource) { fs.renameSync(p.beforeSource,p.beforeTarget!); flushDirectorySync(path.dirname(p.target)); }
  fs.renameSync(p.source,p.target);
  flushDirectorySync(path.dirname(p.target));
}
async function commitAsync(p: Plan): Promise<void> {
  if (process.platform === 'win32') {
    const call = windowsInvocation(p);
    await new Promise<void>((resolve,reject) => {
      const child = execFile(call.command,call.args,{encoding:'utf8',windowsHide:true,timeout:15000,maxBuffer:65536},(error,stdout,stderr) => {
        if (error || stdout.trim() !== p.nonce)
          reject(windowsReplacementFailure({ bridge: call.bridge, status: error ? null : 0, signal: error?.signal ?? null, error, stdout, stderr }));
        else resolve();
      });
      child.stdin?.end(call.input);
    });
    return;
  }
  if (p.beforeSource) { await fs.promises.rename(p.beforeSource,p.beforeTarget!); await flushDirectory(path.dirname(p.target)); }
  await fs.promises.rename(p.source,p.target);
  await flushDirectory(path.dirname(p.target));
}
function flushDirectorySync(directory: string): void {
  const fd = fs.openSync(directory,'r');
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}
async function flushDirectory(directory: string): Promise<void> {
  const handle = await fs.promises.open(directory,'r');
  try { await handle.sync(); } finally { await handle.close(); }
}
/** Retained .before/.tmp evidence on any failure; caller fence remains unknown. */
export function replaceJsonFileDurablySync(target: string, payload: string): void {
  const p = plan(target), next = bytes(payload), prior = priorSync(p);
  if (prior) { p.priorHash = sha(prior); if (process.platform !== 'win32') stageSync(p.beforeSource!,prior); }
  else { p.beforeSource = undefined; p.beforeTarget = undefined; }
  if (process.platform === 'win32') p.payload = next.toString('base64');
  else stageSync(p.source,next);
  const current = priorSync(p);
  if ((current === undefined) !== (prior === undefined) || (current && sha(current) !== p.priorHash))
    throw new Error('Prior replacement evidence changed');
  commitSync(p);
  if (p.beforeTarget) fs.unlinkSync(p.beforeTarget);
}
// Concurrent writers of one file (for example session activity and terminal
// state on session-config.json) must not overlap: each replacement checks the
// prior bytes, and on Windows an in-flight replacement holds the target open.
const durableReplaceQueue = new Map<string, Promise<void>>();
function durableReplaceKey(target: string): string {
  const resolved = path.resolve(target);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}
export async function replaceJsonFileDurably(target: string, payload: string): Promise<void> {
  const key = durableReplaceKey(target);
  const run = (durableReplaceQueue.get(key) ?? Promise.resolve()).then(() => replaceJsonFileDurablyNow(target, payload));
  const tail = run.then(() => undefined, () => undefined);
  durableReplaceQueue.set(key, tail);
  try { await run; }
  finally { if (durableReplaceQueue.get(key) === tail) durableReplaceQueue.delete(key); }
}
async function replaceJsonFileDurablyNow(target: string, payload: string): Promise<void> {
  const p = plan(target), next = bytes(payload), prior = await priorAsync(p);
  if (prior) { p.priorHash = sha(prior); if (process.platform !== 'win32') await stageAsync(p.beforeSource!,prior); }
  else { p.beforeSource = undefined; p.beforeTarget = undefined; }
  if (process.platform === 'win32') p.payload = next.toString('base64');
  else await stageAsync(p.source,next);
  const current = await priorAsync(p);
  if ((current === undefined) !== (prior === undefined) || (current && sha(current) !== p.priorHash))
    throw new Error('Prior replacement evidence changed');
  await commitAsync(p);
  if (p.beforeTarget) await fs.promises.unlink(p.beforeTarget);
}
