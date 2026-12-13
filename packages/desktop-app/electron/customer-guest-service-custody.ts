import { isCustomerGuestWorkerProvider } from './customer-guest-service-contract';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { readCustomerGuestLocalOwner, matchesCustomerGuestLocalConfigurationReceipt, type CustomerGuestLocalOwner } from '../api/src/services/user/customer-guest-local-owner';
import { CustomerWindowsInferenceCustody } from './customer-windows-inference-custody';

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const identity = (s: fs.Stats) => [s.dev, s.ino, s.uid, s.mode, s.nlink].join(':');
const stamp = (s: fs.Stats) => [identity(s), s.size, s.mtimeMs, s.ctimeMs].join(':');
/** Immutable broker custody only; this file imports no provider/model worker. */
export function customerGuestServiceCustody(signal: AbortSignal) {
  const owner = readCustomerGuestLocalOwner();
  if (!owner || signal.aborted) throw new Error('Original native guest required');
  const profile = owner.kind === 'customer-local-guest-owner-v1'
    ? path.join(os.homedir(), 'Library/Application Support/Aglit Customer Guest/profile')
    : path.win32.join(os.homedir(), 'AppData', 'Local', 'Aglit Customer Guest', 'profile');
  const windows = owner.kind === 'customer-windows-local-guest-owner-v1' ? new CustomerWindowsInferenceCustody(profile, owner) : undefined;
  const assertOwner = async () => {
    if (signal.aborted || JSON.stringify(readCustomerGuestLocalOwner()) !== JSON.stringify(owner)) throw new Error('Original native guest revoked');
    const st = fs.lstatSync(profile);
    if (!st.isDirectory() || st.isSymbolicLink() || fs.realpathSync(profile).toLowerCase() !== profile.toLowerCase()) throw new Error('Original private guest profile required');
    if (windows) windows.prove(profile, true);
    else if (owner.kind !== 'customer-local-guest-owner-v1' || st.uid !== owner.guestUid || (st.mode & 0o077)) throw new Error('Private native guest profile required');
  };
  const prove = (file: string, privateMode = true) => {
    if (path.dirname(file) !== profile) throw new Error('Fixed broker leaf required');
    const st = fs.lstatSync(file);
    if (!st.isFile() || st.isSymbolicLink() || st.nlink !== 1 || fs.realpathSync(file).toLowerCase() !== file.toLowerCase()) throw new Error('Original broker leaf required');
    if (windows) windows.prove(file, false, false, !privateMode);
    else if (owner.kind !== 'customer-local-guest-owner-v1' || st.uid !== owner.guestUid || (privateMode ? (st.mode & 0o777) !== 0o600 : Boolean(st.mode & 0o022))) throw new Error('Private native broker leaf required');
    return st;
  };
  const readJson = (name: string) => {
    if (!['mac-model-selection.json', 'windows-model-selection.json', 'customer-model-transport.json'].includes(name)) throw new Error('Fixed native broker record required');
    const file = path.join(profile, name), before = prove(file), fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    let bytes: Buffer | undefined;
    try { const st = fs.fstatSync(fd); if (stamp(st) !== stamp(before) || st.size < 1 || st.size > 4096) throw new Error('Bounded original broker record required');
      bytes = fs.readFileSync(fd); if (stamp(fs.fstatSync(fd)) !== stamp(st) || stamp(prove(file)) !== stamp(st)) throw new Error('Original broker record changed');
      try { return JSON.parse(bytes.toString('utf8')); } catch { throw new Error('Closed original broker record required'); }
    } finally { bytes?.fill(0); fs.closeSync(fd); }
  };
  const selection = () => {
    const value = readJson(owner.kind === 'customer-local-guest-owner-v1' ? 'mac-model-selection.json' : 'windows-model-selection.json');
    const expected = owner.kind === 'customer-local-guest-owner-v1'
      ? ['accountId', 'enrollmentRevision', 'guestUid', 'hostBinding', 'installationId', 'kind', 'model', 'provider', 'vmId']
      : ['accountId', 'enrollmentRevision', 'guestSid', 'installationId', 'kind', 'model', 'provider', 'vmId'];
    if (Object.hasOwn(value ?? {}, 'browserAccountId')) expected.push('browserAccountId');
    if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).sort().join(',') !== expected.sort().join(',') ||
        value.kind !== (windows ? 'customer-windows-model-selection-v1' : 'customer-mac-model-selection-v1') ||
        ['installationId', 'vmId', 'enrollmentRevision'].some(k => value[k] !== owner[k as keyof CustomerGuestLocalOwner]) ||
        (owner.kind === 'customer-windows-local-guest-owner-v1' ? value.guestSid !== owner.guestSid : value.guestUid !== owner.guestUid || value.hostBinding !== owner.hostBinding) ||
        !isCustomerGuestWorkerProvider(value.provider, windows ? 'windows' : 'mac') || !uuid.test(value.accountId) ||
        (value.browserAccountId !== undefined && !uuid.test(value.browserAccountId)) || typeof value.model !== 'string' || !/^[A-Za-z0-9._:/-]{1,128}$/.test(value.model))
      throw new Error('Original closed selected guest account required');
    return Object.freeze(value);
  };
  // The absence of a local selection permits no local model or browser access.
  // Never reinterpret a malformed, unreadable or replaced record as a pool selection.
  const matchesWorker = (binding: import('./customer-guest-service-contract').CustomerGuestModelWorker['binding']) => {
    if (!binding || typeof binding !== 'object' || Array.isArray(binding)) return false;
    const keys = Object.keys(binding).sort().join(',');
    if ('poolOnly' in binding) {
      return owner.kind === 'customer-local-guest-owner-v1' && binding.poolOnly === true &&
        keys === 'enrollmentRevision,installationId,poolOnly,vmId' &&
        binding.installationId === owner.installationId && binding.vmId === owner.vmId &&
        binding.enrollmentRevision === owner.enrollmentRevision &&
        !fs.lstatSync(path.join(profile, 'mac-model-selection.json'), { throwIfNoEntry: false });
    }
    const selected = selection();
    return keys === 'accountId,enrollmentRevision,installationId,model,provider,vmId' &&
      Object.entries(binding).every(([key, value]) => value === selected[key]);
  };
  let written: { st: fs.Stats; bytes: Buffer } | undefined;
  const publishConnection = async (value: object) => {
    await assertOwner(); const file = path.join(profile, 'customer-model-transport.json');
    let original: fs.Stats | undefined; try { const previous = readJson('customer-model-transport.json');
      if (!previous || typeof previous !== 'object' || Array.isArray(previous) || !((previous.version === 1 && Object.keys(previous).sort().join(',') === 'baseUrl,connectionId,token,version') ||
          (previous.version === 2 && Object.keys(previous).sort().join(',') === 'baseUrl,connectionId,purpose,token,version' && ['inference', 'browser-only'].includes(previous.purpose))) ||
          previous.baseUrl !== 'http://127.0.0.1:49281' || typeof previous.token !== 'string' || !/^[a-f0-9]{64}$/.test(previous.token) || !uuid.test(previous.connectionId)) throw new Error('Previous native broker preserved');
      original = prove(file);
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    const temp = path.join(profile, 'customer-broker-' + randomUUID() + '.tmp'), fd = fs.openSync(temp, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600), owned = fs.fstatSync(fd);
    const bytes = Buffer.from(JSON.stringify(value)); let writerClosed = false;
    try { fs.writeFileSync(fd, bytes); fs.fsyncSync(fd); if (windows) windows.prove(temp, false, true); await assertOwner();
      if (original ? stamp(prove(file)) !== stamp(original) : fs.existsSync(file)) throw new Error('Previous broker record changed');
      fs.renameSync(temp, file);
      // Windows finalizes ctime when its write handle closes, including after
      // the native ACL migration. Snapshot that final state, not our own write.
      if (windows) { writerClosed = true; fs.closeSync(fd); }
      const published = prove(file);
      if (windows && (published.dev !== owned.dev || published.ino !== owned.ino)) throw new Error('Original broker publication replaced');
      written = { st: published, bytes };
    } catch (error) { bytes.fill(0); throw error; }
    finally { if (!writerClosed) fs.closeSync(fd); try { const st = fs.lstatSync(temp); if (st.dev === owned.dev && st.ino === owned.ino) fs.unlinkSync(temp); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; } }
  };
  const assertConnection = () => {
    if (!written) throw new Error('Original broker connection required');
    const file = path.join(profile, 'customer-model-transport.json');
    if (stamp(prove(file)) !== stamp(written.st)) throw new Error('Original broker connection replaced');
    const value = readJson('customer-model-transport.json'); if (JSON.stringify(value) !== written.bytes.toString('utf8')) throw new Error('Original broker connection changed');
  };
  const retireConnection = () => {
    if (!written) return; assertConnection(); fs.unlinkSync(path.join(profile, 'customer-model-transport.json')); written.bytes.fill(0); written = undefined;
  };
  /** Reads only the real original guest receipt and registered selected agent
   * from one read-only committed SQLite snapshot; no migration, JSON fallback,
   * schema creation, agent manufacture or backend-account inference. */
  const resolveCanaryAgent = async (purpose?: 'runtime-job') => {
    // A pool-only Mac has no copied account. Only job observation can use the
    // enrolled pool agent. Deploy canaries still require a local selection.
    const readSelection = () => purpose === 'runtime-job' && owner.kind === 'customer-local-guest-owner-v1' &&
      !fs.lstatSync(path.join(profile, 'mac-model-selection.json'), { throwIfNoEntry: false })
      ? null : selection();
    await assertOwner(); const selected = readSelection(), file = path.join(profile, 'storage-v2.sqlite'), original = prove(file, false), fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    let db: any; const sidecars: Array<{ file: string; fd: number; st: fs.Stats }> = [];
    try {
      if (identity(fs.fstatSync(fd)) !== identity(original)) throw new Error('Original guest database required');
      for (const suffix of ['-wal', '-shm']) { const side = file + suffix; try { const st = prove(side, false), held = fs.openSync(side, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
        if (identity(fs.fstatSync(held)) !== identity(st)) { fs.closeSync(held); throw new Error('Original guest database sidecar required'); } sidecars.push({ file: side, fd: held, st });
      } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; } }
      try { const { DatabaseSync } = require('node:sqlite'); db = new DatabaseSync(file, { readOnly: true }); }
      catch { const Database = require('better-sqlite3'); db = new Database(file, { readonly: true, fileMustExist: true, timeout: 1000 }); }
      db.exec('PRAGMA query_only = ON; PRAGMA busy_timeout = 1000; BEGIN');
      const query = db.prepare('SELECT value FROM storage_entries WHERE namespace = ? AND key = ? AND deleted = 0 AND length(value) <= ?');
      const receiptRow = query.get('customer-local-guest-configuration-v1', 'agent', 4096), agentsRow = query.get('agents', 'list', 4194304);
      const receipt = receiptRow && JSON.parse(receiptRow.value), agents = agentsRow && JSON.parse(agentsRow.value);
      if (!matchesCustomerGuestLocalConfigurationReceipt(receipt, owner) || !Array.isArray(agents) || agents.length > 4096) throw new Error('Actual configured guest agent receipt required');
      const actual = agents.filter(agent => agent?.id === receipt.employeeId && !agent.deletedAt);
      // Mac model settings can select another model on the same copied account.
      // Each inference grant independently checks that account's live catalog.
      const settings = actual[0]?.providerSettings;
      const providerMatches = selected === null
        ? settings?.chatProvider === 'codex' && settings.useModelProxy === true && settings.chatEndpointId === 'local:aglit-account-pool'
        : (selected.provider === 'claude' ? ['codex', 'claude'] : [['grok', 'muse', 'antigravity'].includes(selected.provider) ? 'codex' : selected.provider]).includes(settings?.chatProvider);
      if (actual.length !== 1 || !providerMatches ||
          (owner.kind === 'customer-local-guest-owner-v1'
          ? typeof actual[0].providerSettings?.chatModel !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/.test(actual[0].providerSettings.chatModel)
          : actual[0].providerSettings?.chatModel !== selected.model) || actual[0].remoteMcpEnabled !== false || actual[0].remotePublicChatEnabled !== false)
        throw new Error('Actual registered selected guest agent required');
      db.exec('COMMIT'); await assertOwner(); if (JSON.stringify(readSelection()) !== JSON.stringify(selected) || identity(prove(file, false)) !== identity(original)) throw new Error('Original canary scope changed');
      for (const side of sidecars) if (identity(fs.fstatSync(side.fd)) !== identity(side.st) || identity(prove(side.file, false)) !== identity(side.st)) throw new Error('Original database sidecar changed');
      return receipt.employeeId;
    } catch { throw new Error('Actual original guest canary unavailable'); }
    finally { try { db?.close(); } finally { fs.closeSync(fd); for (const side of sidecars) fs.closeSync(side.fd); } }
  };
  return Object.freeze({ owner, profile, assertOwner, selection, matchesWorker, publishConnection, assertConnection, retireConnection, resolveCanaryAgent });
}
