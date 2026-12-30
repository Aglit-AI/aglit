import { isMessageAuthor, type RuntimeApi, type SessionConversation } from '@aglit-ai/types';
import { isExactConversationTicketMatch, readConversationTicketId } from './conversation-search-ticket';
import { employeeStoragePath } from '../identity/installed-employee-identity';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { normalizeNativeRolloutPath, originalWindowsRollout, sameNativeRollout } from '../../../provider/codex-scoped-history.cjs';
import { CodexHistory, validateCodexHistoryBinding, type CodexHistoryBinding, type CodexHistoryOwner } from '../../../provider/codex-history.cjs';
import { containsReservedAttribution, visibleNativeUserPreview } from '../../../provider/prompt.cjs';
import { createNativeImportReader, installOwnerPlan, type NativeImportReader } from '../../../provider/history-import/import-provider-codex.cjs';
import { discoverExternalProviderHistory, geminiToClaude } from '../../../provider/history-import/external-provider-history.cjs';
import { getLocalSessionDeviceId, patchSessionConfigFile, ensureSessionConfigFile } from './session-config-utils';
import { readSessionFileTextAsync } from './session-config-cache';
import { replaceJsonFileDurably } from '../approvals/native-mcp-durable-json';
import { fenceToolUseWrite } from '../approvals/native-mcp-approval-projection';
import type { HistoryStorage as FileStorageManager } from './history-runtime-bindings';
import { assertCanonicalChatScope } from './canonical-chat-scope';
import { resolveSessionPath } from './session-path-resolver';
import { withColdCodexHistoryHome, registerColdCodexHistoryCloser, isCodexHistoryHomeBusy, whenCodexHistoryHomeIdle } from '../../../provider/codex-history-custody.cjs';
import { createCodexHistoryIndexReader, createCodexHistoryListProjection } from '../../../provider/codex-history-index.cjs';
import { readNativeTaskCreationMessage, readNativeTaskRecoveryReceipts } from './native-task-lifecycle';
import { countSessionTimelineToolExecutions, scanSessionTimelineMessages } from './session-timeline-log';
import { readCodexTurnSettings } from './codex-turn-settings';
import { readTodoSummaryContext } from './chat-history-service';


export class NativeHistoryAccessError extends Error { readonly status = 403; }
export type NativeSessionHistoryScope = {
  profileRoot: string; employeeRoot: string; sourceSessionId: string; sessionPath: string;
  originalDeviceId: string; employeeId: string; agentName: string; accountNamespace: string; originalCodexHome: string;
  deviceNative?: boolean;
  nativeExecution?: boolean;
  nativeModelProvider?: string;
  catalogueEmployeeId?: string; catalogueDeviceId?: string;
  foreignProfile?: { environment: string; sourceSessionId: string };
  assertCurrent(): Promise<void>;
};

export interface NativeHistoryProfileRoot {
  profileRoot: string; environment: string; assertCurrent(): Promise<void>;
}

export interface NativeHistoryRuntimeBindings {
  getNativeHistoryProfileRoots?(): Promise<NativeHistoryProfileRoot[]>;
  getTaskPresentation?(taskId: string): Promise<{ title?: string; ticketId?: string } | undefined>;
  findTaskByTicketId?(ticketId: string): Promise<{ taskId: string; ticketId?: string } | undefined>;
  isReassignedSourceChat?(storage: FileStorageManager, taskId: string, scope: {
    sessionId: string; employeeId: string; deviceId: string;
  }): boolean;
  getUserDataPath(): string;
  getBundledPythonHomePath(): string | null | undefined;
  getHistoryPythonExecutable?(): string | undefined;
  getHistoryConverterRoot(): string;
  resolveNativeCommand(): { command: string; args: string[] };
  isSourceRuntime(): boolean;
  assertSourceOwner(): void;
  getInstalledEmployeeScope(deviceId: string): Promise<{ employeeId: string } | null>;
  readLocalInstallationOwner(storage: FileStorageManager, employeeId: string, profileRoot: string): Promise<{ namespace: string; evidence: string } | null>;
  readComputerUseOwner(profileRoot: string, deviceId: string, employeeId: string): Promise<{ ownerId: string } | null>;
  readInstalledOwner(storage: FileStorageManager, deviceId: string, employeeId: string): Promise<{ ownerId: string } | null>;
  hasLiveHistoryOwner(sessionId: string, employeeId: string, home: string): boolean;
  acquireLiveHistoryLease(options: { sessionId: string; authorize(): Promise<Pick<CodexHistoryOwner, 'originalDeviceId' | 'employeeId' | 'agentName' | 'accountNamespace' | 'originalCodexHome'>> }): Promise<CodexHistoryOwner>;
}

export { normalizeNativeRolloutPath };

/** Shared original-thread history coordinator; host capabilities admit ownership and native transport. */
export function createNativeSessionHistoryRuntime(bindings: NativeHistoryRuntimeBindings) {
const safeId = (id: string) => /^[A-Za-z0-9][A-Za-z0-9_-]{0,255}$/.test(id);
const digest = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
const scopeDenied = (message: string) => new NativeHistoryAccessError(message);
const readConfigValue = (text: string): Record<string, any> => {
  const value = JSON.parse(text);
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('Invalid native history metadata');
  return value;
};
const assertConfigFile = (stat: fs.Stats | fs.BigIntStats) => {
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 1024 * 1024) throw Error('Invalid native history metadata');
};
const readConfig = (file: string): Record<string, any> | null => {
  try {
    assertConfigFile(fs.lstatSync(file));
    return readConfigValue(fs.readFileSync(file, 'utf8'));
  } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }
};
// Catalogue reads touch hundreds of files. Keep filesystem waits out of the
// main runtime loop while retaining the metadata and ownership checks.
type ConfigSnapshot = { file: string; revision: string; value: Record<string, any> };
const configRevision = (stat: fs.BigIntStats) => [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':');
async function readConfigAsync(file: string, signal?: AbortSignal, snapshot?: { current?: ConfigSnapshot }, retries = 2): Promise<Record<string, any> | null> {
  signal?.throwIfAborted();
  try {
    const namedFile = await fs.promises.lstat(file, { bigint: true });
    assertConfigFile(namedFile);
    const revision = configRevision(namedFile);
    signal?.throwIfAborted();
    if (snapshot?.current?.file === file && snapshot.current.revision === revision) return snapshot.current.value;
    const handle = await fs.promises.open(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
    try {
      const openFile = await handle.stat({ bigint: true });
      assertConfigFile(openFile);
      if (openFile.dev !== namedFile.dev || openFile.ino !== namedFile.ino) {
        // An atomic session-config replacement raced the open. Restart all
        // path and handle checks without accepting bytes from either version.
        if (retries > 0) return readConfigAsync(file, signal, snapshot, retries - 1);
        throw Error('Native history metadata changed during read');
      }
      signal?.throwIfAborted();
      const text = await handle.readFile('utf8');
      signal?.throwIfAborted();
      const value = readConfigValue(text);
      if (snapshot && configRevision(openFile) === revision && configRevision(await handle.stat({ bigint: true })) === revision) {
        snapshot.current = { file, revision, value };
      }
      signal?.throwIfAborted();
      return value;
    } finally {
      await handle.close();
    }
  } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }
}
async function pathExistsAsync(file: string): Promise<boolean> {
  try {
    await fs.promises.access(file);
    return true;
  } catch { return false; }
}
async function canonicalDirectoryAsync(directory: string): Promise<string> {
  if (await fs.promises.realpath(directory) !== directory || !(await fs.promises.lstat(directory)).isDirectory())
    throw Error('Original native history directory required');
  return directory;
}
const canonicalDirectory = (directory: string) => {
  if (fs.realpathSync(directory) !== directory || !fs.lstatSync(directory).isDirectory()) throw Error('Original native history directory required');
  return directory;
};

const DEVICE_NATIVE_SOURCE = 'device-native-codex';
const deviceNativeResumeSupported = process.platform === 'darwin' && process.arch === 'arm64';
const canResumeNativeHistory = (scope: NativeSessionHistoryScope, ownsDelivery: boolean) =>
  !scope.foreignProfile && (scope.deviceNative ? deviceNativeResumeSupported : ownsDelivery);
const isRolloutInHome = (home: string, rollout: unknown): rollout is string =>
  process.platform === 'win32' ? Boolean(originalWindowsRollout(home, rollout)) :
    typeof rollout === 'string' && path.normalize(rollout) === rollout && rollout.startsWith(home + path.sep);
async function hasOriginalDeviceRollout(home: string, raw: unknown): Promise<boolean> {
  if (process.platform === 'win32') return Boolean(originalWindowsRollout(home, raw));
  if (!isRolloutInHome(home, raw)) return false;
  const rollout = normalizeNativeRolloutPath(raw);
  try {
    // Check each parent before descending so a symlink cannot redirect the scan
    // to another home. The index is a selector and does not prove file custody.
    const parents = path.relative(home, path.dirname(rollout));
    let current = home;
    for (const parent of parents ? parents.split(path.sep) : []) {
      current = path.join(current, parent);
      if (!(await fs.promises.lstat(current)).isDirectory()) return false;
    }
    const file = await fs.promises.lstat(rollout);
    return file.isFile() && file.nlink === 1 && await fs.promises.realpath(rollout) === rollout;
  } catch (error) {
    if (['ENOENT', 'ENOTDIR', 'ELOOP', 'EACCES', 'EPERM'].includes((error as NodeJS.ErrnoException).code ?? '')) return false;
    throw error;
  }
}

const sameBinding = (a: any, b: any) => ['version', 'originalDeviceId', 'employeeId', 'accountNamespace', 'threadId', 'originalCodexHome', 'rolloutPath'].every(key => a?.[key] === b?.[key]);
async function nativeHistoryOwner(storage: FileStorageManager, employeeId: string,
  profileRoot: string, originalDeviceId: string, config: Record<string, any> = {}) {
  const local = await bindings.readLocalInstallationOwner(storage, employeeId, profileRoot);
  if (local) return local;
  const computerUse = await bindings.readComputerUseOwner(profileRoot, originalDeviceId, employeeId);
  if (computerUse) {
    const namespace = `computer-use:${digest(JSON.stringify([profileRoot, originalDeviceId, computerUse.ownerId]))}`;
    // Enrollment adds a live owner capability; it must not orphan the same
    // original source profile's already-bound native history. Accept only its
    // exact derived legacy namespace, after both native owner checks succeed.
    const sourceNamespace = `source:${digest(profileRoot + ':' + originalDeviceId)}`;
    const savedNamespace = config.nativeHistoryAccountNamespace ?? config.nativeCodexHistory?.accountNamespace;
    if (bindings.isSourceRuntime() && savedNamespace === sourceNamespace) {
      bindings.assertSourceOwner();
      return { namespace: sourceNamespace, evidence: JSON.stringify(computerUse) };
    }
    return { namespace, evidence: JSON.stringify(computerUse) };
  }
  // A source Computer Use app still requires its enrolled native owner. Never
  // create a catalogue under the temporary pre-enrollment device identity.
  if (process.argv.includes('--computer-use')) throw scopeDenied('Native history Computer Use owner unavailable');
  if (bindings.isSourceRuntime()) {
    bindings.assertSourceOwner();
    return { namespace: `source:${digest(profileRoot + ':' + originalDeviceId)}`, evidence: profileRoot };
  }
  // Ordinary Desktop has the same native enrollment/account boundary as its
  // settings tools. It does not need a managed workspace assignment to read its
  // own provider history. Keep the original device, employee and fresh owner
  // capability mandatory; saved chat metadata cannot create this grant.
  const installed = await bindings.readInstalledOwner(storage, originalDeviceId, employeeId);
  if (installed) {
    return {
      namespace: `desktop:${digest(JSON.stringify([profileRoot, originalDeviceId, installed.ownerId]))}`,
      evidence: JSON.stringify(installed),
    };
  }
  throw scopeDenied('Original native installation owner unavailable');
}

/** The backend OS user, never a query or saved path, selects this device's Codex
 * app home. It is a read-only catalogue, not a new Aglit provider execution home. */
// Every Chats request admitted the device catalogue again (~20 synchronous filesystem
// calls including a directory create and config write check). Reuse an admission and its
// proof for five seconds while the catalogue config text (from the per-chat read model) and
// the device are unchanged. Failed admissions are never reused.
const DEVICE_ADMISSION_REUSE_MS = 30_000;
const deviceAdmissions = new Map<string, { at: number; fingerprint: string; scope: Promise<NativeSessionHistoryScope> }>();
const deviceCatalogueFingerprint = async (storage: FileStorageManager, employeeId: string) => JSON.stringify([
  await readSessionFileTextAsync(employeeStoragePath(storage.userDataPath, employeeId, 'sessions', DEVICE_NATIVE_SOURCE, 'session-config.json')),
  getLocalSessionDeviceId(),
]);
async function admitDeviceNativeHistory(storage: FileStorageManager, employeeId: string): Promise<NativeSessionHistoryScope> {
  const key = JSON.stringify([storage.userDataPath, employeeId]);
  const fingerprint = await deviceCatalogueFingerprint(storage, employeeId);
  const reused = deviceAdmissions.get(key);
  if (reused && reused.fingerprint === fingerprint && Date.now() - reused.at < DEVICE_ADMISSION_REUSE_MS) return reused.scope;
  const scope = admitDeviceNativeHistoryUncached(storage, employeeId);
  deviceAdmissions.set(key, { at: Date.now(), fingerprint, scope });
  scope.catch(() => { if (deviceAdmissions.get(key)?.scope === scope) deviceAdmissions.delete(key); });
  return scope;
}
async function admitDeviceNativeHistoryUncached(storage: FileStorageManager, employeeId: string): Promise<NativeSessionHistoryScope> {
  const profileRoot = canonicalDirectory(storage.userDataPath);
  if (profileRoot !== fs.realpathSync(bindings.getUserDataPath())) throw scopeDenied('Original runtime profile required');
  const originalDeviceId = getLocalSessionDeviceId();
  const catalogueConfig = () => readConfig(employeeStoragePath(profileRoot, employeeId, 'sessions', DEVICE_NATIVE_SOURCE, 'session-config.json')) ?? {};
  const admitted = await nativeHistoryOwner(storage, employeeId, profileRoot, originalDeviceId, catalogueConfig());
  // A query cannot attach the physical user's catalogue to an arbitrary employee.
  // The private native record selects the original persistent installed UUID.
  if (bindings.isSourceRuntime()) {
    bindings.assertSourceOwner();
    const installed = await bindings.getInstalledEmployeeScope(originalDeviceId);
    if (!installed || installed.employeeId !== employeeId) throw scopeDenied('Original source employee required');
  }
  const userHome = canonicalDirectory(os.homedir());
  const originalCodexHome = canonicalDirectory(path.join(userHome, '.codex'));
  const nativeStat = fs.lstatSync(originalCodexHome), homeStat = fs.lstatSync(userHome);
  const uid = process.getuid?.();
  if (uid !== undefined && (nativeStat.uid !== uid || homeStat.uid !== uid)) throw scopeDenied('Original OS user history required');
  const employeeRoot = canonicalDirectory(storage.getFullFilePath(['agents', employeeId], { ensureParent: false }));
  const sourceSessionId = DEVICE_NATIVE_SOURCE;
  const sessionPath = path.join(employeeRoot, 'sessions', sourceSessionId);
  fs.mkdirSync(sessionPath, { recursive: true });
  canonicalDirectory(sessionPath);
  const configFile = path.join(sessionPath, 'session-config.json');
  await ensureSessionConfigFile(configFile, { employeeId, deviceId: originalDeviceId, sessionId: sourceSessionId,
    nativeDeviceCodexHistory: true, nativeHistoryAccountNamespace: admitted.namespace }, current => {
    if (current.employeeId !== employeeId || current.deviceId !== originalDeviceId || current.nativeDeviceCodexHistory !== true ||
        current.nativeHistoryAccountNamespace !== admitted.namespace) throw scopeDenied('Device catalogue owner changed');
    return {};
  });
  let provenAt = 0, provenFingerprint = '';
  const scope: NativeSessionHistoryScope = { profileRoot, employeeRoot, sourceSessionId, sessionPath,
    originalDeviceId, employeeId, agentName: 'Assistant', accountNamespace: admitted.namespace,
    originalCodexHome, deviceNative: true,
    assertCurrent: async () => {
      const fingerprint = JSON.stringify([await readSessionFileTextAsync(configFile), await deviceCatalogueFingerprint(storage, employeeId)]);
      if (fingerprint === provenFingerprint && Date.now() - provenAt < DEVICE_ADMISSION_REUSE_MS) return;
      provenAt = 0;
      const current = await nativeHistoryOwner(storage, employeeId, profileRoot, originalDeviceId, catalogueConfig());
      const metadata = readConfig(configFile), now = fs.lstatSync(originalCodexHome);
      if (current.namespace !== admitted.namespace || current.evidence !== admitted.evidence ||
          getLocalSessionDeviceId() !== originalDeviceId || canonicalDirectory(storage.userDataPath) !== profileRoot ||
          canonicalDirectory(os.homedir()) !== userHome || canonicalDirectory(originalCodexHome) !== originalCodexHome ||
          now.dev !== nativeStat.dev || now.ino !== nativeStat.ino || uid !== undefined && now.uid !== uid ||
          canonicalDirectory(sessionPath) !== sessionPath || metadata?.employeeId !== employeeId || metadata?.deviceId !== originalDeviceId ||
          metadata?.nativeDeviceCodexHistory !== true || metadata?.nativeHistoryAccountNamespace !== admitted.namespace)
        throw scopeDenied('Original device native history authority changed');
      provenAt = Date.now(); provenFingerprint = fingerprint;
    } };
  await scope.assertCurrent();
  return Object.freeze(scope);
}

/** Metadata and delivery state are per native thread. The rollout stays in the
 * OS user's original home; no transcript or provider configuration is copied. */
async function admitDeviceNativeExecution(storage: FileStorageManager, employeeId: string, threadId: string): Promise<NativeSessionHistoryScope> {
  if (!deviceNativeResumeSupported) throw scopeDenied('Native resume is not qualified on this platform');
  const parent = await admitDeviceNativeHistory(storage, employeeId);
  const pointerFile = storage.getFullFilePath(['sessions', threadId, 'session-config.json'], { ensureParent: false });
  const pointer = readConfig(pointerFile);
  if (pointer?.employeeId !== employeeId || pointer?.deviceId !== parent.originalDeviceId ||
      pointer?.nativeHistorySourceSessionId !== DEVICE_NATIVE_SOURCE) throw scopeDenied('Original native thread pointer required');
  let binding = validateCodexHistoryBinding(pointer.nativeCodexHistory, parent);
  if (binding.threadId !== threadId) throw scopeDenied('Original native thread required');
  const original = await withNativeSessionHistory(parent, async (_history, owner) => owner.request('thread/read', { threadId, includeTurns: false }));
  if (original?.thread?.id !== threadId || typeof original.thread.modelProvider !== 'string' ||
      !/^[A-Za-z0-9_-]{1,64}$/.test(original.thread.modelProvider)) throw scopeDenied('Original native model provider required');
  binding = nativeThreadBinding(parent, threadId, original.thread.path);
  if (!binding.rolloutPath) throw scopeDenied('Original native rollout unavailable');
  await persistNativeSessionHistory(storage, parent, binding, false);
  const sessionPath = path.join(parent.employeeRoot, 'sessions', threadId);
  fs.mkdirSync(sessionPath, { recursive: true }); canonicalDirectory(sessionPath);
  const file = path.join(sessionPath, 'session-config.json');
  const expected = { employeeId, deviceId: parent.originalDeviceId, sessionId: threadId,
    nativeHistoryExecutionSourceSessionId: DEVICE_NATIVE_SOURCE, nativeHistoryAccountNamespace: parent.accountNamespace,
    nativeCodexHistory: binding, modelConnectionSource: 'device' };
  await ensureSessionConfigFile(file, expected, current => {
    if (current.employeeId !== employeeId || current.deviceId !== parent.originalDeviceId ||
        current.nativeHistoryExecutionSourceSessionId !== DEVICE_NATIVE_SOURCE ||
        !sameBinding(current.nativeCodexHistory, binding)) throw scopeDenied('Native delivery owner changed');
    // Native chats without an Aglit model choice inherit the installed device's
    // configured connection, including its existing model proxy selection.
    return current.modelConnectionSource === undefined && current.providerSettings === undefined
      ? { modelConnectionSource: 'device' } : {};
  });
  const scope: NativeSessionHistoryScope = { ...parent, deviceNative: false, nativeExecution: true,
    sourceSessionId: threadId, sessionPath, nativeModelProvider: original.thread.modelProvider, assertCurrent: async () => {
      await parent.assertCurrent();
      const saved = readConfig(file), pointer = readConfig(pointerFile);
      if (canonicalDirectory(sessionPath) !== sessionPath || saved?.employeeId !== employeeId || saved?.deviceId !== parent.originalDeviceId ||
          saved?.nativeHistoryExecutionSourceSessionId !== DEVICE_NATIVE_SOURCE || saved?.nativeHistoryAccountNamespace !== parent.accountNamespace ||
          pointer?.nativeHistorySourceSessionId !== DEVICE_NATIVE_SOURCE || pointer?.employeeId !== employeeId || pointer?.deviceId !== parent.originalDeviceId ||
          !sameBinding(saved?.nativeCodexHistory, binding) || !sameBinding(pointer?.nativeCodexHistory, binding))
        throw scopeDenied('Original native delivery authority changed');
      const stat = fs.lstatSync(binding.rolloutPath!);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || fs.realpathSync(binding.rolloutPath!) !== binding.rolloutPath ||
          !binding.rolloutPath!.startsWith(parent.originalCodexHome + path.sep)) throw scopeDenied('Original native rollout changed');
    } };
  await scope.assertCurrent(); return Object.freeze(scope);
}

/** Coordinate with the original native writer. Each execution retains private MCP
 * configuration and auth. The original native SQLite store remains authoritative;
 * paginated history cannot resume from a separate index. Native locking arbitrates the race. */
async function prepareNativeHistoryExecutionHome(scope: NativeSessionHistoryScope, executionHome: string): Promise<string | undefined> {
  if (scope.foreignProfile) throw scopeDenied('Continue this native chat in its original Aglit profile');
  // The reviewed Mac writer protocol lets independent app servers share the
  // device index. Keep private config, credentials and original rollout files.
  if (!scope.nativeExecution && !deviceNativeResumeSupported) return;
  await scope.assertCurrent();
  const version = execFileSync(nativeHistoryExecutable(), ['--version'], { encoding: 'utf8', timeout: 5000 }).trim();
  if (version !== 'codex-cli 0.166.0' && version !== 'codex-cli 0.177.3') {
    if (!scope.nativeExecution) return;
    throw scopeDenied('Qualified native writer-lock protocol required');
  }
  const expected = path.join(scope.sessionPath, '.codex-home', '.codex');
  if (process.platform === 'win32' || executionHome !== expected || canonicalDirectory(executionHome) !== expected)
    throw scopeDenied('Qualified private native execution home required');
  const indexHome = scope.nativeExecution ? scope.originalCodexHome : path.join(canonicalDirectory(os.homedir()), '.codex');
  fs.mkdirSync(indexHome, { recursive: true, mode: 0o700 });
  canonicalDirectory(indexHome);
  if (process.getuid && fs.lstatSync(indexHome).uid !== process.getuid()) throw scopeDenied('Original OS user index required');
  const db = path.join(indexHome, 'state_5.sqlite');
  let dbStat: fs.Stats | undefined;
  try { dbStat = fs.lstatSync(db); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  if (dbStat) {
    if (!dbStat.isFile() || dbStat.isSymbolicLink() || dbStat.nlink !== 1 || fs.realpathSync(db) !== db ||
        process.getuid && dbStat.uid !== process.getuid()) throw scopeDenied('Original native SQLite owner required');
  } else if (scope.nativeExecution) throw scopeDenied('Original native SQLite owner required');
  const locks = path.join(indexHome, 'thread-writer-locks');
  fs.mkdirSync(locks, { recursive: true }); canonicalDirectory(locks);
  if (process.getuid && fs.lstatSync(locks).uid !== process.getuid()) throw scopeDenied('Original native writer lock owner required');
  const link = path.join(executionHome, 'thread-writer-locks');
  if (fs.existsSync(link) || (() => { try { fs.lstatSync(link); return true; } catch { return false; } })()) {
    const stat = fs.lstatSync(link);
    if (stat.isSymbolicLink()) {
      if (fs.readlinkSync(link) !== locks) throw scopeDenied('Native writer coordination changed');
    } else {
      // Existing private chats retain their original coordination directory.
      // They can be migrated separately after their original writers retire.
      if (!stat.isDirectory()) throw scopeDenied('Private native writer directory required');
      if (fs.readdirSync(link).length) {
        if (!scope.nativeExecution) return;
        throw scopeDenied('Private native writer already exists');
      }
      fs.rmdirSync(link); fs.symlinkSync(locks, link, 'dir');
    }
  } else fs.symlinkSync(locks, link, 'dir');
  await scope.assertCurrent();
  return indexHome;
}

// Open Console clients refresh the chat list continuously, and every refresh admitted
// every Codex source chat from scratch (~40 filesystem calls each), which kept an idle
// Dev at ~10% CPU. Reuse an admission for 30 seconds while both of the chat's config
// texts (from the per-chat read model) and the device are unchanged. A reused scope still
// re-verifies through its own assertCurrent before every read. The shared admission is
// not bound to any one request's abort signal; each caller checks its own. Failed
// admissions are never reused.
const NATIVE_ADMISSION_REUSE_MS = 30_000;
const nativeAdmissions = new Map<string, { at: number; fingerprint: string; scope: Promise<NativeSessionHistoryScope> }>();
async function admitNativeSessionHistory(storage: FileStorageManager, employeeId: string, sourceSessionId: string, signal?: AbortSignal): Promise<NativeSessionHistoryScope> {
  signal?.throwIfAborted();
  if (!safeId(employeeId) || !safeId(sourceSessionId)) throw Error('Invalid original native history selector');
  if (sourceSessionId === DEVICE_NATIVE_SOURCE) return admitDeviceNativeHistory(storage, employeeId);
  const key = JSON.stringify([storage.userDataPath, employeeId, sourceSessionId]);
  const fingerprint = JSON.stringify([
    await readSessionFileTextAsync(storage.getFullFilePath(['sessions', sourceSessionId, 'session-config.json'], { ensureParent: false })),
    await readSessionFileTextAsync(employeeStoragePath(storage.userDataPath, employeeId, 'sessions', sourceSessionId, 'session-config.json')),
    getLocalSessionDeviceId(),
  ]);
  const reused = nativeAdmissions.get(key);
  let pending: Promise<NativeSessionHistoryScope>;
  if (reused && reused.fingerprint === fingerprint && Date.now() - reused.at < NATIVE_ADMISSION_REUSE_MS) {
    pending = reused.scope;
  } else {
    pending = admitNativeSessionHistoryUncached(storage, employeeId, sourceSessionId);
    nativeAdmissions.set(key, { at: Date.now(), fingerprint, scope: pending });
    pending.catch(() => { if (nativeAdmissions.get(key)?.scope === pending) nativeAdmissions.delete(key); });
    if (nativeAdmissions.size > 4096) {
      const oldest = nativeAdmissions.keys().next().value;
      if (oldest !== undefined) nativeAdmissions.delete(oldest);
    }
  }
  const scope = await pending;
  signal?.throwIfAborted();
  return scope;
}

/** Original native installation or the configured private source operator owns this scope.
 * A request account ID, role, home path or saved pointer can never issue it. */
async function admitNativeSessionHistoryUncached(storage: FileStorageManager, employeeId: string, sourceSessionId: string, signal?: AbortSignal): Promise<NativeSessionHistoryScope> {
  signal?.throwIfAborted();
  if (!safeId(employeeId) || !safeId(sourceSessionId)) throw Error('Invalid original native history selector');
  if (sourceSessionId === DEVICE_NATIVE_SOURCE) return admitDeviceNativeHistory(storage, employeeId);
  const canonicalFile = storage.getFullFilePath(['sessions', sourceSessionId, 'session-config.json'], { ensureParent: false });
  const canonicalSnapshot: { current?: ConfigSnapshot } = {};
  const pointer = await readConfigAsync(canonicalFile, signal, canonicalSnapshot);
  if (pointer?.nativeHistorySourceSessionId === DEVICE_NATIVE_SOURCE) return admitDeviceNativeExecution(storage, employeeId, sourceSessionId);
  const profileRoot = await canonicalDirectoryAsync(storage.userDataPath);
  if (profileRoot !== await fs.promises.realpath(bindings.getUserDataPath())) throw Error('Original runtime profile required');
  const originalDeviceId = getLocalSessionDeviceId();
  const sessionPath = await canonicalDirectoryAsync(resolveSessionPath(storage, { employeeId, sessionId: sourceSessionId, ensureDirectory: false }));
  const employeeRoot = await canonicalDirectoryAsync(storage.getFullFilePath(['agents', employeeId], { ensureParent: false }));
  if (!sessionPath.startsWith(employeeRoot + path.sep)) throw Error('Original employee history root required');
  const configFile = path.join(sessionPath, 'session-config.json');
  const ownedSnapshot: { current?: ConfigSnapshot } = {};
  const readOwnedConfig = () => readConfigAsync(configFile, signal, ownedSnapshot);
  const inspectConfig = (file: string) => {
    const snapshot = file === configFile ? ownedSnapshot.current : file === canonicalFile ? canonicalSnapshot.current : undefined;
    if (!snapshot) return undefined;
    try {
      const stat = fs.lstatSync(file, { bigint: true });
      if (configRevision(stat) === snapshot.revision) return snapshot.value;
    } catch { return undefined; }
  };
  const principal = async () => {
    const config = await readOwnedConfig() ?? {};
    const nativeHome = path.join(sessionPath, '.codex-home', '.codex');
    const hasNativeHistory = await pathExistsAsync(path.join(nativeHome, 'sessions')) ||
      await pathExistsAsync(path.join(nativeHome, 'state_5.sqlite'));
    if (!Object.keys(config).length && !hasNativeHistory) throw scopeDenied('Original source chat required');
    const canonical = await readConfigAsync(canonicalFile, signal, canonicalSnapshot);
    const devices = [config.deviceId, canonical?.deviceId].filter(value => typeof value === 'string' && value);
    if (devices.some(value => value !== originalDeviceId)) throw scopeDenied('Original native device changed');
    assertCanonicalChatScope({ userDataPath: profileRoot, sessionId: sourceSessionId, authorizedEmployeeId: employeeId,
      ...(devices.length ? { authorizedDeviceId: originalDeviceId } : {}),
      requirePersistedScope: !hasNativeHistory }, inspectConfig);
    if (config.nativeHistorySourceSessionId) throw scopeDenied('Original source chat required');
    return nativeHistoryOwner(storage, employeeId, profileRoot, originalDeviceId, config);
  };
  const assertNamespace = async (namespace: string) => {
    const metadata = await readOwnedConfig();
    const saved = metadata?.nativeHistoryAccountNamespace ?? metadata?.nativeCodexHistory?.accountNamespace;
    if (saved !== undefined && saved !== namespace) throw scopeDenied('Original native account scope changed');
  };
  // Both config texts come from the per-chat read model (memory, invalidated by writers
  // and a folder watcher), so a reuse check costs no filesystem calls.
  const scopeFingerprint = async () => JSON.stringify([
    await readSessionFileTextAsync(configFile),
    await readSessionFileTextAsync(canonicalFile),
    getLocalSessionDeviceId(),
  ]);
  // Taken before the admission proof: the first assertCurrent below reuses that proof
  // instead of running the same principal and namespace checks again, unless a config
  // or the device changed in between.
  let admissionFingerprint: string | undefined = await scopeFingerprint();
  const admitted = await principal();
  await assertNamespace(admitted.namespace);
  // One chat view runs several reads; each re-proved the full scope (~20 filesystem
  // calls). Reuse a proof for five seconds only while both config texts and the
  // device are unchanged. The fingerprint is taken before the proof, so a change
  // during it forces the next call to prove again. Failures are never reused.
  // Config and device changes are caught by the fingerprint on every call; the window only
  // bounds how long directory custody goes unrechecked. Matches the admission reuse.
  const SCOPE_PROOF_REUSE_MS = 30_000;
  let proven: { at: number; fingerprint: string } | undefined;
  const scope: NativeSessionHistoryScope = {
    profileRoot, employeeRoot, sourceSessionId, sessionPath, originalDeviceId, employeeId,
    agentName: String((await readOwnedConfig())?.agentName || 'Assistant'), accountNamespace: admitted.namespace,
    originalCodexHome: path.join(sessionPath, '.codex-home', '.codex'),
    assertCurrent: async () => {
      const fingerprint = await scopeFingerprint();
      if (proven && proven.fingerprint === fingerprint && Date.now() - proven.at < SCOPE_PROOF_REUSE_MS) return;
      proven = undefined;
      const reuseAdmission = admissionFingerprint === fingerprint;
      admissionFingerprint = undefined;
      const current = reuseAdmission ? admitted : await principal();
      if (!reuseAdmission) await assertNamespace(current.namespace);
      if (await pathExistsAsync(scope.originalCodexHome)) await canonicalDirectoryAsync(scope.originalCodexHome);
      if (current.namespace !== admitted.namespace || current.evidence !== admitted.evidence ||
          await canonicalDirectoryAsync(storage.userDataPath) !== profileRoot || getLocalSessionDeviceId() !== originalDeviceId ||
          await canonicalDirectoryAsync(resolveSessionPath(storage, { employeeId, sessionId: sourceSessionId, ensureDirectory: false }, inspectConfig)) !== sessionPath)
        throw scopeDenied('Native history authority changed');
      proven = { at: Date.now(), fingerprint };
    },
  };
  await scope.assertCurrent();
  return Object.freeze(scope);
}

type ColdHistoryOwner = { reader: NativeImportReader; namespace: string; unregister?: () => void };
const readers = new Map<string, ColdHistoryOwner>();
let coldCount = 0;
const coldWaiters: Array<() => void> = [];
/** `turnStart`: the read belongs to a turn that is starting, not to someone looking at a chat. */
type ColdReadOptions = { turnStart?: boolean; onWait?: (ahead: number) => void; onWaited?: (waitedMs: number) => void };
async function acquireColdSlot(options: ColdReadOptions = {}): Promise<() => void> {
  // A starting turn is never rationed: its one short read runs at once, however many
  // chats start together. The limit below applies only to reads that show a chat.
  if (options.turnStart) return () => {};
  if (coldCount >= 2) {
    // Two cold readers bound the processes spawned for chat views. Further views wait
    // their turn: rejecting them failed every chat open on a busy device without saving work.
    const startedAt = Date.now();
    try { options.onWait?.(coldWaiters.length); } catch { /* observation only */ }
    await new Promise<void>(resolve => coldWaiters.push(resolve));
    try { options.onWaited?.(Date.now() - startedAt); } catch { /* observation only */ }
  } else coldCount++;
  let released = false;
  return () => {
    if (released) return; released = true;
    const next = coldWaiters.shift();
    if (next) next(); else coldCount--;
  };
}
async function closeReader(home: string) {
  const entry = readers.get(home);
  if (!entry) return;
  readers.delete(home); entry.unregister?.(); await entry.reader.close();
}
async function closeColdNativeHistoryReaders(): Promise<void> {
  await Promise.all([...readers.keys()].map(closeReader));
}
function nativeHistoryExecutable(): string {
  const command = bindings.resolveNativeCommand();
  if (command.args.length !== 1 || command.args[0] !== 'app-server' || !path.isAbsolute(command.command))
    throw Error('Qualified native history executable unavailable');
  return command.command;
}

/** One bounded, shared cold owner per original home; real turns reclaim it before spawn. */
async function withNativeSessionHistory<T>(scope: NativeSessionHistoryScope, operation: (history: CodexHistory, owner: CodexHistoryOwner) => Promise<T>, read: ColdReadOptions = {}): Promise<T> {
  await scope.assertCurrent();
  // A read that only shows a chat gets its reader before it joins the chat's lane. Parked
  // inside the lane it made that chat's next turn wait behind every other chat's read:
  // with thirty chats messaged at once, turns started up to 49 minutes late.
  let early: (() => void) | undefined;
  if (!read.turnStart) {
    for (;;) {
      await whenCodexHistoryHomeIdle(scope.originalCodexHome);
      if (bindings.hasLiveHistoryOwner(scope.sourceSessionId, scope.employeeId, scope.originalCodexHome)) break;
      early = await acquireColdSlot(read);
      // No await between this test and joining the lane below.
      if (!isCodexHistoryHomeBusy(scope.originalCodexHome)) break;
      early(); early = undefined;
    }
  }
  try { return await withColdCodexHistoryHome(scope.originalCodexHome, async () => {
    await scope.assertCurrent();
    let owner: CodexHistoryOwner;
    let cold: ColdHistoryOwner | undefined;
    let releaseSlot: (() => void) | undefined;
    if (bindings.hasLiveHistoryOwner(scope.sourceSessionId, scope.employeeId, scope.originalCodexHome)) {
      await closeReader(scope.originalCodexHome);
      owner = await bindings.acquireLiveHistoryLease({ sessionId: scope.sourceSessionId, authorize: async () => { await scope.assertCurrent(); return scope; } });
    } else {
      canonicalDirectory(scope.originalCodexHome);
      let entry = readers.get(scope.originalCodexHome);
      if (entry && entry.namespace !== scope.accountNamespace) { await closeReader(scope.originalCodexHome); entry = undefined; }
      if (!entry) {
        releaseSlot = early ?? await acquireColdSlot(read); early = undefined;
        let reader: NativeImportReader;
        try { reader = createNativeImportReader(nativeHistoryExecutable(), scope.foreignProfile
          ? path.join(os.homedir(), '.codex') : scope.originalCodexHome); }
        catch (error) { releaseSlot(); throw error; }
        try { await reader.initialize?.(); await scope.assertCurrent(); }
        catch (error) { try { await reader.close(); } finally { releaseSlot(); } throw error; }
        entry = { reader, namespace: scope.accountNamespace }; readers.set(scope.originalCodexHome, entry);
        entry.unregister = registerColdCodexHistoryCloser(scope.originalCodexHome, () => closeReader(scope.originalCodexHome));
      }
      const original = entry;
      owner = { ...scope, assertCurrent: async () => {
        await scope.assertCurrent();
        if (readers.get(scope.originalCodexHome) !== original) throw Error('Original cold history owner changed');
      }, request: async (method, params) => {
        if (!['thread/list', 'thread/read', 'thread/turns/list', 'thread/items/list', 'thread/timeline/list'].includes(method)) throw Error('Native history lease is readonly');
        await owner.assertCurrent(); const result = await original.reader.request(method, params); await owner.assertCurrent(); return result;
      } };
      cold = entry;
    }
    if (scope.deviceNative) {
      // The app server can use the same shared index as Recent Chats. Enforce
      // the original home also for cold and live RPCs and already saved pointers.
      const admittedOwner = owner;
      owner = { ...admittedOwner, request: async (method, params) => {
        const result = await admittedOwner.request(method, params);
        if (method === 'thread/list' && Array.isArray(result?.data)) return { ...result,
          data: result.data.filter((thread: { path?: string }) => isRolloutInHome(scope.originalCodexHome, thread.path)) };
        if (method === 'thread/read' && !await hasOriginalDeviceRollout(scope.originalCodexHome, result?.thread?.path))
          throw scopeDenied('Original native thread is unavailable in this runtime');
        return result;
      } };
    }
    try {
      const result = await operation(new CodexHistory(owner), owner);
      await owner.assertCurrent(); return result;
    } catch (error) { await closeReader(scope.originalCodexHome); throw error; }
    finally {
      try { if (cold && readers.get(scope.originalCodexHome) === cold) await closeReader(scope.originalCodexHome); }
      finally { releaseSlot?.(); }
    }
  }); } finally { early?.(); }
}

async function persistNativeSessionHistory(storage: FileStorageManager, scope: NativeSessionHistoryScope, binding: CodexHistoryBinding, selected = true): Promise<void> {
  if (scope.foreignProfile) throw scopeDenied('Foreign native history cannot create a local delivery alias');
  await scope.assertCurrent();
  if (selected && scope.deviceNative) throw scopeDenied('Device-native chats are read-only');
  const admitted = validateCodexHistoryBinding(binding, scope);
  const verified = admitted.rolloutPath
    ? {...admitted, rolloutPath: normalizeNativeRolloutPath(admitted.rolloutPath)} : admitted;
  if (!safeId(verified.threadId) || verified.rolloutPath && !verified.rolloutPath.startsWith(scope.originalCodexHome + path.sep))
    throw scopeDenied('Native history binding escaped its original home');
  if (verified.rolloutPath) {
    try {
      const stat = fs.lstatSync(verified.rolloutPath);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 ||
          fs.realpathSync(verified.rolloutPath) !== verified.rolloutPath)
        throw scopeDenied('Original native rollout required');
    } catch (error) {
      // A just-started live native thread can publish its path before the first
      // rollout flush. Only that original process may establish this binding.
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT' ||
          !bindings.hasLiveHistoryOwner(scope.sourceSessionId, scope.employeeId, scope.originalCodexHome)) throw error;
      let parent = path.dirname(verified.rolloutPath);
      while (!fs.existsSync(parent) && path.dirname(parent) !== parent) parent = path.dirname(parent);
      const real = fs.realpathSync(parent);
      if (real !== parent || real !== scope.originalCodexHome && !real.startsWith(scope.originalCodexHome + path.sep))
        throw scopeDenied('Original native rollout parent required');
    }
  }
  const sourceFile = path.join(scope.sessionPath, 'session-config.json');
  const owner = { employeeId: scope.employeeId, deviceId: scope.originalDeviceId, nativeHistoryAccountNamespace: scope.accountNamespace };
  const history = selected
    ? { nativeCodexHistory: verified, ...(scope.nativeExecution ? { nativeHistoryExecutionStarted: true } : {}) }
    : {};
  // Publish the source owner and selected thread together under the existing write fence.
  await ensureSessionConfigFile(sourceFile, { sessionId: scope.sourceSessionId, ...owner, ...history }, current => {
    if (current.employeeId && current.employeeId !== scope.employeeId ||
        current.deviceId && current.deviceId !== scope.originalDeviceId ||
        current.nativeHistoryAccountNamespace && current.nativeHistoryAccountNamespace !== scope.accountNamespace)
      throw scopeDenied('Original native metadata owner changed');
    if (!selected) return owner;
    const previous = current.nativeCodexHistory;
    if (previous && (typeof previous !== 'object' || Array.isArray(previous) ||
        !('threadId' in previous) || previous.threadId !== verified.threadId))
      throw scopeDenied('Another native thread owns this delivery alias');
    return sameBinding(previous, verified) && (!scope.nativeExecution || current.nativeHistoryExecutionStarted === true)
      ? owner : { ...owner, ...history };
  });
  await scope.assertCurrent();
  if (verified.threadId === scope.sourceSessionId) return;
  const sourceMetadata = readConfig(sourceFile)!;
  const pointerFile = storage.getFullFilePath(['sessions', verified.threadId, 'session-config.json']);
  await ensureSessionConfigFile(pointerFile, {
    employeeId: scope.employeeId, deviceId: scope.originalDeviceId, sessionId: verified.threadId,
    nativeHistorySourceSessionId: scope.sourceSessionId, nativeCodexHistory: verified,
    ...(typeof sourceMetadata.taskId === 'string' ? { taskId: sourceMetadata.taskId } : {}),
    ...(typeof sourceMetadata.purpose === 'string' ? { purpose: sourceMetadata.purpose } : {}),
  }, current => {
    if (current.employeeId !== scope.employeeId || current.deviceId !== scope.originalDeviceId ||
        current.nativeHistorySourceSessionId !== scope.sourceSessionId ||
        !current.nativeCodexHistory || typeof current.nativeCodexHistory !== 'object' ||
        (current.nativeCodexHistory as Record<string, unknown>).threadId !== verified.threadId)
      throw Error('Conflicting original native thread metadata');
    return { nativeCodexHistory: verified.rolloutPath || !(current.nativeCodexHistory as Record<string, unknown>).rolloutPath ? verified : current.nativeCodexHistory };
  });
  await scope.assertCurrent();
}

/** One delivery/audit alias owns exactly one native thread. Other forks are
 * readable, but must never inherit that alias's outbox, approvals or live stream. */
function isNativeHistoryDeliveryTarget(scope: NativeSessionHistoryScope, binding: CodexHistoryBinding): boolean {
  return !scope.deviceNative && readConfig(path.join(scope.sessionPath, 'session-config.json'))?.nativeCodexHistory?.threadId === binding.threadId;
}

/** Reuse the original OS-native read grant; an index path alone grants nothing. */
async function foreignDeviceHistory(parent: NativeSessionHistoryScope, profiles: readonly NativeHistoryProfileRoot[],
  threadId: string, raw: unknown): Promise<{ scope: NativeSessionHistoryScope; binding: CodexHistoryBinding } | null> {
  if (!parent.deviceNative || !safeId(threadId) || typeof raw !== 'string') return null;
  for (const profile of profiles) {
    if (profile.profileRoot === parent.profileRoot) continue;
    const rollout = process.platform === 'win32' ? originalWindowsRollout(profile.profileRoot, raw) : raw;
    if (!rollout || !rollout.startsWith(profile.profileRoot + path.sep)) continue;
    await parent.assertCurrent(); await profile.assertCurrent();
    const parts = path.relative(profile.profileRoot, rollout).split(path.sep);
    if (parts.length < 9 || parts[0] !== 'agents' || !safeId(parts[1]) || parts[2] !== 'sessions' ||
        !safeId(parts[3]) || parts[4] !== '.codex-home' || parts[5] !== '.codex' || parts[6] !== 'sessions') return null;
    const originalSessionPath = path.join(profile.profileRoot, ...parts.slice(0, 4));
    const home = path.join(originalSessionPath, '.codex-home', '.codex');
    const configFile = path.join(originalSessionPath, 'session-config.json');
    const owned = async (target: string, file: boolean) => {
      let current = profile.profileRoot;
      for (const part of path.relative(current, target).split(path.sep)) {
        current = path.join(current, part);
        const stat = await fs.promises.lstat(current);
        if (stat.isSymbolicLink() || process.getuid && stat.uid !== process.getuid() ||
            (current === target && file ? !stat.isFile() || stat.nlink !== 1 : !stat.isDirectory()))
          throw scopeDenied('Original OS native history custody changed');
      }
      if (await fs.promises.realpath(target) !== target) throw scopeDenied('Original OS native history path changed');
    };
    await owned(rollout, true); await owned(configFile, true);
    const config = await readConfigAsync(configFile);
    const binding = config?.nativeCodexHistory as CodexHistoryBinding | undefined;
    if (!binding || binding.threadId !== threadId || binding.originalCodexHome !== home ||
        typeof binding.rolloutPath !== 'string' || !sameNativeRollout(home, binding.rolloutPath, rollout) || binding.employeeId !== parts[1] ||
        config?.employeeId !== parts[1] || config?.deviceId !== binding.originalDeviceId ||
        config?.nativeHistoryAccountNamespace !== binding.accountNamespace) return null;
    const original = validateCodexHistoryBinding(binding, binding);
    // The full re-check walks every directory to the rollout and config (~20 calls).
    // Reuse it for five seconds while the config text is unchanged; failures are never reused.
    let provenAt = 0, provenConfig: string | null = null;
    const scope: NativeSessionHistoryScope = {
      profileRoot: profile.profileRoot, employeeRoot: path.join(profile.profileRoot, 'agents', parts[1]),
      sourceSessionId: DEVICE_NATIVE_SOURCE, sessionPath: parent.sessionPath,
      originalDeviceId: original.originalDeviceId, employeeId: original.employeeId,
      agentName: typeof config.agentName === 'string' ? config.agentName : 'Assistant',
      accountNamespace: original.accountNamespace, originalCodexHome: home, deviceNative: true,
      catalogueEmployeeId: parent.employeeId, catalogueDeviceId: parent.originalDeviceId,
      foreignProfile: { environment: profile.environment, sourceSessionId: parts[3] },
      assertCurrent: async () => {
        const configText = await readSessionFileTextAsync(configFile);
        if (configText !== null && configText === provenConfig && Date.now() - provenAt < DEVICE_ADMISSION_REUSE_MS) {
          await parent.assertCurrent(); await profile.assertCurrent();
          return;
        }
        provenAt = 0;
        await parent.assertCurrent(); await profile.assertCurrent();
        await owned(rollout, true); await owned(configFile, true);
        const now = await readConfigAsync(configFile);
        if (now?.employeeId !== original.employeeId || now?.deviceId !== original.originalDeviceId ||
            now?.nativeHistoryAccountNamespace !== original.accountNamespace || !sameBinding(now?.nativeCodexHistory, original))
          throw scopeDenied('Original native source binding changed');
        provenAt = Date.now(); provenConfig = configText;
      },
    };
    await scope.assertCurrent();
    return { scope: Object.freeze(scope), binding: original };
  }
  return null;
}
function foreignHistoryContext(scope: NativeSessionHistoryScope): Record<string, unknown> {
  return scope.foreignProfile ? {
    nativeHistoryForeignProfile: true, nativeHistoryReadOnly: true,
    nativeOriginalProfile: scope.foreignProfile.environment,
    nativeOriginalDeviceId: scope.originalDeviceId, nativeOriginalEmployeeId: scope.employeeId,
    nativeOriginalSourceSessionId: scope.foreignProfile.sourceSessionId,
  } : {};
}
// Every ordinary chat request (no native pointer) looked up foreign device history: an
// index read, profile checks and directory walks. Reuse each lookup's outcome for five
// seconds. A reused scope still re-verifies through assertCurrent before any read.
const foreignLookups = new Map<string, { at: number; result: ReturnType<typeof resolveForeignDeviceHistoryUncached> }>();
function resolveForeignDeviceHistory(storage: FileStorageManager, threadId: string, employeeId?: string) {
  const key = JSON.stringify([storage.userDataPath, threadId, employeeId ?? null]);
  const now = Date.now();
  const reused = foreignLookups.get(key);
  if (reused && now - reused.at < DEVICE_ADMISSION_REUSE_MS) return reused.result;
  const result = resolveForeignDeviceHistoryUncached(storage, threadId, employeeId);
  foreignLookups.set(key, { at: now, result });
  result.catch(() => { if (foreignLookups.get(key)?.result === result) foreignLookups.delete(key); });
  if (foreignLookups.size > 4096) foreignLookups.delete(foreignLookups.keys().next().value!);
  return result;
}
async function resolveForeignDeviceHistoryUncached(storage: FileStorageManager, threadId: string, employeeId?: string) {
  if (!bindings.getNativeHistoryProfileRoots || !fs.existsSync(path.join(os.homedir(), '.codex', 'state_5.sqlite'))) return null;
  const installed = await bindings.getInstalledEmployeeScope(getLocalSessionDeviceId());
  if (!installed || employeeId && employeeId !== installed.employeeId) return null;
  const parent = await admitDeviceNativeHistory(storage, installed.employeeId);
  const profiles = await bindings.getNativeHistoryProfileRoots();
  const reader = createCodexHistoryIndexReader();
  try {
    const row = await reader.request(parent.originalCodexHome, 'thread/read', { threadId },
      profiles.filter(profile => profile.profileRoot !== parent.profileRoot).map(profile => profile.profileRoot));
    return foreignDeviceHistory(parent, profiles, threadId, row?.thread?.path);
  } catch (error) {
    if (error instanceof Error && error.message === 'Original native thread unavailable') return null;
    throw error;
  } finally { await reader.close(); }
}

async function resolveNativeSessionHistory(storage: FileStorageManager, sessionId: string, employeeId?: string,
  options: { readOnly?: boolean } = {}): Promise<{ scope: NativeSessionHistoryScope; binding: CodexHistoryBinding } | null> {
  if (!safeId(sessionId)) return null;
  const pointer = readConfig(storage.getFullFilePath(['sessions', sessionId, 'session-config.json'], { ensureParent: false }));
  if (!pointer?.nativeHistorySourceSessionId) {
    if (pointer) return null;
    const foreign = await resolveForeignDeviceHistory(storage, sessionId, employeeId);
    if (foreign && !options.readOnly) throw scopeDenied('Continue this native chat in its original Aglit profile');
    return foreign;
  }
  if (typeof pointer.employeeId !== 'string' || employeeId && pointer.employeeId !== employeeId ||
      typeof pointer.nativeHistorySourceSessionId !== 'string') throw Error('Native thread employee scope denied');
  // A transcript read uses the original catalogue authority. Preparing a
  // delivery owner opens the thread twice and can conflict with an existing
  // Aglit session or queue behind unrelated reads on the same Codex home.
  const scope = pointer.nativeHistorySourceSessionId === DEVICE_NATIVE_SOURCE && deviceNativeResumeSupported && !options.readOnly
    ? await admitDeviceNativeExecution(storage, pointer.employeeId, sessionId)
    : await admitNativeSessionHistory(storage, pointer.employeeId, pointer.nativeHistorySourceSessionId);
  const binding = validateCodexHistoryBinding(pointer.nativeCodexHistory, scope);
  if (binding.threadId !== sessionId || (scope.deviceNative && pointer.deviceId !== scope.originalDeviceId))
    throw Error('Native thread identity changed');
  return { scope, binding };
}

/** Presentation state follows the admitted native thread, not its delivery/audit alias. */
async function resolveNativeChatPresentationScope(storage: FileStorageManager, employeeId: string, sessionId: string): Promise<{ sessionId: string; legacySessionId?: string }> {
  if (!safeId(employeeId) || !safeId(sessionId)) throw Error('Invalid chat presentation scope');
  const pointer = await resolveNativeSessionHistory(storage, sessionId, employeeId);
  if (pointer) return { sessionId: pointer.binding.threadId, legacySessionId: isNativeHistoryDeliveryTarget(pointer.scope, pointer.binding) ? pointer.scope.sourceSessionId : undefined };
  const config = readConfig(path.join(resolveSessionPath(storage, { employeeId, sessionId }), 'session-config.json'));
  if (!config?.nativeCodexHistory) return { sessionId };
  const scope = await admitNativeSessionHistory(storage, employeeId, sessionId);
  const binding = validateCodexHistoryBinding(config.nativeCodexHistory, scope);
  await scope.assertCurrent();
  return { sessionId: binding.threadId, legacySessionId: sessionId };
}

const nativeThreadBinding = (scope: NativeSessionHistoryScope, id: string, rolloutPath?: string): CodexHistoryBinding => ({
  version: 1, originalDeviceId: scope.originalDeviceId, employeeId: scope.employeeId,
  accountNamespace: scope.accountNamespace, threadId: id, originalCodexHome: scope.originalCodexHome,
  ...(rolloutPath ? { rolloutPath: normalizeNativeRolloutPath(rolloutPath) } : {}),
});

async function readNativeThreadBinding(scope: NativeSessionHistoryScope, threadId: string): Promise<CodexHistoryBinding> {
  return withNativeSessionHistory(scope, async (_history, owner) => {
    const result = await owner.request('thread/read', { threadId, includeTurns: false });
    if (result?.thread?.id !== threadId) throw Error('Native thread identity changed');
    return nativeThreadBinding(scope, threadId, typeof result.thread.path === 'string' ? result.thread.path : undefined);
  });
}

// One original-owner import pass at a time. Imported native threads become the
// continuation authority; later inventory must never rewrite their history.
const externalImports = new Map<string, { checkedAt: number; retryAfter: Map<string, number>; pending?: Promise<void> }>();
async function importExternalProviderHistories(storage: FileStorageManager, employeeId: string): Promise<void> {
  const installed = await bindings.getInstalledEmployeeScope(getLocalSessionDeviceId());
  if (installed?.employeeId !== employeeId) return;
  const profileRoot = await canonicalDirectoryAsync(storage.userDataPath);
  if (profileRoot !== await fs.promises.realpath(bindings.getUserDataPath())) throw scopeDenied('Original runtime profile required');
  const originalDeviceId = getLocalSessionDeviceId();
  const admitted = await nativeHistoryOwner(storage, employeeId, profileRoot, originalDeviceId);
  const key = JSON.stringify([profileRoot, employeeId, originalDeviceId, admitted.namespace]);
  const previous = externalImports.get(key);
  if (previous?.pending) return previous.pending;
  if (previous && Date.now() - previous.checkedAt < 60000) return;
  const pass = { checkedAt: Date.now(), retryAfter: previous?.retryAfter ?? new Map<string, number>(), pending: undefined as Promise<void> | undefined };
  externalImports.set(key, pass);
  pass.pending = (async () => {
    const userHome = await canonicalDirectoryAsync(os.homedir());
    const excludeKeys = new Set([...pass.retryAfter].filter(([, after]) => after > Date.now()).map(([id]) => id));
    const { candidates } = await discoverExternalProviderHistory(userHome, { excludeKeys });
    // Give each installed provider a turn before consuming one provider's backlog.
    const ordinals = new Map<string, number>();
    const ordered = candidates.map(candidate => {
      const ordinal = ordinals.get(candidate.provider) ?? 0;
      ordinals.set(candidate.provider, ordinal + 1);
      return { candidate, ordinal };
    }).sort((a, b) => a.ordinal - b.ordinal);
    let attempts = 0;
    for (const { candidate } of ordered) {
      if (attempts >= 4) break;
      const current = await nativeHistoryOwner(storage, employeeId, profileRoot, originalDeviceId);
      if (current.namespace !== admitted.namespace || current.evidence !== admitted.evidence ||
          getLocalSessionDeviceId() !== originalDeviceId) throw scopeDenied('Native import owner changed');
      const sourceSessionId = 'external-' + digest(key + ':' + candidate.key).slice(0, 48);
      const sessionPath = storage.getFullFilePath(['agents', employeeId, 'sessions', sourceSessionId]);
      // Leave room for ordinary chats within the catalogue's bounded home inventory.
      const homes = await fs.promises.readdir(path.dirname(sessionPath)).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return [] as string[]; throw error;
      });
      if (!homes.includes(sourceSessionId) && homes.length >= 500) break;
      await fs.promises.mkdir(sessionPath, { recursive: true, mode: 0o700 });
      await canonicalDirectoryAsync(sessionPath);
      const configFile = path.join(sessionPath, 'session-config.json');
      const provenance = { provider: candidate.provider, sourcePath: candidate.sourcePath, key: candidate.key };
      const prior = await readConfigAsync(configFile);
      if (prior && (prior.employeeId !== employeeId || prior.deviceId !== originalDeviceId ||
          JSON.stringify(prior.externalProviderImport) !== JSON.stringify(provenance)))
        throw scopeDenied('External import identity changed');
      // Resume/continuation is exclusively native after the first successful import.
      if (prior?.nativeCodexHistory) { pass.retryAfter.set(candidate.key, Infinity); continue; }
      const snapshotRoot = path.join(sessionPath, 'external-history');
      let snapshotFiles = candidate.files;
      if (candidate.provider === 'gemini') {
        const savedSnapshot = path.join(snapshotRoot, 'transcript.jsonl');
        if (prior && await pathExistsAsync(savedSnapshot)) {
          snapshotFiles = {};
        } else {
          try {
            snapshotFiles = { 'transcript.jsonl': geminiToClaude(candidate.files['transcript.json'], candidate.key) };
          } catch {
            pass.retryAfter.set(candidate.key, Date.now() + 5 * 60000);
            continue;
          }
        }
      }
      attempts++;
      pass.retryAfter.set(candidate.key, Date.now() + 5 * 60000);
      const createdAt = candidate.startedAt;
      await ensureSessionConfigFile(configFile, {
        sessionId: sourceSessionId, employeeId, deviceId: originalDeviceId,
        createdAt, agentName: 'Assistant', externalProviderImport: provenance,
        nativeHistoryAccountNamespace: admitted.namespace,
      }, () => ({}));
      const scope = await admitNativeSessionHistory(storage, employeeId, sourceSessionId);
      await fs.promises.mkdir(snapshotRoot, { recursive: true, mode: 0o700 });
      await canonicalDirectoryAsync(snapshotRoot);
      for (const [name, bytes] of Object.entries(snapshotFiles)) {
        const file = path.join(snapshotRoot, name);
        try { await fs.promises.writeFile(file, bytes, { flag: 'wx', mode: 0o600 }); }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
      }
      const sourcePath = candidate.sourceFormat === 'grok' ? snapshotRoot : path.join(snapshotRoot, 'transcript.jsonl');
      const parts = await Promise.all((candidate.sourceFormat === 'grok' ? ['summary.json', 'updates.jsonl'] : ['transcript.jsonl'])
        .map(name => fs.promises.readFile(path.join(snapshotRoot, name))));
      const plan = { kind: 'aglit-offline-codex-import-plan-v1', owner: {
        deviceId: scope.originalDeviceId, employeeId, accountNamespace: scope.accountNamespace,
        profileRoot: scope.profileRoot, employeeRoot: scope.employeeRoot,
      }, entries: [{ sourcePath, sourceFormat: candidate.sourceFormat,
        sourceSha256: digest(candidate.sourceFormat === 'grok' ? Buffer.concat([parts[0], Buffer.from([0]), parts[1]]) : parts[0]),
        targetHome: scope.originalCodexHome, cwd: scope.employeeRoot, startedAt: createdAt,
      }] };
      const planPath = path.join(sessionPath, 'native-history-import-plan.json');
      await fenceToolUseWrite(planPath, () => replaceJsonFileDurably(planPath, JSON.stringify(plan)));
      try {
        const pythonHome = bindings.getBundledPythonHomePath();
        const python = bindings.getHistoryPythonExecutable?.() ?? (pythonHome
          ? path.join(pythonHome, process.platform === 'win32' ? 'python.exe' : 'bin/python3.11') : undefined);
        if (!python) throw Error('Qualified history converter is unavailable');
        const converterRoot = bindings.getHistoryConverterRoot();
        await withColdCodexHistoryHome(scope.originalCodexHome, async () => {
          await scope.assertCurrent();
          if (bindings.hasLiveHistoryOwner(sourceSessionId, employeeId, scope.originalCodexHome))
            throw Error('Original native chat is already active');
          await closeReader(scope.originalCodexHome);
          const result = await installOwnerPlan({
            planPath, python,
            codex: nativeHistoryExecutable(), converterPath: path.join(converterRoot, 'import-provider-codex.py'),
            upstream: path.join(converterRoot, 'upstream'),
            authorize: async () => { await scope.assertCurrent(); return { ...plan.owner, admittedTargetHomes: [scope.originalCodexHome] }; },
          });
          const receipt = typeof result.entries[0]?.receiptPath === 'string' ? readConfig(result.entries[0].receiptPath) : null;
          if (!receipt?.nativeBindingVerified) throw Error('Native import binding was not verified');
          await persistNativeSessionHistory(storage, scope, validateCodexHistoryBinding(receipt.binding, scope));
        });
        await patchSessionConfigFile(configFile, () => ({ externalProviderImportFailure: null }));
        pass.retryAfter.set(candidate.key, Infinity);
      } catch (error) {
        // Keep the bounded failure on its private source record so an unavailable
        // converter is diagnosable without exposing transcript content in the catalogue.
        await patchSessionConfigFile(configFile, () => ({ externalProviderImportFailure: {
          at: new Date().toISOString(), reason: error instanceof Error ? error.message.slice(0, 2048) : 'Unknown failure',
        } }));
        // One incompatible source must not hide other providers or native chats.
        // Retain its exact snapshot/plan for a same-owner retry; never delete a rollout.
        await scope.assertCurrent();
      }
    }
  })().finally(() => { pass.pending = undefined; });
  return pass.pending;
}

/** Bounded discovery inside one already admitted legacy chat, never a provider's personal home. */
function legacyGrokSession(scope: NativeSessionHistoryScope): string | null {
  const root = path.join(scope.sessionPath, '.grok-home', 'sessions');
  if (!fs.existsSync(root)) return null;
  canonicalDirectory(root);
  const entries = (directory: string) => {
    const handle = fs.opendirSync(directory), result: fs.Dirent[] = [];
    try {
      for (let entry; (entry = handle.readSync());) {
        if (result.length >= 64) throw Error('Legacy native session discovery exceeds its bound');
        if (entry.isSymbolicLink()) throw Error('Symlinked legacy native history');
        result.push(entry);
      }
    } finally { handle.closeSync(); }
    return result;
  };
  const matches: string[] = [];
  for (const workspace of entries(root)) {
    if (!workspace.isDirectory()) continue;
    const directory = canonicalDirectory(path.join(root, workspace.name));
    for (const entry of entries(directory)) {
      if (!entry.isDirectory() || !/^[0-9a-f-]{36}$/i.test(entry.name)) continue;
      const source = canonicalDirectory(path.join(directory, entry.name));
      if (fs.existsSync(path.join(source, 'summary.json')) && fs.existsSync(path.join(source, 'updates.jsonl'))) matches.push(source);
      if (matches.length > 1) throw Error('Choose the original native thread before importing this legacy chat');
    }
  }
  return matches[0] ?? null;
}

async function importLegacyGrok(storage: FileStorageManager, scope: NativeSessionHistoryScope): Promise<CodexHistoryBinding | null> {
  const source = legacyGrokSession(scope);
  if (!source) return null;
  await scope.assertCurrent();
  const parts = ['summary.json', 'updates.jsonl'].map(name => {
    const file = path.join(source, name), stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 128 * 1024 * 1024) throw Error('Bounded original native source required');
    return fs.readFileSync(file);
  });
  const summary = JSON.parse(parts[0].toString('utf8'));
  if (summary.info?.id !== path.basename(source)) throw Error('Legacy native source identity changed');
  const pythonHome = bindings.getBundledPythonHomePath();
  if (!pythonHome) throw Error('Bundled history converter is unavailable');
  const python = path.join(pythonHome, process.platform === 'win32' ? 'python.exe' : 'bin/python3.11');
  const config = readConfig(path.join(scope.sessionPath, 'session-config.json'))!;
  const plan = { kind: 'aglit-offline-codex-import-plan-v1', owner: {
    deviceId: scope.originalDeviceId, employeeId: scope.employeeId, accountNamespace: scope.accountNamespace,
    profileRoot: scope.profileRoot, employeeRoot: scope.employeeRoot,
  }, entries: [{ sourcePath: source, sourceFormat: 'grok', sourceSha256: digest(Buffer.concat([parts[0], Buffer.from([0]), parts[1]])),
    targetHome: scope.originalCodexHome, cwd: scope.employeeRoot,
    startedAt: typeof summary.created_at === 'string' ? summary.created_at : config.createdAt,
  }] };
  // The plan is emitted only by this admitted original owner, not accepted from HTTP.
  const planPath = path.join(scope.sessionPath, 'native-history-import-plan.json');
  const priorPlan = readConfig(planPath);
  if (priorPlan && JSON.stringify(priorPlan.owner) !== JSON.stringify(plan.owner)) throw Error('Native import owner changed');
  await fenceToolUseWrite(planPath, () => replaceJsonFileDurably(planPath, JSON.stringify(plan, null, 2)));
  return withColdCodexHistoryHome(scope.originalCodexHome, async () => {
    await scope.assertCurrent();
    if (bindings.hasLiveHistoryOwner(scope.sourceSessionId, scope.employeeId, scope.originalCodexHome)) throw Error('Original native chat is already active');
    await closeReader(scope.originalCodexHome);
    const converterRoot = bindings.getHistoryConverterRoot();
    const result = await installOwnerPlan({ planPath, python, codex: nativeHistoryExecutable(),
      converterPath: path.join(converterRoot, 'import-provider-codex.py'),
      upstream: path.join(converterRoot, 'upstream'),
      authorize: async () => { await scope.assertCurrent(); return { ...plan.owner, admittedTargetHomes: [scope.originalCodexHome] }; },
    });
    const threadId = result.entries[0]?.threadId;
    if (typeof threadId !== 'string') throw Error('Native import did not return its original thread binding');
    const receipt = typeof result.entries[0]?.receiptPath === 'string' ? readConfig(result.entries[0].receiptPath) : null;
    if (!receipt?.nativeBindingVerified) throw Error('Native import binding was not verified');
    const binding = validateCodexHistoryBinding(receipt.binding, scope);
    await persistNativeSessionHistory(storage, scope, binding);
    return binding;
  });
}

/** Read the provider from the original admitted thread, never saved labels or request claims.
 * Reuse the live read-only history lease; one read returns both binding and provider. */
async function prepareNativeResume(scope: NativeSessionHistoryScope, threadId: string,
  binding?: CodexHistoryBinding, read: ColdReadOptions = {}): Promise<{ scope: NativeSessionHistoryScope; binding: CodexHistoryBinding }> {
  if (scope.nativeExecution && scope.nativeModelProvider && binding) return { scope, binding };
  return withNativeSessionHistory(scope, async (_history, owner) => {
    const result = await owner.request('thread/read', { threadId, includeTurns: false });
    if (result?.thread?.id !== threadId || typeof result.thread.modelProvider !== 'string' ||
        !/^[A-Za-z0-9_-]{1,64}$/.test(result.thread.modelProvider))
      throw scopeDenied('Original native model provider required');
    if (binding) assertBoundNativeRollout(binding, result.thread.path);
    return { scope: Object.freeze({ ...scope, nativeModelProvider: result.thread.modelProvider }),
      binding: binding ?? nativeThreadBinding(scope, threadId, typeof result.thread.path === 'string' ? result.thread.path : undefined) };
  }, read);
}

function assertBoundNativeRollout(binding: CodexHistoryBinding, rolloutPath: unknown): void {
  if (binding.rolloutPath && (typeof rolloutPath !== 'string' ||
      !sameNativeRollout(binding.originalCodexHome, rolloutPath, binding.rolloutPath)))
    throw scopeDenied('Original native rollout changed');
}

/** The existing dispatch path calls this before choosing resume/start. */
async function prepareNativeSessionHistory(storage: FileStorageManager, employeeId: string, sessionId: string, selectedThreadId?: string | null, read: ColdReadOptions = {}, purpose: 'resume' | 'display' = 'resume'): Promise<{ scope: NativeSessionHistoryScope; binding: CodexHistoryBinding | null }> {
  const scope = await admitNativeSessionHistory(storage, employeeId, sessionId);
  if (scope.deviceNative) throw scopeDenied('Device-native chats are read-only');
  const config = readConfig(path.join(scope.sessionPath, 'session-config.json'))!;
  if (selectedThreadId) {
    const pointer = await resolveNativeSessionHistory(storage, selectedThreadId, employeeId);
    if (pointer) {
      if (pointer.scope.sourceSessionId !== sessionId) throw Error('Native resume thread has not been admitted');
      if (!isNativeHistoryDeliveryTarget(scope, pointer.binding))
        throw scopeDenied('This native fork is read-only because another thread owns its delivery alias');
      return prepareNativeResume(scope, pointer.binding.threadId, pointer.binding, read);
    }
    const prepared = await prepareNativeResume(scope, selectedThreadId, undefined, read);
    await persistNativeSessionHistory(storage, prepared.scope, prepared.binding);
    return prepared;
  }
  if (config.nativeCodexHistory) {
    const binding = validateCodexHistoryBinding(config.nativeCodexHistory, scope);
    if (purpose === 'display') return { scope, binding };
    return prepareNativeResume(scope, binding.threadId, binding, read);
  }
  if (fs.existsSync(path.join(scope.originalCodexHome, 'sessions')) || fs.existsSync(path.join(scope.originalCodexHome, 'state_5.sqlite'))) {
    const result = await withNativeSessionHistory(scope, history => history.list({ limit: 50 }), read);
    if (result.summaries.length > 1 || result.hasMore) throw Error('Select the original native thread in Recent Chats before continuing');
    const threadId = result.summaries[0]?.id;
    if (typeof threadId === 'string') {
      const prepared = await prepareNativeResume(scope, threadId, undefined, read);
      await persistNativeSessionHistory(storage, prepared.scope, prepared.binding);
      return prepared;
    }
  }
  const imported = await importLegacyGrok(storage, scope);
  return imported ? prepareNativeResume(scope, imported.threadId, imported) : { scope, binding: null };
}

/** Native Codex is the catalogue. Session metadata only admits the original
 * homes and enriches labels; absence from Aglit's transcript cache never filters
 * a native thread. Each employee endpoint is already independently authorized. */
async function withLinkedTaskPresentation(conversation: any): Promise<any> {
  const taskId = conversation.taskId || conversation.sessionContext?.taskId;
  if (typeof taskId !== 'string' || !taskId.trim() || !bindings.getTaskPresentation) return conversation;
  const task = await bindings.getTaskPresentation(taskId).catch(() => undefined);
  const title = task?.title?.trim();
  const ticketId = task?.ticketId?.trim();
  if (!title && !ticketId) return conversation;
  return { ...conversation, ...(title ? { title } : {}), sessionContext: { ...conversation.sessionContext,
    ...(title ? { taskTitle: title, titleSource: 'explicit' } : {}), ...(ticketId ? { ticketId } : {}) } };
}

// Reuse unchanged directory membership, then recheck each known session's
// current metadata and home availability before reading its catalogue.
const catalogueInventories = new Map<string, { revision: string; sources: string[] }>();
const readIndexedCataloguePage = createCodexHistoryListProjection();

async function catalogueDirectoryRevision(root: string): Promise<string | null> {
  try {
    const stat = await fs.promises.lstat(root, { bigint: true });
    if (!stat.isDirectory() || await fs.promises.realpath(root) !== root) return null;
    return [stat.dev, stat.ino, stat.mtimeNs, stat.ctimeNs].join(':');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

async function readCatalogueDirectory(root: string): Promise<string[]> {
  const revision = await catalogueDirectoryRevision(root);
  const previous = catalogueInventories.get(root);
  if (revision && previous?.revision === revision) return previous.sources;
  catalogueInventories.delete(root);
  let entries: fs.Dirent[];
  try { entries = await fs.promises.readdir(root, { withFileTypes: true }); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error; }
  // Directory count is not the history read budget. The caller batches home
  // discovery and limits how many history records a request can read.
  const sources = entries.filter(entry => entry.isDirectory() && !entry.isSymbolicLink() && safeId(entry.name))
    .map(entry => entry.name);
  if (revision && revision === await catalogueDirectoryRevision(root)) {
    catalogueInventories.set(root, { revision, sources });
    if (catalogueInventories.size > 4) catalogueInventories.delete(catalogueInventories.keys().next().value!);
  }
  return sources;
}

async function listNativeEmployeeConversations(storage: FileStorageManager, employeeId: string,
  options: { limit: number; offset: number; before?: { activity: number; id: string }; signal?: AbortSignal; searchTerm?: string; allowPartial?: boolean; canReadSession?: (sessionId: string, employeeId: string) => boolean }): Promise<{ conversations: any[]; totalCount: number; totalCountExact: boolean; hasMore: boolean; partial: boolean; lastScanTime: Date }> {
  if (!safeId(employeeId) || !Number.isInteger(options.offset) || options.offset < 0 ||
      !Number.isInteger(options.limit) || options.limit < 1 || options.limit > 100)
    throw Error('Invalid native recent chat page');
  // Discovery uses only the native installation's own employee and OS-user homes.
  // Preserve existing native history availability when a provider is unavailable.
  void importExternalProviderHistories(storage, employeeId).catch(error => {
    console.warn('[NativeHistory] External discovery failed:', error instanceof Error ? error.message : 'Unknown failure');
  });
  options.signal?.throwIfAborted();
  const root = storage.getFullFilePath(['agents', employeeId, 'sessions'], { ensureParent: false });
  const sourceNames: string[] = [];
  const sourceCandidates = await readCatalogueDirectory(root);
  const discoveryBatchSize = 8;
  for (let offset = 0; offset < sourceCandidates.length; offset += discoveryBatchSize) {
    options.signal?.throwIfAborted();
    const candidates = sourceCandidates.slice(offset, offset + discoveryBatchSize);
    const admitted = await Promise.all(candidates.map(async sourceName => {
      const sessionDirectory = path.join(root, sourceName);
      const config = await readConfigAsync(path.join(sessionDirectory, 'session-config.json'), options.signal);
      if (config?.nativeHistoryExecutionSourceSessionId === DEVICE_NATIVE_SOURCE) return null;
      const nativeHome = path.join(sessionDirectory, '.codex-home', '.codex');
      const hasHistory = await pathExistsAsync(path.join(nativeHome, 'sessions')) ||
        await pathExistsAsync(path.join(nativeHome, 'state_5.sqlite'));
      return hasHistory ? sourceName : null;
    }));
    for (const source of admitted) if (source) sourceNames.push(source);
  }
  // Also include the Codex app's own original device home. No recursive search,
  // host substitution, transcript copy, or request-selected filesystem path.
  const deviceHome = path.join(os.homedir(), '.codex');
  const sourceInstalled = bindings.isSourceRuntime()
    ? await bindings.getInstalledEmployeeScope(getLocalSessionDeviceId()) : null;
  if ((!bindings.isSourceRuntime() || sourceInstalled?.employeeId === employeeId) &&
      (fs.existsSync(path.join(deviceHome, 'sessions')) || fs.existsSync(path.join(deviceHome, 'state_5.sqlite'))))
    sourceNames.push(DEVICE_NATIVE_SOURCE);
  const output: any[][] = new Array(sourceNames.length);
  const pageBindings = new Map<string, { scope: NativeSessionHistoryScope; binding: CodexHistoryBinding; select: boolean }>();
  const failures: unknown[] = [];
  let next = 0, nativeHasMore = false;
  const desired = options.offset + options.limit;
  const searchTerm = options.searchTerm?.trim();
  const exactTask = searchTerm && /^[a-z][a-z0-9]*-[1-9][0-9]*$/i.test(searchTerm)
    ? await bindings.findTaskByTicketId?.(searchTerm).catch(() => undefined)
    : undefined;
  const exactTaskId = searchTerm && isExactConversationTicketMatch(searchTerm, exactTask?.ticketId)
    ? exactTask?.taskId
    : undefined;
  // Indexed homes can seek directly to the shared page boundary. A live or
  // legacy Codex owner still paginates with its own opaque cursors.
  const before = options.before;
  const indexCursor = before && Buffer.from(JSON.stringify([Math.ceil(before.activity / 1000),
    before.activity % 1000 === 0 ? before.id : ''])).toString('base64url');
  const indexReader = createCodexHistoryIndexReader(options.signal);
  const profiles = await bindings.getNativeHistoryProfileRoots?.() ?? [];
  const foreignBindings = new Map<string, { scope: NativeSessionHistoryScope; binding: CodexHistoryBinding }>();
  const readCatalogue = async <T>(scope: NativeSessionHistoryScope,
    operation: (history: CodexHistory, readSelectedThread: (id: string) => ReturnType<CodexHistoryOwner['request']>, cursor?: string) => Promise<T>): Promise<T> => {
    await scope.assertCurrent();
    const readThread = (owner: CodexHistoryOwner, threadId: string) =>
      owner.request('thread/read', { threadId, includeTurns: false });
    const live = !scope.deviceNative && bindings.hasLiveHistoryOwner(scope.sourceSessionId, scope.employeeId, scope.originalCodexHome);
    // A completed shared-index turn may leave an older copy of the selected
    // thread in its private home. Use the writer's catalogue after exit too.
    const sharedHome = path.join(os.homedir(), '.codex');
    const sharedCold = !live && !scope.nativeExecution && !scope.deviceNative &&
      await fs.promises.readlink(path.join(scope.originalCodexHome, 'thread-writer-locks')).catch(() => null) ===
        path.join(sharedHome, 'thread-writer-locks');
    if (live || sharedCold) {
      // A live chat writes its rows to the shared device index (or its own, for
      // native execution). Read them there with one scoped query. Listing through
      // the live app server resumes every rollout in the shared index to filter
      // it, which kept each chat worker busy on every Recent Chats refresh.
      const liveIndexHome = scope.nativeExecution ? scope.originalCodexHome : sharedHome;
      const projectionScope = [scope.profileRoot, scope.originalDeviceId, scope.employeeId, scope.accountNamespace];
      const indexed: CodexHistoryOwner = { ...scope, request: (method, input) =>
        readIndexedCataloguePage(projectionScope, scope.originalCodexHome, method, input,
          () => indexReader.request(scope.originalCodexHome, method, input, undefined, liveIndexHome),
          options.signal, liveIndexHome) };
      const probe = await indexed.request('thread/list', { limit: 1, sortKey: 'updated_at', sortDirection: 'desc', archived: false })
        .catch(() => null) as { data?: unknown[] } | null;
      await scope.assertCurrent();
      // Preserve private-only forks from before shared writer coordination.
      // A singleton private home can switch when its original row is present
      // in the scoped writer index. The writer controls its current archive state.
      let useWriter = Boolean(probe?.data?.length);
      if (sharedCold && useWriter) {
        const firstPage = { limit: 2, sortKey: 'updated_at', sortDirection: 'desc', archived: false };
        const privatePage = await readIndexedCataloguePage(projectionScope, scope.originalCodexHome, 'thread/list', firstPage,
          () => indexReader.request(scope.originalCodexHome, 'thread/list', firstPage), options.signal)
          .catch(() => null) as { data?: { id: string }[]; nextCursor?: string } | null;
        const only = privatePage?.data?.length === 1 && !privatePage.nextCursor ? privatePage.data[0] : undefined;
        useWriter = privatePage?.data?.length === 0 || Boolean(only &&
          (await readThread(indexed, only.id).catch(() => null))?.thread?.id === only.id);
        await scope.assertCurrent();
      }
      if (useWriter) return operation(new CodexHistory(indexed), async id => {
        await scope.assertCurrent();
        const result = await readThread(indexed, id);
        await scope.assertCurrent();
        return result;
      }, indexCursor);
    }
    // Legacy homes without a native index still use the qualified import reader.
    // Indexed homes need no app-server startup, resume or writer lease to list.
    if (live || !await pathExistsAsync(path.join(scope.originalCodexHome, 'state_5.sqlite')))
      return withNativeSessionHistory(scope, (history, owner) => operation(history, id => readThread(owner, id)));
    const projectionScope = [scope.profileRoot, scope.originalDeviceId, scope.employeeId, scope.accountNamespace];
    const owner: CodexHistoryOwner = { ...scope, request: (method, input) => {
      const load = () => indexReader.request(scope.originalCodexHome, method, input, scope.deviceNative
        ? profiles.filter(profile => profile.profileRoot !== scope.profileRoot).map(profile => profile.profileRoot) : undefined);
      return scope.deviceNative ? load()
        : readIndexedCataloguePage(projectionScope, scope.originalCodexHome, method, input, load, options.signal);
    } };
    // CodexHistory checks the current owner immediately before and after each indexed
    // request. The direct single-thread lookup below needs the same checks explicitly.
    return operation(new CodexHistory(owner), async id => {
      await scope.assertCurrent();
      const result = await readThread(owner, id);
      await scope.assertCurrent();
      return result;
    }, indexCursor);
  };
  const workers = await Promise.allSettled(Array.from({ length: Math.min(2, sourceNames.length) }, async () => {
    while (next < sourceNames.length) {
      options.signal?.throwIfAborted();
      const index = next++;
      try {
        const admitted = await admitNativeSessionHistory(storage, employeeId, sourceNames[index], options.signal);
        const scope: NativeSessionHistoryScope = { ...admitted, assertCurrent: async () => {
          options.signal?.throwIfAborted(); await admitted.assertCurrent(); options.signal?.throwIfAborted();
        } };
        // Presentation fields of an already admitted chat; served from the per-chat read model.
        const metadataText = await readSessionFileTextAsync(path.join(scope.sessionPath, 'session-config.json'));
        options.signal?.throwIfAborted();
        const metadata: Record<string, any> = metadataText === null ? {} : readConfigValue(metadataText);
        // The importer's native index can see the rollout before conversion is verified.
        // Only the importer may establish the first binding for an external source.
        if (metadata.externalProviderImport && !metadata.nativeCodexHistory) continue;
        const ticketId = !scope.deviceNative && exactTaskId && metadata.taskId === exactTaskId
          ? exactTask?.ticketId
          : readConversationTicketId(metadata);
        const matchesTask = !scope.deviceNative && searchTerm &&
          (isExactConversationTicketMatch(searchTerm, metadata.taskId) ||
            isExactConversationTicketMatch(searchTerm, ticketId));
        const moved = typeof metadata.taskId === 'string' && bindings.isReassignedSourceChat?.(
          storage, metadata.taskId, { sessionId: scope.sourceSessionId,
            employeeId: scope.employeeId, deviceId: scope.originalDeviceId }
        );
        output[index] = await readCatalogue(scope, async (history, readSelectedThread, cursor) => {
          let selectedBinding: CodexHistoryBinding | undefined;
          const { summaries, exhausted } = await history.listAdmitted({
            count: desired, searchTerm: matchesTask ? undefined : options.searchTerm, cursor,
            onPage: () => options.signal?.throwIfAborted(),
            admit: async (summary, rolloutPath) => {
              if (typeof summary.id !== 'string' || !safeId(summary.id)) throw Error('Native chat identity is unavailable');
              if (before && !cursor) {
                const activity = Date.parse(summary.lastActivity);
                if (activity > before.activity || (activity === before.activity && summary.id >= before.id)) return false;
              }
              if (scope.deviceNative && !await hasOriginalDeviceRollout(scope.originalCodexHome, rolloutPath)) {
                const foreign = await foreignDeviceHistory(scope, profiles, summary.id, rolloutPath);
                if (!foreign) return false;
                foreignBindings.set(summary.id, foreign);
              }
              if (moved && metadata.nativeCodexHistory?.threadId === summary.id) return false;
              // Served from the per-chat read model: every catalogue page read each thread's
              // pointer through six filesystem calls.
              const pointerText = await readSessionFileTextAsync(
                storage.getFullFilePath(['sessions', summary.id, 'session-config.json'], { ensureParent: false })
              );
              options.signal?.throwIfAborted();
              const pointer: Record<string, any> | null = pointerText === null ? null : readConfigValue(pointerText);
              // A global native thread can already belong to a retained employee.
              // Exclude that foreign binding; never overwrite it or fail every chat.
              if (pointer && (pointer.employeeId !== scope.employeeId || pointer.deviceId !== scope.originalDeviceId ||
                  pointer.nativeHistorySourceSessionId !== scope.sourceSessionId || pointer.nativeCodexHistory?.threadId !== summary.id)) return false;
              return !options.canReadSession || options.canReadSession(summary.id, employeeId);
            },
          });
          if (!exhausted) nativeHasMore = true;
          // A sole native thread is unambiguous; never choose the latest of forks.
          if (!before && !options.searchTerm && !scope.deviceNative && !metadata.nativeCodexHistory && exhausted && summaries.length === 1) {
            const result = await readSelectedThread(summaries[0].id);
            if (result?.thread?.id !== summaries[0].id) throw Error('Native chat identity changed');
            const binding = nativeThreadBinding(scope, summaries[0].id, result.thread.path);
            selectedBinding = binding;
            metadata.nativeCodexHistory = binding;
          }
          for (const summary of summaries) {
            const foreign = foreignBindings.get(summary.id);
            pageBindings.set(summary.id, foreign ? { ...foreign, select: false } : { scope,
              binding: selectedBinding?.threadId === summary.id ? selectedBinding : nativeThreadBinding(scope, summary.id),
              select: selectedBinding?.threadId === summary.id });
            if (foreign) summary.agentName = foreign.scope.agentName;
            // The project chat name belongs to its bound thread, not other forks in the same home.
            const selected = metadata.nativeCodexHistory?.threadId === summary.id;
            const savedTitle = selected && !scope.deviceNative && !foreign && metadata.titleSource === 'user' &&
              typeof metadata.title === 'string' ? metadata.title.trim() : '';
            if (savedTitle) summary.title = savedTitle;
            summary.sessionContext = { ...summary.sessionContext, nativeHistory: true,
              ...(savedTitle ? { titleSource: 'explicit' } : {}),
              nativeSourceSessionId: scope.sourceSessionId,
              ...(metadata.externalProviderImport ? { importedFromProvider: metadata.externalProviderImport.provider } : {}),
              nativeSelected: selected,
              // Only the bound thread inherited the task. A return trip creates a
              // new session even on the same device. Do not expose the other owners.
              ...(selected && metadata.taskId && Array.isArray(metadata.taskReassignmentHistory) &&
                metadata.taskReassignmentHistory.at(-1)?.destination?.sessionId === scope.sourceSessionId
                ? { taskHandoffDepth: metadata.taskReassignmentHistory.length } : {}),
              nativeHistoryReadOnly: !canResumeNativeHistory(scope, selected),
              ...(foreign ? foreignHistoryContext(foreign.scope) : {}),
              ...(metadata.participantEmails ? { participantEmails: metadata.participantEmails } : {}),
              ...(ticketId ? { ticketId } : {}),
              ...(metadata.taskId ? { taskId: metadata.taskId } : {}) };
          }
          return summaries;
        });
      } catch (error) {
        options.signal?.throwIfAborted();
        if (!options.allowPartial) throw error;
        failures.push(error);
      }
    }
  })).finally(() => indexReader.close());
  const failed = workers.find(result => result.status === 'rejected');
  if (failed?.status === 'rejected') throw failed.reason;
  options.signal?.throwIfAborted();
  if (failures.length && !output.some(Boolean)) throw failures[0];
  const unique = new Map<string, any>();
  for (const summary of output.flat()) unique.set(summary.id, summary);
  const exactTicketMatch = (summary: SessionConversation) => Number(Boolean(searchTerm &&
    isExactConversationTicketMatch(searchTerm, readConversationTicketId(summary.sessionContext))));
  const sorted = [...unique.values()].sort((left, right) =>
    exactTicketMatch(right) - exactTicketMatch(left) ||
    new Date(right.lastActivity).getTime() - new Date(left.lastActivity).getTime() ||
    (left.id < right.id ? 1 : left.id > right.id ? -1 : 0));
  const conversations = sorted.slice(options.offset, desired);
  // Only returned rows need delivery pointers. Do not rewrite every source's
  // metadata while serving a small recent-chat page.
  for (const summary of conversations) {
    const entry = pageBindings.get(summary.id)!;
    if (!entry.scope.foreignProfile) await persistNativeSessionHistory(storage, entry.scope, entry.binding, entry.select);
    if (summary.sessionContext?.nativeSelected && !entry.scope.deviceNative && !entry.scope.foreignProfile) {
      const [todoSummary, totalToolCalls] = await Promise.all([
        readTodoSummaryContext(entry.scope.sessionPath),
        countSessionTimelineToolExecutions(entry.scope.sessionPath),
      ]);
      summary.toolExecutionCount = totalToolCalls;
      summary.sessionContext = { ...summary.sessionContext, totalToolCalls, ...(todoSummary ? { todoSummary } : {}) };
    }
    Object.assign(summary, await withLinkedTaskPresentation(summary));
  }
  return { conversations, totalCount: sorted.length,
    totalCountExact: !nativeHasMore && failures.length === 0, partial: failures.length > 0,
    hasMore: nativeHasMore || sorted.length > desired, lastScanTime: new Date() };
}

// Opening a chat that is not running starts a Codex reader process, and only
// two can start at once. Reuse this device's last page of the same thread
// while the native index and the thread's rollout file are unchanged. Scope is
// still re-checked on every read. Pages stay in this process and are never
// written to disk.
const NATIVE_PAGE_CACHE_LIMIT = 64;
const nativePageCache = new Map<string, { home: string; rollout?: string; revision: string; read: any }>();
async function nativePageRevision(home: string, rolloutPath: unknown): Promise<{ revision: string; newestMs: number } | null> {
  if (typeof rolloutPath !== 'string' || !path.isAbsolute(rolloutPath)) return null;
  const stamp = async (file: string, optional: boolean) => {
    try {
      const stat = await fs.promises.lstat(file, { bigint: true });
      if (!stat.isFile()) return null;
      return { id: [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':'),
        ms: Number(stat.mtimeNs > stat.ctimeNs ? stat.mtimeNs : stat.ctimeNs) / 1e6 };
    } catch (error) {
      if (optional && (error as NodeJS.ErrnoException).code === 'ENOENT') return { id: '', ms: 0 };
      return null;
    }
  };
  const parts = await Promise.all([stamp(path.join(home, 'state_5.sqlite'), true),
    stamp(path.join(home, 'state_5.sqlite-wal'), true), stamp(path.join(home, 'session_index.jsonl'), true), stamp(rolloutPath, false)]);
  if (parts.some(part => part === null)) return null;
  return { revision: parts.map(part => part!.id).join('/'), newestMs: Math.max(...parts.map(part => part!.ms)) };
}
async function reusableNativePage(key: string): Promise<any | undefined> {
  const entry = nativePageCache.get(key);
  if (!entry) return undefined;
  const current = await nativePageRevision(entry.home, entry.rollout ?? entry.read?.binding?.rolloutPath).catch(() => null);
  nativePageCache.delete(key);
  if (current?.revision !== entry.revision) return undefined;
  nativePageCache.set(key, entry);
  return structuredClone(entry.read);
}
async function rememberNativePage(key: string, home: string, startedAt: number, read: any, rollout?: string): Promise<void> {
  const current = await nativePageRevision(home, rollout ?? read?.binding?.rolloutPath).catch(() => null);
  // A file that changed during or just before the read may be mid-write: don't keep it.
  if (!current || current.newestMs >= startedAt - 1000) return;
  nativePageCache.set(key, { home, ...(rollout ? { rollout } : {}), revision: current.revision, read: structuredClone(read) });
  while (nativePageCache.size > NATIVE_PAGE_CACHE_LIMIT) nativePageCache.delete(nativePageCache.keys().next().value!);
}

async function hydrateNativeConversation(storage: FileStorageManager, conversation: any, selected: { scope: NativeSessionHistoryScope; binding: CodexHistoryBinding } | undefined,
  options: { includeMessages: boolean; messageLimit: number; messageOffset?: number; messageCursor?: string; compactHistory?: boolean }): Promise<any> {
  const prepared = selected ?? await prepareNativeSessionHistory(storage, conversation.employeeId, conversation.id, undefined, {}, 'display');
  if (!prepared.binding) return conversation;
  const { scope, binding } = prepared;
  const ownsDelivery = isNativeHistoryDeliveryTarget(scope, binding);
  // A catalogue read can describe a resumable thread before a delivery session
  // exists. It must still never inherit another chat's receipts or activity.
  const readOnly = !canResumeNativeHistory(scope, ownsDelivery);
  if (!ownsDelivery) conversation = { id: conversation.id, employeeId: conversation.employeeId,
    agentName: conversation.agentName, title: conversation.title, messages: [], toolExecutions: [],
    sessionContext: { deviceId: scope.originalDeviceId } };
  const assistantSettings = new Map<string, { model?: string; reasoningEffort?: string }>();
  const nativeInputReceipts: any[] = [];
  const deliveryAuthors = new Map<string, RuntimeApi.MessageAuthor>();
  if (ownsDelivery && options.includeMessages) {
    // Each journal byte is read once per thread; reopening a chat parses only
    // lines appended since the previous open.
    const found = await scanSessionTimelineMessages<
      { receipt: any } | { settings: [string, { model?: string; reasoningEffort?: string }] } |
      { clientMessageId: string; author: RuntimeApi.MessageAuthor }
    >(scope.sessionPath, `native-receipts:${binding.threadId}`, entry => {
      const details = entry.metadata as Record<string, unknown> | undefined;
      // Settings ride the same journal scan. Older native pages can join the
      // same receipts even if the renderer loads no delivery messages.
      if (entry.role === 'assistant' && details?.providerThreadId === binding.threadId &&
          typeof details.providerTurnId === 'string' && typeof details.providerItemId === 'string') {
        const model = typeof details.model === 'string' ? details.model : undefined;
        const reasoningEffort = typeof details.reasoningEffort === 'string' ? details.reasoningEffort : undefined;
        if (!model && !reasoningEffort) return undefined;
        return { settings: [JSON.stringify([details.providerTurnId, details.providerItemId]),
          { ...(model ? { model } : {}), ...(reasoningEffort ? { reasoningEffort } : {}) }] };
      }
      if (details?.source === 'native_user_input' && details.nativeThreadId === binding.threadId) {
        return { receipt: { ...entry, id: entry.metadata?.messageId } };
      }
      if (entry.role === 'user' && typeof details?.clientMessageId === 'string' &&
          details.clientMessageId && isMessageAuthor(details.author)) {
        return { clientMessageId: details.clientMessageId, author: details.author };
      }
      return undefined;
    });
    // The newest settings for an item win, as in the former newest-first scan.
    for (const item of found) {
      if ('settings' in item) assistantSettings.set(item.settings[0], item.settings[1]);
      else if ('author' in item) deliveryAuthors.set(item.clientMessageId, item.author);
      else nativeInputReceipts.push(structuredClone(item.receipt));
    }
  }
  const pageLimit = Math.min(50, options.messageLimit);
  // Title-only reads (star buttons, starred and dock lists, approval links) share
  // the same reuse: each one used to start its own cold reader.
  const pageScope = [scope.profileRoot, scope.originalDeviceId, scope.originalCodexHome, scope.accountNamespace,
    scope.employeeId, binding.threadId, binding.rolloutPath];
  const pageKey = options.includeMessages ? JSON.stringify([...pageScope, pageLimit, options.messageCursor ?? '',
    createHash('sha256').update(JSON.stringify(nativeInputReceipts)).digest('hex')])
    : JSON.stringify(['thread', ...pageScope]);
  // A running chat has a live owner; always read it fresh.
  const reused = pageKey && !bindings.hasLiveHistoryOwner(scope.sourceSessionId, scope.employeeId, scope.originalCodexHome)
    ? await reusableNativePage(pageKey) : undefined;
  const hydrate = async (history: CodexHistory | undefined, owner: CodexHistoryOwner | undefined) => {
    if (!options.includeMessages) {
      let thread = reused as { id: string; name?: string; preview?: string } | undefined;
      if (!thread) {
        const startedAt = Date.now();
        const result = await owner!.request('thread/read', { threadId: binding.threadId, includeTurns: false });
        if (result?.thread?.id !== binding.threadId) throw Error('Native chat identity changed');
        assertBoundNativeRollout(binding, result.thread.path);
        thread = { id: result.thread.id, name: result.thread.name, preview: result.thread.preview };
        await rememberNativePage(pageKey, scope.originalCodexHome, startedAt, thread, result.thread.path);
      }
      if (thread.id !== binding.threadId) throw Error('Native chat identity changed');
      return { ...conversation, messages: [],
        ...(scope.foreignProfile ? { employeeId: scope.catalogueEmployeeId } : {}),
        title: thread.name || visibleNativeUserPreview(thread.preview) || conversation.title,
        sessionContext: { ...conversation.sessionContext, nativeHistory: true, nativeHistoryReadOnly: readOnly, nativeThreadId: binding.threadId,
          ...(scope.foreignProfile ? { deviceId: scope.catalogueDeviceId } : {}),
          ...foreignHistoryContext(scope) } };
    }
    let read = reused;
    if (!read) {
      const startedAt = Date.now();
      read = await history!.read(binding.threadId, { limit: pageLimit, ...(options.messageCursor ? { cursor: options.messageCursor } : {}) }, nativeInputReceipts);
      assertBoundNativeRollout(binding, read.binding?.rolloutPath);
      await rememberNativePage(pageKey, scope.originalCodexHome, startedAt, read);
    }
    const all = read.conversation.messages as any[];
    const rollout: unknown = read.binding?.rolloutPath ?? binding.rolloutPath;
    const originalTurnId = (message: SessionConversation['messages'][number]) => {
      const metadata = message.metadata;
      if (metadata?.nativeThreadId === binding.threadId && typeof metadata.nativeTurnId === 'string') {
        return metadata.nativeTurnId;
      }
      if (metadata?.providerThreadId === binding.threadId && typeof metadata.providerTurnId === 'string') {
        return metadata.providerTurnId;
      }
      return undefined;
    };
    const settingsFor = async (messages: SessionConversation['messages']) =>
      typeof rollout === 'string' && messages.some(originalTurnId) &&
      await hasOriginalDeviceRollout(scope.originalCodexHome, rollout)
        ? await readCodexTurnSettings(rollout, binding.threadId).catch(() => undefined)
        : undefined;
    // Native input RPCs can have a call ID distinct from the indexed function
    // item ID. The original delivery journal owns those display-only messages.
    // Keep them on their exact native turn's page, even when its RPC is absent
    // from the native item index. Never inherit another delivery chat's receipts.
    const pageTurnIds = new Set(all.map(message => message.metadata?.nativeTurnId).filter(Boolean));
    for (const receipt of nativeInputReceipts) {
      const metadata = receipt.metadata;
      const kind = receipt.role === 'assistant' ? 'question' : 'answer';
      const id = `native-input:${binding.threadId}:${metadata?.nativeTurnId}:${metadata?.nativeUserInputItemId}:${kind}`;
      if (receipt.id !== id || !pageTurnIds.has(metadata?.nativeTurnId) || all.some(message => message.id === id)) continue;
      const receiptTime = new Date(receipt.timestamp).getTime();
      const laterIndex = all.findIndex(message => message.metadata?.nativeTurnId === metadata?.nativeTurnId &&
        new Date(message.timestamp).getTime() > receiptTime);
      const turnEnd = all.reduce((end, message, index) =>
        message.metadata?.nativeTurnId === metadata?.nativeTurnId ? index + 1 : end, all.length);
      all.splice(laterIndex < 0 ? turnEnd : laterIndex, 0, receipt);
    }
    // The original delivery session can already contain a verified final reply
    // while the native index reports an empty thread. Keep that saved page for
    // the delivery owner only; a fork must never inherit another chat's messages.
    if (ownsDelivery && !options.messageCursor && !read.hasMore && all.length === 0 && conversation.messages?.length) {
      const settings = await settingsFor(conversation.messages);
      const messages = (conversation.messages as SessionConversation['messages']).map(message => {
        const turnId = originalTurnId(message);
        const recorded = turnId ? settings?.get(turnId) : undefined;
        return recorded ? { ...message, metadata: { ...message.metadata, ...recorded } } : message;
      });
      return { ...conversation, messages, sessionContext: { ...conversation.sessionContext,
        nativeHistory: true, nativeHistoryReadOnly: false, nativeThreadId: binding.threadId } };
    }
    const offset = options.messageOffset ?? 0;
    if (read.hasMore && offset && !options.messageCursor) throw Error('Native history requires its original item cursor');
    const end = options.messageCursor ? all.length : Math.max(0, all.length - offset);
    // Native items own the transcript; original delivery receipts own verified
    // authors, card provenance and uploaded media. Both p1_chat and p1_task deliver through that
    // same receipt. Join only an exact client message ID, never parsed prose,
    // text/timestamps or another source alias's identity/media.
    const savedReceipts = new Map<string, any>();
    if (ownsDelivery) {
      for (const saved of conversation.messages ?? []) {
        if (saved.role === 'user' && saved.clientMessageId) {
          savedReceipts.set(saved.clientMessageId, saved);
        }
      }
    }
    const visibleMessages = all.slice(Math.max(0, end - options.messageLimit), end);
    const nativeTurnSettings = await settingsFor(visibleMessages);
    const recoveryReceipts = ownsDelivery ? await readNativeTaskRecoveryReceipts(scope.sessionPath,
      visibleMessages.flatMap(message => message.role === 'user' && typeof message.clientMessageId === 'string'
        ? [message.clientMessageId] : [])) : undefined;
    const messages = visibleMessages.map(message => {
      const recovery = message.role === 'user' && recoveryReceipts?.get(message.clientMessageId);
      if (recovery) return {
        id: recovery.id,
        sessionId: conversation.id,
        role: 'system',
        content: recovery.content,
        timestamp: new Date(recovery.timestamp),
        messageType: 'message',
        metadata: { ...recovery.metadata, timelineSequence: recovery.sequence },
      };
      const turnId = originalTurnId(message);
      if (turnId) {
        const itemId = message.metadata.nativeItemId ?? message.metadata.providerItemId;
        const settings = nativeTurnSettings?.get(turnId) ??
          assistantSettings.get(JSON.stringify([turnId, itemId]));
        if (settings) message = { ...message, metadata: { ...message.metadata, ...settings } };
      }
      const saved = message.role === 'user' && message.clientMessageId
        ? savedReceipts.get(message.clientMessageId) : undefined;
      if (!saved) {
        const author = message.role === 'user' && deliveryAuthors.get(message.clientMessageId);
        return author ? { ...message, metadata: { ...message.metadata, author } } : message;
      }
      return { ...message,
        ...(typeof saved.content === 'string' && !containsReservedAttribution(saved.content) ? { content: saved.content } : {}),
        ...(saved.attachments?.length ? { attachments: saved.attachments } : {}),
        metadata: {
          ...message.metadata,
          ...(saved.metadata?.author ? { author: saved.metadata.author } : {}),
          ...(typeof saved.metadata?.source === 'string' ? { source: saved.metadata.source } : {}),
          ...(typeof saved.metadata?.sourceDetail === 'string' ? { sourceDetail: saved.metadata.sourceDetail } : {}),
        },
      };
    });
    // Tool-heavy native item pages may contain replies with no corresponding input.
    // Keep the original delivery message on the initial page without advancing its cursor.
    const originalRequest = ownsDelivery && !options.messageCursor && offset === 0 &&
      options.messageLimit > 0 && !messages.some(message => message.role === 'user')
      ? conversation.messages?.find((message: SessionConversation['messages'][number]) =>
          message.role === 'user' && message.hidden !== true)
      : undefined;
    const creation = options.compactHistory || scope.foreignProfile ? null : await readNativeTaskCreationMessage(
      scope.sessionPath, scope.employeeId, conversation.id, !ownsDelivery
    );
    const contextMessages = [creation, originalRequest].flatMap(message => message ? [{
      ...message,
      metadata: { ...message.metadata, historyPageContextOnly: true },
    }] : []);
    return { ...conversation, ...read.conversation, id: conversation.id,
      ...(scope.foreignProfile ? { employeeId: scope.catalogueEmployeeId } : {}),
      agentName: conversation.agentName || read.conversation.agentName,
      messages: [...contextMessages, ...messages],
      sessionContext: { ...conversation.sessionContext, ...read.conversation.sessionContext as Record<string, unknown>,
      nativeHistory: true, nativeHistoryReadOnly: readOnly, nativeThreadId: binding.threadId,
      ...(scope.foreignProfile ? { deviceId: scope.catalogueDeviceId, ...foreignHistoryContext(scope) } : {}),
      totalMessages: read.hasMore ? undefined : options.messageCursor ? offset + messages.length : all.length,
      nextMessageOffset: offset + messages.length,
      loadedMessageCount: offset + messages.length, hasOlderMessages: read.hasMore || end > messages.length,
      nextMessageCursor: read.nextCursor,
    } };
  };
  let hydrated;
  if (reused) {
    await scope.assertCurrent();
    hydrated = await hydrate(undefined, undefined);
    await scope.assertCurrent();
  } else {
    hydrated = await withNativeSessionHistory(scope, hydrate);
  }
  return withLinkedTaskPresentation(hydrated);
}

return { prepareNativeHistoryExecutionHome, admitNativeSessionHistory, closeColdNativeHistoryReaders, nativeHistoryExecutable, withNativeSessionHistory, persistNativeSessionHistory, isNativeHistoryDeliveryTarget, resolveNativeSessionHistory, resolveNativeChatPresentationScope, prepareNativeSessionHistory, listNativeEmployeeConversations, hydrateNativeConversation };
}
