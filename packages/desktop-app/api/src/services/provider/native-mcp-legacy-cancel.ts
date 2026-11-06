import fs from 'fs';
import path from 'path';
import { createHash, randomUUID } from 'crypto';
import { inspectRecoverySession, type RecoveryApprovalStore } from '@aglit-ai/runtime-api/node/approvals/native-mcp-recovery-gate';
import { inspectApprovalProjection, withApprovalCoverageFence } from '@aglit-ai/runtime-api/node/approvals/native-mcp-approval-projection';

const NAMESPACE = 'native-mcp-legacy-abandonments';
const MAX_BYTES = 64 * 1024;
const itemId = /^exec-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const sha = (value: Buffer | string) => createHash('sha256').update(value).digest('hex');
function read(file: string): Buffer {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_BYTES) throw new Error('Unknown legacy snapshot');
  const bytes = fs.readFileSync(file);
  if (bytes.length > MAX_BYTES) throw new Error('Legacy snapshot changed');
  return bytes;
}
function ids(bytes: Buffer): string[] {
  const value: unknown = JSON.parse(bytes.toString());
  if (!Array.isArray(value) || value.length > 512 || value.some(id => typeof id !== 'string' || !itemId.test(id)) ||
      new Set(value).size !== value.length) throw new Error('Unknown legacy item schema');
  return value as string[];
}
function snapshot(statePath: string, selected: string[]) {
  const bytes = read(statePath), baseIds = ids(bytes);
  if (selected.some(id => !baseIds.includes(id))) throw new Error('Selected item is not in legacy base');
  const temporary = fs.existsSync(statePath + '.tmp') ? read(statePath + '.tmp') : null;
  if (temporary && !temporary.equals(bytes)) throw new Error('Concurrent legacy writer snapshot');
  const directory = statePath + '.generations';
  const stat = fs.lstatSync(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('Unknown generation directory');
  const names = fs.readdirSync(directory).sort();
  if (names.length > 128) throw new Error('Generation inventory exceeds bound');
  const generations = names.map(name => {
    if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\.json$/.test(name))
      throw new Error('Unknown or concurrently written generation');
    const value = read(path.join(directory, name));
    const pending = ids(value);
    if (pending.some(id => selected.includes(id))) throw new Error('Selected item has generation ownership; cannot abandon legacy base');
    return { name, sha256: sha(value) };
  });
  return { bytes, baseIds, baseSha256: sha(bytes),
    // Preview/request calls are themselves generation entries. Their IDs are not
    // authority for abandoning exact legacy bytes and must not invalidate a preview.
    // Every snapshot still reads all generations and rejects selected-ID overlap.
    snapshotSha256: sha(JSON.stringify({ schemaVersion: 2, base: sha(bytes), selected })),
    generations };
}
function immutableDescriptor(file: string, value: string): void {
  try {
    const fd = fs.openSync(file, 'wx', 0o600);
    try { fs.writeFileSync(fd, value); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || read(file).toString() !== value) throw error;
  }
}
function requireClearApprovals(database: any, sessionId: string, employeeId: string): void {
  if (!database.prepare('SELECT namespace FROM storage_migrations WHERE namespace = ?').get('tool-approvals'))
    throw new Error('Durable approval namespace not verified');
  const rows = database.prepare('SELECT key, value FROM storage_entries WHERE namespace = ? AND deleted = 0 LIMIT 513').all('tool-approvals');
  if (rows.length > 512) throw new Error('Approval inventory unknown');
  for (const row of rows) {
    const entry = JSON.parse(row.value);
    if (!entry || typeof entry !== 'object' || Array.isArray(entry) || entry.id !== row.key ||
        typeof entry.employeeId !== 'string' || !entry.employeeId || typeof entry.sessionId !== 'string' || !entry.sessionId ||
        !['pending','approved','rejected'].includes(entry.status)) throw new Error('Unknown durable approval');
    if (entry.sessionId === sessionId && (entry.employeeId !== employeeId || entry.status === 'pending'))
      throw new Error('Protected approval prevents legacy abandonment');
  }
}
export type LegacyCancelInput = {
  mode: 'preview' | 'request_cancel'; selectedIds: string[];
  expectedSnapshotSha256?: string; reason?: string;
};
/** Authenticated runtime scope only. No terminality assertion and no pending registry mutation. */
function nativeMcpLegacyCancelFenced(options: {
  statePath: string; sessionPath: string; sessionId: string; employeeId: string; store: RecoveryApprovalStore;
  input: LegacyCancelInput; inspectVolatileState: () => 'pending' | 'clear' | 'unknown';
}) {
  const { statePath, sessionPath, sessionId, employeeId, store, input } = options;
  if (!sessionId || !employeeId || path.resolve(statePath) !== path.resolve(sessionPath,'.codex-home','.codex','pending-native-mcp.json'))
    throw new Error('Authenticated original writable session required');
  if (!['preview','request_cancel'].includes(input.mode) || !Array.isArray(input.selectedIds) ||
      !input.selectedIds.length || input.selectedIds.length > 32 || new Set(input.selectedIds).size !== input.selectedIds.length ||
      input.selectedIds.some(id => typeof id !== 'string' || !itemId.test(id))) throw new Error('Invalid legacy cancellation selection');
  if (input.mode === 'request_cancel' && (!/^[a-f0-9]{64}$/.test(input.expectedSnapshotSha256 || '') ||
      typeof input.reason !== 'string' || !input.reason.trim() || input.reason.length > 1000))
    throw new Error('Exact preview snapshot and operator abandonment reason required');
  // JSON storage has no shared writer lock. Never silently downgrade serialization.
  if (store.kind !== 'sqlite' || store.uncommitted) throw new Error('Audited recovery requires authoritative serialized SQLite approvals');
  const databaseStat = fs.lstatSync(store.filePath);
  if (!databaseStat.isFile() || databaseStat.isSymbolicLink()) throw new Error('Unknown approval database');
  const { DatabaseSync } = require('node:sqlite');
  const database = new DatabaseSync(store.filePath, { readOnly: input.mode === 'preview' });
  let transaction = false;
  try {
    database.exec('PRAGMA busy_timeout = 100');
    database.exec(input.mode === 'preview' ? 'BEGIN' : 'BEGIN IMMEDIATE');
    transaction = true;
    const check = () => {
      if (inspectApprovalProjection(sessionPath,employeeId,true).status !== 'clear')
        throw new Error('Complete exact-scope approval coverage required');
      if (options.inspectVolatileState() !== 'clear' || inspectRecoverySession(sessionPath, employeeId) !== 'clear')
        throw new Error('Protected approval, human hold or unknown runtime state prevents abandonment');
      requireClearApprovals(database, sessionId, employeeId);
    };
    check();
    const selected = [...input.selectedIds].sort();
    const initial = snapshot(statePath, selected);
    const approvalCoverage = inspectApprovalProjection(sessionPath,employeeId,true);
    const result = { action: 'native_mcp_legacy_cancel' as const, status: 'preview' as 'preview' | 'operator_abandoned',
      snapshot_sha256: initial.snapshotSha256, selected_ids: selected, ownership: 'unknown' as const, registry_mutated: false as const };
    if (input.mode === 'preview') {
      database.exec('ROLLBACK'); transaction = false;
      return result;
    }
    if (initial.snapshotSha256 !== input.expectedSnapshotSha256) throw new Error('Legacy recovery snapshot changed; preview again');
    const receiptKey = sha(sessionId + '\0' + employeeId + '\0' + initial.baseSha256 + '\0' + selected.join('\0'));
    const previous = database.prepare('SELECT value, deleted FROM storage_entries WHERE namespace = ? AND key = ?').get(NAMESPACE, receiptKey);
    if (previous) {
      if (previous.deleted) throw new Error('Immutable abandonment receipt was changed');
      const receipt = JSON.parse(previous.value);
      if (receipt.sessionId !== sessionId || receipt.employeeId !== employeeId || receipt.baseSha256 !== initial.baseSha256 ||
          JSON.stringify(receipt.selectedIds) !== JSON.stringify(selected) || receipt.event !== 'operator_abandoned')
        throw new Error('Immutable abandonment receipt mismatch');
      check();
      if (snapshot(statePath, selected).snapshotSha256 !== initial.snapshotSha256) throw new Error('Legacy recovery state changed');
      database.exec('ROLLBACK'); transaction = false;
      return { ...result, status: 'operator_abandoned' as const, event_id: receipt.eventId, receipt_key: receiptKey };
    }
    const eventId = randomUUID(), now = Date.now();
    const receipt = { schemaVersion: 1, event: 'operator_abandoned', eventId, observedAt: new Date(now).toISOString(),
      sessionId, employeeId, baseSha256: initial.baseSha256, snapshotSha256: initial.snapshotSha256,
      selectedIds: selected, reason: input.reason!.trim(), originalBaseBase64: initial.bytes.toString('base64'), approvalCoverage,
      generationInventory: initial.generations, ownership: 'unknown', toolOutcome: 'unknown', humanStop: false };
    // Immutable evidence and authorization commit together under the real approval writer lock.
    // The descriptor alone cannot authorize exclusions: the hook requires this committed exact receipt.
    immutableDescriptor(statePath + '.recovery.json', JSON.stringify({ schemaVersion: 1,
      sessionId, employeeId, sessionPath, databasePath: fs.realpathSync(store.filePath) }));
    database.prepare('INSERT INTO storage_entries(namespace,key,value,deleted,updated_at) VALUES (?,?,?,0,?)')
      .run(NAMESPACE, receiptKey, JSON.stringify(receipt), now);
    check();
    if (snapshot(statePath, selected).snapshotSha256 !== initial.snapshotSha256) throw new Error('Concurrent native bookkeeping change');
    database.exec('COMMIT'); transaction = false;
    return { ...result, status: 'operator_abandoned' as const, event_id: eventId, receipt_key: receiptKey };
  } finally {
    if (transaction) { try { database.exec('ROLLBACK'); } catch {} }
    database.close();
  }
}

export function nativeMcpLegacyCancel(options: Parameters<typeof nativeMcpLegacyCancelFenced>[0]) {
  return withApprovalCoverageFence(options.sessionPath, () => nativeMcpLegacyCancelFenced(options));
}

/** Self-contained JavaScript after transpilation; embedded in the generated stop hook. */
export function applyLegacyCancellationOverlay(statePath: string, pending: string[],
  coverage: (sessionPath: string, employeeId: string) => { status: string }): string[] {
  const fs = require('fs'), path = require('path'), crypto = require('crypto');
  const descriptorPath = statePath + '.recovery.json';
  if (!fs.existsSync(descriptorPath)) return pending;
  const sha = (value: any) => crypto.createHash('sha256').update(value).digest('hex');
  const read = (file: string) => {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 64 * 1024) throw new Error('Unknown recovery evidence');
    return fs.readFileSync(file);
  };
  const descriptor = JSON.parse(read(descriptorPath).toString());
  if (!descriptor || descriptor.schemaVersion !== 1 || typeof descriptor.sessionId !== 'string' || !descriptor.sessionId ||
      typeof descriptor.employeeId !== 'string' || !descriptor.employeeId || typeof descriptor.sessionPath !== 'string' ||
      typeof descriptor.databasePath !== 'string' || !path.isAbsolute(descriptor.databasePath) ||
      path.resolve(statePath) !== path.resolve(descriptor.sessionPath,'.codex-home','.codex','pending-native-mcp.json'))
    throw new Error('Recovery authority mismatch');
  const config = JSON.parse(read(path.join(descriptor.sessionPath,'session-config.json')).toString());
  if (coverage(descriptor.sessionPath,descriptor.employeeId).status !== 'clear')
    throw new Error('Approval projection coverage unknown or pending');
  if (config.employeeId !== descriptor.employeeId || config.pausedByUser === true || config.terminalReason === 'stopped' ||
      config.terminalReason === 'cancelled' || (config.terminalReason != null && config.terminalReason !== 'completed'))
    throw new Error('Protected original session hold');
  const bytes = read(statePath), baseSha256 = sha(bytes);
  const temporary = statePath + '.tmp';
  if (fs.existsSync(temporary) && !read(temporary).equals(bytes)) throw new Error('Concurrent legacy bookkeeping');
  const stat = fs.lstatSync(descriptor.databasePath);
  if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('Unknown recovery store');
  const { DatabaseSync } = require('node:sqlite');
  const database = new DatabaseSync(descriptor.databasePath, { readOnly: true });
  try {
    database.exec('PRAGMA busy_timeout = 100; BEGIN');
    if (!database.prepare('SELECT namespace FROM storage_migrations WHERE namespace = ?').get('tool-approvals'))
      throw new Error('Approval authority unknown');
    const approvals = database.prepare('SELECT key,value FROM storage_entries WHERE namespace = ? AND deleted = 0 LIMIT 513').all('tool-approvals');
    if (approvals.length > 512) throw new Error('Approval inventory unknown');
    for (const row of approvals) {
      const value = JSON.parse(row.value);
      if (!value || typeof value !== 'object' || Array.isArray(value) || value.id !== row.key ||
          typeof value.employeeId !== 'string' || !value.employeeId || typeof value.sessionId !== 'string' || !value.sessionId ||
          !['pending','approved','rejected'].includes(value.status)) throw new Error('Approval state unknown');
      if (value.sessionId === descriptor.sessionId && (value.employeeId !== descriptor.employeeId || value.status === 'pending'))
        throw new Error('Protected original approval');
    }
    const rows = database.prepare('SELECT key,value FROM storage_entries WHERE namespace = ? AND deleted = 0 LIMIT 65')
      .all('native-mcp-legacy-abandonments');
    if (rows.length > 64) throw new Error('Recovery inventory unknown');
    const excluded = new Set<string>();
    for (const row of rows) {
      const receipt = JSON.parse(row.value);
      if (receipt.sessionId !== descriptor.sessionId || receipt.employeeId !== descriptor.employeeId || receipt.baseSha256 !== baseSha256) continue;
      if (receipt.schemaVersion !== 1 || receipt.event !== 'operator_abandoned' || receipt.ownership !== 'unknown' ||
          receipt.toolOutcome !== 'unknown' || receipt.humanStop !== false || !Array.isArray(receipt.selectedIds) ||
          !receipt.selectedIds.length || receipt.selectedIds.length > 32 || new Set(receipt.selectedIds).size !== receipt.selectedIds.length ||
          receipt.selectedIds.some((id: any) => typeof id !== 'string' || !/^exec-[a-f0-9-]{36}$/.test(id) || !pending.includes(id)) ||
          sha(Buffer.from(receipt.originalBaseBase64,'base64')) !== baseSha256 ||
          row.key !== sha(descriptor.sessionId+'\0'+descriptor.employeeId+'\0'+baseSha256+'\0'+receipt.selectedIds.join('\0')))
        throw new Error('Invalid immutable abandonment receipt');
      receipt.selectedIds.forEach((id: string) => excluded.add(id));
    }
    // Never let legacy abandonment remove an occurrence tracked by any native generation.
    const directory = statePath + '.generations';
    const names = fs.readdirSync(directory);
    if (names.length > 128) throw new Error('Generation inventory unknown');
    for (const name of names) {
      if (!/^[a-f0-9-]{36}\.json$/.test(name)) throw new Error('Generation state unknown');
      const ids = JSON.parse(read(path.join(directory,name)).toString());
      if (!Array.isArray(ids) || ids.some((id: any) => typeof id !== 'string')) throw new Error('Generation state unknown');
      if (ids.some((id: string) => excluded.has(id))) throw new Error('Abandoned item has a live generation occurrence');
    }
    return pending.filter(id => !excluded.has(id));
  } finally { database.close(); }
}
