import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { container } from 'tsyringe';
import { ProviderRpc } from '@aglit-ai/runtime-api/provider/rpc';
import { withColdCodexHistoryHome, registerCodexMemoryMaintenanceCloser } from '@aglit-ai/runtime-api/provider/codex-history-custody';
import { replaceJsonFileDurably } from '@aglit-ai/runtime-api/node/approvals/native-mcp-durable-json';
import type { FileStorageManager } from '../core/file-storage-manager';
import { currentModelOwner } from './user-model-connections';
import { codexMemoryAccountOrigin } from './codex-global-memory-sharing';
import { resolveCodexMemoryHarness } from './codex-memory-harness';
import { prepareSelectedUserModelConnection, resolveUserModelConnectionId } from './model-connection-broker';
import { usesCustomerDevelopmentCodexAccount, readCustomerDevelopmentCodexAuthTokens } from './customer-development-codex-account';

const IDLE_MS = 6 * 60 * 60 * 1000;
type RecordV1 = { version: 1; employeeId: string; sessionId: string; threadId: string;
  codexHome: string; rolloutPath: string; rolloutSize: number; rolloutModifiedMs: number;
  completedAtUnixMs: number; ownerBinding: string; connectionId?: string; modelProvider: string };
type Template = { command: string; args: string[]; env: NodeJS.ProcessEnv; cwd: string; ownerBinding: string };
type Entry = { record: RecordV1; template?: Template; timer?: ReturnType<typeof setTimeout>;
  stop?: () => Promise<void>; cancelled: boolean; unregister: () => void };
const entries = new Map<string, Entry>();
const journals = new Map<string, Promise<void>>();
const id = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(v);
const binding = async (storage: FileStorageManager) => {
  const owner = await currentModelOwner(storage);
  return createHash('sha256').update(JSON.stringify([codexMemoryAccountOrigin(), owner.ownerId, owner.sessionId ?? null])).digest('hex');
};
const journalPath = (storage: FileStorageManager) => path.join(storage.userDataPath, 'native-idle-memories.json');
function readJournal(storage: FileStorageManager): RecordV1[] {
  try {
    const file = journalPath(storage), st = fs.lstatSync(file);
    if (!st.isFile() || st.isSymbolicLink() || st.nlink !== 1 || st.size > 512 * 1024) throw Error('Invalid idle memory journal');
    const value = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (value.version !== 1 || !Array.isArray(value.records) || value.records.length > 256) throw Error('Invalid idle memory journal');
    return value.records.filter((v: RecordV1) => v?.version === 1 && id(v.employeeId) && id(v.sessionId) && id(v.threadId) &&
      typeof v.codexHome === 'string' && path.isAbsolute(v.codexHome) && typeof v.rolloutPath === 'string' && path.isAbsolute(v.rolloutPath) &&
      /^[a-f0-9]{64}$/.test(v.ownerBinding) && Number.isSafeInteger(v.rolloutSize) && v.rolloutSize >= 0 &&
      Number.isSafeInteger(v.rolloutModifiedMs) && Number.isSafeInteger(v.completedAtUnixMs) &&
      typeof v.modelProvider === 'string' && /^[A-Za-z0-9_]{1,64}$/.test(v.modelProvider) &&
      (v.connectionId === undefined || /^[A-Za-z0-9._:-]{1,200}$/.test(v.connectionId)));
  } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error; }
}
async function updateJournal(storage: FileStorageManager, record: RecordV1, remove = false) {
  const key = storage.userDataPath;
  const previous = journals.get(key) ?? Promise.resolve();
  const next = previous.catch(() => {}).then(async () => {
    const records = readJournal(storage).filter(v => v.codexHome !== record.codexHome);
    if (!remove) records.push(record);
    await replaceJsonFileDurably(journalPath(storage), JSON.stringify({ version: 1, records: records.slice(-256) }));
  });
  journals.set(key, next); await next;
  if (journals.get(key) === next) journals.delete(key);
}
async function assertCurrent(storage: FileStorageManager, entry: Entry) {
  const r = entry.record;
  if (entry.cancelled || entries.get(r.codexHome) !== entry || await binding(storage) !== r.ownerBinding) throw Error('Idle memory owner changed');
  const { admitNativeSessionHistory } = await import('./codex-session-history');
  const scope = await admitNativeSessionHistory(storage, r.employeeId, r.sessionId);
  await scope.assertCurrent();
  if (scope.originalCodexHome !== r.codexHome || fs.realpathSync(r.codexHome) !== r.codexHome) throw Error('Original memory home changed');
  const relative = path.relative(r.codexHome, r.rolloutPath);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) throw Error('Original rollout required');
  const stat = fs.lstatSync(r.rolloutPath);
  if (!stat.isFile() || stat.isSymbolicLink() || fs.realpathSync(r.rolloutPath) !== r.rolloutPath ||
      stat.size !== r.rolloutSize || Math.floor(stat.mtimeMs) !== r.rolloutModifiedMs) throw Error('Completed memory watermark changed');
  if (entry.cancelled) throw Error('Idle memory cancelled');
}
async function run(storage: FileStorageManager, entry: Entry) {
  const r = entry.record;
  await assertCurrent(storage, entry);
  // A real live owner remains responsible for its home; never create a second writer.
  const { hasOwnedCodexHistoryOwner } = await import('./codex-native-invocation');
  if (!resolveCodexMemoryHarness(storage.userDataPath)) throw Error('Qualified native memory workflow unavailable');
  if (hasOwnedCodexHistoryOwner(r.sessionId, r.employeeId, r.codexHome)) {
    const { ProviderProcessManagerService } = await import('./provider-process-manager-service');
    await container.resolve(ProviderProcessManagerService).retireIdleNativeHistoryOwner({
      home:r.codexHome,employeeId:r.employeeId,threadId:r.threadId});
    await assertCurrent(storage,entry);
    if(hasOwnedCodexHistoryOwner(r.sessionId,r.employeeId,r.codexHome))throw Error('Original native chat remains active');
  }
  await withColdCodexHistoryHome(r.codexHome, async () => {
    await assertCurrent(storage, entry);
    if (hasOwnedCodexHistoryOwner(r.sessionId, r.employeeId, r.codexHome)) throw Error('Original native chat remains resident');
    const harness = resolveCodexMemoryHarness(storage.userDataPath);
    if (!harness) throw Error('Qualified native memory workflow unavailable');
    const env: NodeJS.ProcessEnv = { ...(entry.template?.env ?? process.env), CODEX_HOME: r.codexHome, CODEX_SQLITE_HOME: r.codexHome };
    const args = ['app-server', '-c', 'features.memories=true', '-c', 'memories.generate_memories=true', '-c', 'memories.use_memories=true', '-c', 'memories.dedicated_tools=true'];
    const developmentAccount = usesCustomerDevelopmentCodexAccount();
    if (!developmentAccount) {
      if (!r.connectionId) throw Error('Original selected model connection required');
      await prepareSelectedUserModelConnection(storage);
      const connection = await resolveUserModelConnectionId(storage, 'codex', true, r.connectionId);
      if (r.connectionId && connection !== r.connectionId) throw Error('Original model connection unavailable');
      const base = new URL(process.env.AGLIT_LOCAL_MODEL_PROXY_BASE_URL || '');
      if (base.protocol !== 'http:' || base.hostname !== '127.0.0.1' || !process.env.AGLIT_PROXY_DUMMY_TOKEN) throw Error('Owned model broker unavailable');
      env.AGLIT_PROXY_DUMMY_TOKEN = process.env.AGLIT_PROXY_DUMMY_TOKEN;
      env.OPENAI_API_KEY = process.env.AGLIT_PROXY_DUMMY_TOKEN;
      env.AGLIT_MODEL_CONNECTION_ID = connection;
      const url = new URL('/connections/' + encodeURIComponent(connection) + '/v1', base).href;
      args.push('-c', 'model_provider=' + JSON.stringify(r.modelProvider));
      if (r.modelProvider === 'openai') { env.OPENAI_BASE_URL = url; args.push('-c', 'openai_base_url=' + JSON.stringify(url)); }
      else args.push('-c', 'model_providers.' + r.modelProvider + '.base_url=' + JSON.stringify(url));
    }
    await assertCurrent(storage, entry);
    const permit = path.join(r.codexHome, '.aglit-idle-permit-' + randomUUID() + '.json');
    env.AGLIT_CODEX_IDLE_MEMORY_PERMIT = permit;
    env.AGLIT_CODEX_MEMORY_DESCRIPTOR = path.join(storage.userDataPath, 'native-memory-backend.json');
    await replaceJsonFileDurably(permit, JSON.stringify({ version: 1, threadId: r.threadId, codexHome: r.codexHome, rolloutPath: r.rolloutPath, rolloutSize: r.rolloutSize, rolloutModifiedMs: r.rolloutModifiedMs, completedAtUnixMs: r.completedAtUnixMs, ownerBinding: r.ownerBinding, expiresAtUnixMs: Date.now() + 10 * 60 * 1000 }));
    try { await assertCurrent(storage, entry); } catch (error) { await fs.promises.unlink(permit); throw error; }
    const child = spawn(harness.command, args, { env, cwd: entry.template?.cwd ?? r.codexHome, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    let exited = false;
    const closed = new Promise<void>(resolve => child.once('close', () => { exited = true; resolve(); }));
    const rpc = new ProviderRpc(value => { if (!child.stdin.destroyed) child.stdin.write(JSON.stringify(value) + '\n'); });
    child.stderr.resume();
    const lines = createInterface({ input: child.stdout });
    lines.on('line', line => {
      if (line.length > 1024 * 1024) { void stop(); return; }
      try {
        const value = JSON.parse(line);
        if (!rpc.receive(value) && value.id !== undefined && value.method)
          child.stdin.write(JSON.stringify({ id: value.id, error: { code: -32601, message: 'Idle maintenance accepts no host tools' } }) + '\n');
      } catch { void stop(); }
    });
    child.on('error', () => rpc.reset(Error('Native memory maintenance unavailable')));
    child.on('close', () => rpc.reset(Error('Native memory maintenance closed')));
    child.stdin.on('error', () => rpc.reset(Error('Native memory maintenance disconnected')));
    let stopping: Promise<void> | undefined;
    const stop = () => stopping ??= (async () => {
      let cleanupError: unknown;
      try { await fs.promises.unlink(permit); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') cleanupError = error; }
      try { rpc.reset(Error('Native memory maintenance closing')); }
      finally { if (!exited) { child.stdin.end(); child.kill('SIGTERM'); await closed; } }
      if (cleanupError) throw cleanupError;
    })();
    entry.stop = stop;
    const authority = setInterval(() => { void assertCurrent(storage, entry).catch(() => stop()); }, 1000);
    authority.unref();
    const request = (method: string, params: Record<string, unknown>) => rpc.request(method, params, { timeoutMs: 9 * 60 * 1000 });
    try {
      await request('initialize', { clientInfo: { name: 'aglit_native_memory_maintenance', version: '1' }, capabilities: { experimentalApi: true } });
      child.stdin.write(JSON.stringify({ method: 'initialized' }) + '\n');
      if (developmentAccount) await request('account/login/start', { type: 'chatgptAuthTokens', ...await readCustomerDevelopmentCodexAuthTokens(r.sessionId) });
      else if (r.modelProvider === 'openai') await request('account/login/start', { type: 'apiKey', apiKey: env.AGLIT_PROXY_DUMMY_TOKEN });
      await assertCurrent(storage, entry);
      const result = await request('memory/generateIdle', { threadId: r.threadId, completedWatermark: r.rolloutSize + ':' + r.rolloutModifiedMs });
      await assertCurrent(storage, entry);
      if (result?.claimed !== true) throw Error('Native memory extraction deferred');
      // Claimed means the genuine pipeline settled, not that a memory was learned.
      // Keep the watermark pending; upstream SQL success/backoff prevents duplicate extraction.
    } finally { clearInterval(authority); await stop(); lines.close(); entry.stop = undefined; }
  });
}
function schedule(storage: FileStorageManager, entry: Entry) {
  const wait = 60_000;
  entry.timer = setTimeout(() => {
    if (entry.cancelled) return;
    if (Date.now() < entry.record.completedAtUnixMs + IDLE_MS) { schedule(storage, entry); return; }
    void run(storage, entry).catch(() => {}).finally(() => { if (!entry.cancelled) schedule(storage, entry); });
  }, wait);
  entry.timer.unref();
}
function admit(storage: FileStorageManager, record: RecordV1, template?: Template) {
  if (entries.has(record.codexHome)) return;
  const entry: Entry = { record, template, cancelled: false, unregister: () => {} };
  entries.set(record.codexHome, entry);
  entry.unregister = registerCodexMemoryMaintenanceCloser(record.codexHome, async () => {
    entry.cancelled = true; clearTimeout(entry.timer);
    await entry.stop?.(); entry.unregister(); entries.delete(record.codexHome);
    await updateJournal(storage, record, true);
  });
  schedule(storage, entry);
}
/** Native composition only: no model, WebView, HTTP, or peer entry point. */
export async function recordCompletedCodexMemory(options: { employeeId: string; sessionId: string; threadId: string; rolloutPath: string; codexHome: string; template: Template; modelProvider?: string; isCurrent(): boolean }) {
  const storage = container.resolve<FileStorageManager>('StorageManager');
  if (!id(options.employeeId) || !id(options.sessionId) || !id(options.threadId) || !/^[a-f0-9]{64}$/.test(options.template.ownerBinding)) return;
  const expectedOwner = options.template.ownerBinding;
  if (await binding(storage) !== expectedOwner) return;
  // Observe the real recorder's final task_complete; never manufacture a timestamp.
  let st: fs.Stats | undefined;
  for (let attempt = 0; attempt < 20; attempt++) {
    if (!options.isCurrent() || await binding(storage) !== expectedOwner) return;
    const file = await fs.promises.open(options.rolloutPath, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
    try {
      const before = await file.stat();
      if (!before.isFile()) return;
      const bytes = Buffer.alloc(Math.min(before.size, 65536));
      await file.read(bytes, 0, bytes.length, before.size - bytes.length);
      const after = await file.stat();
      const lines = bytes.toString('utf8').trimEnd().split('\n');
      let last: any; try { last = JSON.parse(lines[lines.length - 1]); } catch { /* Recorder may still be flushing. */ }
      if (before.size === after.size && before.mtimeMs === after.mtimeMs &&
          last?.type === 'event_msg' && last?.payload?.type === 'task_complete') st = after;
    } finally { await file.close(); }
    if (st) break;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  if (!st || !options.isCurrent() || await binding(storage) !== expectedOwner) return;
  const record: RecordV1 = { version: 1, employeeId: options.employeeId, sessionId: options.sessionId, threadId: options.threadId,
    codexHome: options.codexHome, rolloutPath: options.rolloutPath, rolloutSize: st.size, rolloutModifiedMs: Math.floor(st.mtimeMs),
    completedAtUnixMs: Date.now(), ownerBinding: expectedOwner,
    ...(options.template.env.AGLIT_MODEL_CONNECTION_ID ? { connectionId: options.template.env.AGLIT_MODEL_CONNECTION_ID } : {}),
    modelProvider: options.modelProvider ?? 'model_connection' };
  const old = entries.get(record.codexHome);
  if (old) { old.cancelled = true; clearTimeout(old.timer); await old.stop?.(); old.unregister(); entries.delete(record.codexHome); }
  if (await binding(storage) !== expectedOwner || !options.isCurrent()) return;
  await updateJournal(storage, record);
  if (await binding(storage) !== expectedOwner || !options.isCurrent()) return;
  admit(storage, record, options.template);
}
/** Recovery re-admits account/history and obtains fresh broker credentials at execution. */
export async function recoverIdleCodexMemories(storage: FileStorageManager) {
  const owner = await binding(storage);
  for (const record of readJournal(storage)) if (record.ownerBinding === owner) admit(storage, record);
}

/** Original runtime shutdown/account transition cancels only these owned workers. */
export async function stopIdleCodexMemories() {
  for (const [home, entry] of entries) {
    entry.cancelled = true; clearTimeout(entry.timer);
    await entry.stop?.(); entry.unregister(); entries.delete(home);
  }
}

/** A retained owner also reclaims its home before submitting its next actual turn. */
export async function cancelIdleCodexMemory(home: string | undefined) {
  if (!home) return;
  const entry = entries.get(home);
  if (!entry) return;
  entry.cancelled = true; clearTimeout(entry.timer);
  await entry.stop?.(); entry.unregister();
  if (entries.get(home) === entry) entries.delete(home);
  const storage = container.resolve<FileStorageManager>('StorageManager');
  await updateJournal(storage, entry.record, true);
}
