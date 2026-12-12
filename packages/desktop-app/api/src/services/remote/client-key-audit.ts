import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';

/**
 * Append-only local record of which account each client key belongs to, when it was
 * enrolled, used and revoked. Device-owned: it never leaves this computer. Session records
 * are deleted after revocation, so this journal is the lasting history. Holds no key
 * material: keys appear only as SHA-256 fingerprints.
 *
 * Two files of at most 5 MB each: `client-key-audit.jsonl` and the previous `.1`.
 */
const MAX_BYTES = 5 * 1024 * 1024;
const USE_WINDOW_MS = 60 * 60_000;
export type ClientKeyAuditEvent =
  | { event: 'enrolled'; email: string; signingPublicKey?: string | null; sessionId: string;
      deviceLabel?: string | null; ipAddress?: string | null; userAgentSummary?: string | null }
  | { event: 'used'; email: string; signingPublicKey?: string | null; sessionId: string;
      ipAddress?: string | null; count: number; since: string }
  | { event: 'revoked'; email: string; signingPublicKey?: string | null; sessionId: string; by: string;
      createdAt?: string; lastAccessedAt?: string | null; deviceLabel?: string | null; ipAddress?: string | null }
  | { event: 'account_revoked'; email: string; by: string; cutoff: string; sessions: number }
  | { event: 'account_cleanup'; email: string; by: string; cutoff: string; sessions: number;
      challenges: number; responses: number; outcome: 'completed' | 'failed' };

export const clientKeyFingerprint = (signingPublicKey?: string | null): string | null =>
  signingPublicKey ? createHash('sha256').update(signingPublicKey).digest('hex') : null;

const auditPath = (profile: string) => path.join(profile, 'security', 'client-key-audit.jsonl');

export function recordClientKeyAudit(profile: string | null | undefined, entry: ClientKeyAuditEvent): void {
  if (!profile) return;
  const { signingPublicKey, ...rest } = entry as ClientKeyAuditEvent & { signingPublicKey?: string | null };
  const line = JSON.stringify({ at: new Date().toISOString(), ...rest,
    ...('signingPublicKey' in entry ? { keyFingerprint: clientKeyFingerprint(signingPublicKey) } : {}) }) + '\n';
  try {
    const file = auditPath(profile);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    try { if (fs.statSync(file).size + line.length > MAX_BYTES) fs.renameSync(file, `${file}.1`); } catch { /* New file. */ }
    fs.appendFileSync(file, line, { encoding: 'utf8', mode: 0o600 });
  } catch (error) {
    // Auditing never blocks authentication; a failure is visible in the log.
    console.warn('[ClientKeyAudit] Failed to append audit entry', (error as Error)?.message);
  }
}

/** One `used` row per session per hour, with the number of uses since the previous row. */
export class ClientKeyUseRecorder {
  private readonly windows = new Map<string, { since: number; count: number }>();
  constructor(private readonly profile: () => string | null | undefined) {}
  note(session: { sessionId: string; userEmail: string; signingPublicKey?: string | null; ipAddress?: string | null }): void {
    const now = Date.now();
    const current = this.windows.get(session.sessionId);
    if (current && now - current.since < USE_WINDOW_MS) { current.count += 1; return; }
    if (this.windows.size > 5000) this.windows.clear();
    this.windows.set(session.sessionId, { since: now, count: 1 });
    recordClientKeyAudit(this.profile(), { event: 'used', email: session.userEmail,
      signingPublicKey: session.signingPublicKey, sessionId: session.sessionId,
      ipAddress: session.ipAddress ?? null, count: (current?.count ?? 0) + 1,
      since: new Date(current?.since ?? now).toISOString() });
  }
  forget(sessionId: string): void { this.windows.delete(sessionId); }
}
