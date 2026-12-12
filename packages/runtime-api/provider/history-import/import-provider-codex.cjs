#!/usr/bin/env node
'use strict';
/** Original-device owner operation. No discovery, model calls or provider replay. */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn, execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { StringDecoder } = require('node:string_decoder');
const execute = promisify(execFile);
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const MAX_BYTES = 256 * 1024 * 1024;
const MAX_FRAME_FRAGMENTS = 65_536;

function canonical(target, root) {
  const relative = path.relative(root, target);
  if (!path.isAbsolute(target) || relative.startsWith('..' + path.sep) || relative === '..' || path.isAbsolute(relative))
    throw Error('Native import must stay on its original employee root');
  let current = root;
  for (const part of ['.', ...relative.split(path.sep).filter(Boolean)]) {
    current = path.join(current, part);
    try { if (fs.lstatSync(current).isSymbolicLink()) throw Error('Symlinked native import path'); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  return target;
}

function exclusive(target, bytes) {
  const descriptor = fs.openSync(target, 'wx', 0o600);
  try { fs.writeFileSync(descriptor, bytes); fs.fsyncSync(descriptor); }
  finally { fs.closeSync(descriptor); }
}

function sourceHash(entry, root) {
  const files = entry.sourceFormat === 'grok'
    ? ['summary.json', 'updates.jsonl'].map(name => path.join(entry.sourcePath, name)) : [entry.sourcePath];
  const digest = crypto.createHash('sha256');
  let size = 0;
  for (let index = 0; index < files.length; index++) {
    const descriptor = fs.openSync(canonical(files[index], root), fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
    try {
      const stat = fs.fstatSync(descriptor);
      size += stat.size;
      if (!stat.isFile() || size > MAX_BYTES) throw Error('Bounded native source required');
      if (index) digest.update(Buffer.from([0]));
      const bytes = Buffer.alloc(stat.size);
      let offset = 0;
      while (offset < bytes.length) {
        const count = fs.readSync(descriptor, bytes, offset, bytes.length - offset, offset);
        if (!count) throw Error('Native source changed before installation');
        offset += count;
      }
      const after = fs.fstatSync(descriptor);
      if (after.size !== stat.size || after.mtimeMs !== stat.mtimeMs || after.ctimeMs !== stat.ctimeMs)
        throw Error('Native source changed before installation');
      digest.update(bytes);
    } finally { fs.closeSync(descriptor); }
  }
  return digest.digest('hex');
}

function nativeReader(executable, home, options = {}) {
  // The admitted owner supplies its existing executable/home. No credentials are copied.
  if (!path.isAbsolute(executable) || !fs.statSync(executable).isFile()) throw Error('Explicit native Codex executable required');
  const child = spawn(executable, ['app-server'], {
    cwd: home, env: { ...process.env, CODEX_HOME: home }, stdio: ['pipe', 'pipe', 'pipe'],
  });
  let sequence = 0, bytes = 0, closed = false;
  const pending = new Map();
  const fail = error => { for (const item of pending.values()) { clearTimeout(item.timer); item.reject(error); } pending.clear(); };
  child.once('error', fail);
  child.once('close', () => { closed = true; fail(Error('Native import reader disconnected')); });
  child.stdin.on('error', fail);
  // Never surface provider output or source content in diagnostics.
  child.stderr.resume();
  const decoder = new StringDecoder('utf8');
  let fragments = [], quoted = false, escaped = false;
  const receive = line => {
    if (!line.trim()) return;
    let value;
    try { value = JSON.parse(line); } catch { fail(Error('Invalid native import response')); return; }
    if (!value || typeof value !== 'object' || Array.isArray(value)) { fail(Error('Invalid native import response')); return; }
    const item = pending.get(value.id);
    if (!item) {
      // Import verification cannot grant native tools, approvals or input requests.
      if (value.id !== undefined && value.method) child.stdin.write(JSON.stringify({ id: value.id, error: { code: -32601, message: 'Readonly import verification' } }) + '\n');
      return;
    }
    pending.delete(value.id); clearTimeout(item.timer);
    value.error ? item.reject(Object.assign(Error('Native import verification rejected'), {
      code: typeof value.error.code === 'number' ? value.error.code : undefined,
    })) : item.resolve(value.result);
  };
  const readOutput = chunk => {
    bytes += chunk.length;
    if (bytes > MAX_BYTES) { fail(Error('Native import response exceeded its budget')); child.kill(); return; }
    const text = decoder.write(chunk);
    let start = 0;
    for (let index = 0; index < text.length; index++) {
      const character = text[index];
      if (escaped) { escaped = false; continue; }
      if (quoted && character === '\\') { escaped = true; continue; }
      if (character === '"') { quoted = !quoted; continue; }
      if (quoted && (character === '\n' || character === '\r')) {
        // Some native timeline responses contain literal line breaks in a
        // quoted payload. Preserve those characters and the outer JSON frame.
        fragments.push(text.slice(start, index), character === '\n' ? '\\n' : '\\r');
        if (fragments.length > MAX_FRAME_FRAGMENTS) {
          fail(Error('Native import response exceeded its framing budget'));
          child.kill();
          return;
        }
        start = index + 1;
      } else if (character === '\n') {
        fragments.push(text.slice(start, index));
        receive(fragments.join(''));
        fragments = [];
        start = index + 1;
      }
    }
    if (start < text.length) fragments.push(text.slice(start));
  };
  child.stdout.on('data', readOutput);
  const reader = {
    async request(method, params) {
      if (closed || !['initialize', 'thread/list', 'thread/read', 'thread/resume', 'thread/items/list', 'thread/turns/list', 'thread/timeline/list'].includes(method)) throw Error('Unsupported native import operation');
      const id = ++sequence;
      return new Promise((resolve, reject) => {
        // Cold startup can include the native history migration before the first reply.
        const coldStart = method === 'initialize' || (method === 'thread/resume' && options.handoff === true);
        const timeoutMs = coldStart ? 90_000 : 15_000;
        const timer = setTimeout(() => { pending.delete(id); reject(Error(`Native import verification timed out (${method})`)); }, timeoutMs);
        pending.set(id, { resolve, reject, timer });
        child.stdin.write(JSON.stringify({ id, method, params }) + '\n');
      });
    },
    async initialize() {
      await reader.request('initialize', { clientInfo: { name: 'aglit_native_history_import', version: '1' }, capabilities: { experimentalApi: true } });
      child.stdin.write(JSON.stringify({ method: 'initialized' }) + '\n');
    },
    async close() {
      child.stdout.off('data', readOutput); fail(Error('Import reader closed'));
      if (closed) return;
      await new Promise(resolve => {
        const timer = setTimeout(() => child.kill('SIGKILL'), 1000);
        child.once('close', () => { clearTimeout(timer); resolve(); });
        child.kill('SIGTERM');
      });
    },
  };
  return reader;
}

async function convert(planPath, upstream, python, converterPath) {
  const { stdout } = await execute(python, [converterPath ?? path.join(__dirname, 'import-provider-codex.py'),
    '--plan', planPath, '--upstream-source', upstream, '--emit-native'],
  { maxBuffer: MAX_BYTES * 2, timeout: 60000, env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' } });
  return JSON.parse(stdout);
}

/** The native caller must reauthorize through its existing owner capability.
 * Local CLI invocation inherits the user's original-device OS access; this is
 * not an HTTP authorization adapter and never admits IDs supplied by a browser. */
async function installOwnerPlan({ planPath, upstream, python, codex, authorize, converterPath, requestFactory = nativeReader }) {
  if (typeof authorize !== 'function') throw Error('Original native owner authorization required');
  const plan = JSON.parse(fs.readFileSync(planPath, 'utf8'));
  const assertCurrent = async () => {
    const scope = await authorize();
    if (!scope || ['deviceId', 'employeeId', 'accountNamespace', 'profileRoot', 'employeeRoot'].some(key => scope[key] !== plan.owner?.[key]))
      throw Error('Native import owner changed');
    if (!Array.isArray(scope.admittedTargetHomes) || !plan.entries.every(entry => scope.admittedTargetHomes.includes(entry.targetHome)))
      throw Error('Native import target home has not been admitted');
    if (fs.realpathSync(scope.employeeRoot) !== scope.employeeRoot) throw Error('Canonical original employee root required');
  };
  await assertCurrent();
  const converted = await convert(planPath, upstream, python, converterPath);
  await assertCurrent();
  const results = [];
  for (let index = 0; index < converted.entries.length; index++) {
    const entry = converted.entries[index], source = plan.entries[index];
    if (entry.status === 'PRESERVE') { results.push(entry); continue; }
    const proposal = entry.manifest.targetBindingProposal;
    const target = canonical(entry.target, plan.owner.employeeRoot);
    const home = canonical(source.targetHome, plan.owner.employeeRoot);
    if (proposal.threadId !== entry.manifest.target.session_id || proposal.originalCodexHome !== home ||
        !/^sessions\/\d{4}\/\d{2}\/\d{2}\/rollout-[A-Za-z0-9_.-]+\.jsonl$/.test(path.relative(home, target).split(path.sep).join('/')))
      throw Error('Native conversion returned an invalid target binding');
    const native = Buffer.from(entry.nativeBase64, 'base64');
    if (!native.length || native.length > MAX_BYTES || sha(native) !== entry.manifest.target.sha256) throw Error('Native conversion integrity failure');
    canonical(home, plan.owner.employeeRoot);
    fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
    canonical(target, plan.owner.employeeRoot);
    const receiptPath = target + '.aglit-import.json';
    const lockPath = target + '.aglit-import.lock';
    exclusive(lockPath, Buffer.from(String(process.pid)));
    const lock = fs.lstatSync(lockPath);
    let reader;
    try {
      // Recheck only this source, rather than reconverting the whole plan per entry.
      if (sourceHash(source, plan.owner.employeeRoot) !== source.sourceSha256) throw Error('Native source changed before installation');
      await assertCurrent();
      let installed = false;
      try { exclusive(target, native); installed = true; }
      catch (error) {
        if (error.code !== 'EEXIST') throw error;
        canonical(target, plan.owner.employeeRoot);
        // Native resume appends ownership metadata and later turns. Preserve that
        // continuation while proving the original imported bytes are unchanged.
        const descriptor = fs.openSync(target, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
        try {
          if (!fs.fstatSync(descriptor).isFile()) throw Error('Regular native history required');
          const prefix = Buffer.alloc(native.length);
          let offset = 0;
          while (offset < prefix.length) {
            const count = fs.readSync(descriptor, prefix, offset, prefix.length - offset, offset);
            if (!count) break;
            offset += count;
          }
          if (offset !== native.length || sha(prefix) !== sha(native)) throw Error('Conflicting native history already exists');
        } finally { fs.closeSync(descriptor); }
      }
      // Keep a failed native artifact for exact retry, never overwrite or unlink a
      // native file which the provider could have extended after installation.
      reader = requestFactory(codex, home);
      const request = async (method, params) => {
        await assertCurrent();
        const result = await reader.request(method, params);
        await assertCurrent();
        return result;
      };
      // A retained runtime owner is already initialized. Only a newly created
      // standalone reader owns the initialize handshake; never initialize twice.
      if (reader.initialize) {
        await assertCurrent();
        await reader.initialize();
        await assertCurrent();
      }
      await assertCurrent();
      const read = await request('thread/read', { threadId: proposal.threadId, includeTurns: true });
      if (read?.thread?.id !== proposal.threadId || path.resolve(read.thread.path ?? '') !== target || !Array.isArray(read.thread.turns))
        throw Error('Native import did not resolve its exact original thread');
      const resumed = await request('thread/resume', { threadId: proposal.threadId, excludeTurns: true });
      if (resumed?.thread?.id !== proposal.threadId) throw Error('Native import resumed a different thread');
      const listed = await request('thread/list', { limit: 50, sortKey: 'updated_at', sortDirection: 'desc', sourceKinds: null });
      // An older import may fall beyond the first page; thread/read above remains
      // the exact authority, while native path-index admission must be visible.
      let cursor = listed?.nextCursor, found = listed?.data?.some(row => row.id === proposal.threadId), pages = 1;
      while (!found && cursor && pages++ < 20) {
        const page = await request('thread/list', { limit: 50, cursor, sourceKinds: null });
        found = page?.data?.some(row => row.id === proposal.threadId); cursor = page?.nextCursor;
      }
      if (!found) throw Error('Native import is not visible in the bounded native index');
      await assertCurrent();
      const receipt = { ...entry.manifest, nativeBindingVerified: true,
        binding: proposal, verification: { read: true, resume: true, listed: true, inferenceCalls: 0 } };
      try { exclusive(receiptPath, Buffer.from(JSON.stringify(receipt, null, 2) + '\n')); }
      catch (error) {
        if (error.code !== 'EEXIST') throw error;
        const prior = JSON.parse(fs.readFileSync(canonical(receiptPath, plan.owner.employeeRoot), 'utf8'));
        if (!prior.nativeBindingVerified || JSON.stringify(prior.binding) !== JSON.stringify(proposal) || prior.target.sha256 !== sha(native))
          throw Error('Conflicting native import receipt');
      }
      results.push({ status: installed ? 'IMPORTED' : 'PRESERVED_IMPORT', threadId: proposal.threadId, receiptPath, inferenceCalls: 0 });
    } finally {
      try { await reader?.close(); }
      finally {
        try { const current = fs.lstatSync(lockPath); if (current.dev === lock.dev && current.ino === lock.ino) fs.unlinkSync(lockPath); } catch (error) { if (error.code !== 'ENOENT') throw error; }
      }
    }
  }
  return { kind: 'aglit-native-history-import-v1', entries: results, inferenceCalls: 0 };
}

async function main() {
  const args = process.argv.slice(2), options = {};
  for (let index = 0; index < args.length; index += 2) {
    const name = args[index];
    if (!['--plan', '--upstream-source', '--python', '--codex'].includes(name) || !args[index + 1] || options[name]) throw Error('Explicit plan, pinned library, Python and native Codex paths required');
    options[name] = args[index + 1];
  }
  if (Object.keys(options).length !== 4) throw Error('Explicit plan, pinned library, Python and native Codex paths required');
  const plan = JSON.parse(fs.readFileSync(options['--plan'], 'utf8'));
  // This CLI is run by the authorized original-device operator. File ownership
  // is an additional local guard, never a substitute for remote admission.
  const authorize = async () => {
    const root = fs.statSync(plan.owner.employeeRoot);
    if (typeof process.getuid === 'function' && root.uid !== process.getuid()) throw Error('Original employee OS owner required');
    return { ...plan.owner, admittedTargetHomes: plan.entries.map(entry => entry.targetHome) };
  };
  console.log(JSON.stringify(await installOwnerPlan({ planPath: options['--plan'], upstream: options['--upstream-source'],
    python: options['--python'], codex: options['--codex'], authorize }), null, 2));
}
module.exports = { installOwnerPlan, createNativeImportReader: nativeReader, runImportCli: main };
if (require.main === module) main().catch(() => { console.error('Native history import failed; source preserved. Inspect the original owner plan and retained target.'); process.exitCode = 1; });
