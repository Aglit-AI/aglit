import fs from 'fs';
import path from 'path';
import { inspectApprovalProjection, ownsApprovalCoverageFence } from './native-mcp-approval-projection';

export type NativeMcpRecoveryGate = 'pending' | 'clear' | 'unknown';
export type RecoveryApprovalStore = { kind: 'json' | 'sqlite'; filePath: string; uncommitted: boolean };
const MAX_BYTES = 2 * 1024 * 1024;
const MAX_RECORDS = 512;
function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
function readObject(filePath: string): Record<string, unknown> {
  const stat = fs.lstatSync(filePath);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_BYTES) throw new Error('Unknown recovery file');
  const parsed: unknown = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  if (!object(parsed)) throw new Error('Unknown recovery record');
  return parsed;
}
/** No normal list/get/hydration path: neither migration, pruning nor error-as-empty is allowed. */
export function inspectDurableRecoveryApprovals(
  store: RecoveryApprovalStore, sessionId: string, employeeId: string
): NativeMcpRecoveryGate {
  if (!sessionId || !employeeId || store.uncommitted) return 'unknown';
  let database: any;
  try {
    let entries: Array<[string, unknown]>;
    if (store.kind === 'json') {
      entries = Object.entries(readObject(store.filePath));
    } else if (store.kind === 'sqlite') {
      const stat = fs.lstatSync(store.filePath);
      if (!stat.isFile() || stat.isSymbolicLink()) return 'unknown';
      // No fallback or auto-initialization. Unsupported runtimes return unknown.
      const { DatabaseSync } = require('node:sqlite');
      database = new DatabaseSync(store.filePath, { readOnly: true });
      database.exec('PRAGMA busy_timeout = 100; BEGIN');
      if (!database.prepare('SELECT namespace FROM storage_migrations WHERE namespace = ?')
        .get('tool-approvals')) return 'unknown';
      const rows = database.prepare(
        'SELECT key, value FROM storage_entries WHERE namespace = ? AND deleted = 0 LIMIT ?'
      ).all('tool-approvals', MAX_RECORDS + 1);
      entries = rows.map((row: { key: string; value: string }) => [row.key, JSON.parse(row.value)]);
    } else return 'unknown';
    if (entries.length > MAX_RECORDS) return 'unknown';
    let pending = false;
    for (const [key, value] of entries) {
      if (!object(value) || value.id !== key || typeof value.employeeId !== 'string' ||
          typeof value.sessionId !== 'string' || !value.sessionId ||
          !['pending', 'approved', 'rejected'].includes(String(value.status))) return 'unknown';
      if (value.sessionId !== sessionId) continue;
      if (value.employeeId !== employeeId) return 'unknown';
      if (value.status === 'pending') pending = true;
    }
    return pending ? 'pending' : 'clear';
  } catch { return 'unknown'; }
  finally { if (database) { try { database.close(); } catch {} } }
}
/** Inspect only the authenticated session; absent/corrupt state cannot establish clear. */
export function inspectRecoverySession(sessionPath: string, employeeId: string): NativeMcpRecoveryGate {
  try {
    const config = readObject(path.join(sessionPath, 'session-config.json'));
    if (config.employeeId !== employeeId || config.pausedByUser === true ||
        config.terminalReason === 'stopped' || config.terminalReason === 'cancelled' ||
        (config.terminalReason !== undefined && config.terminalReason !== null &&
         config.terminalReason !== 'completed')) return 'unknown';
    // A small/empty history is not coverage authority. All supported manual
    // reconciliation requires the same positive projection as legacy abandonment.
    return inspectApprovalProjection(sessionPath,employeeId,ownsApprovalCoverageFence(sessionPath)).status;
  } catch { return 'unknown'; }
}
