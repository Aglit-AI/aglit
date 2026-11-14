import type { D1Database } from '@cloudflare/workers-types';

export type SessionAuthorityEnv = { SESSION_AUTHORITY?: D1Database };

export async function publishSessionPolicy(
  db: D1Database,
  accountId: string,
  version: string,
  enrollingSessionId?: string
): Promise<void> {
  const updateAccount = db.prepare(`
    INSERT INTO session_accounts (account_id, generation, passkey_version, enrolling_session_id)
    VALUES (?1, 0, ?2, ?3)
    ON CONFLICT(account_id) DO UPDATE SET
      generation = generation + (excluded.passkey_version <> '' AND passkey_version <> excluded.passkey_version),
      passkey_version = excluded.passkey_version,
      enrolling_session_id = excluded.enrolling_session_id
    WHERE passkey_version <> excluded.passkey_version
  `).bind(accountId, version, enrollingSessionId ?? null);
  if (!enrollingSessionId) {
    await updateAccount.run();
    return;
  }
  await db.batch([
    updateAccount,
    db.prepare(`
      UPDATE account_sessions SET generation = (
        SELECT generation FROM session_accounts WHERE account_id = ?1
      )
      WHERE account_id = ?1 AND session_id = ?2 AND revoked = 0 AND generation < (
        SELECT generation FROM session_accounts WHERE account_id = ?1
      )
    `).bind(accountId, enrollingSessionId),
  ]);
}

export async function registerAccountSession(
  db: D1Database, accountId: string, sessionId: string, expiresAt: number
): Promise<void> {
  const insert = db.prepare(`
    INSERT INTO account_sessions (session_id, account_id, generation, expires_at)
    SELECT ?1, account_id, generation, ?3 FROM session_accounts WHERE account_id = ?2
  `).bind(sessionId, accountId, expiresAt);
  const prune = db.prepare(`
    DELETE FROM account_sessions WHERE session_id IN (
      SELECT session_id FROM account_sessions WHERE expires_at <= ?1 ORDER BY expires_at LIMIT 32
    )
  `).bind(Date.now());
  const [result] = await db.batch([insert, prune]);
  if (result.meta.changes !== 1) throw new Error('Session account policy is unavailable');
}

export function readAccountSession(db: D1Database, sessionId: string) {
  return db.prepare(`
    SELECT a.passkey_version, a.enrolling_session_id FROM account_sessions s
    JOIN session_accounts a ON a.account_id = s.account_id AND a.generation = s.generation
    WHERE s.session_id = ?1 AND s.revoked = 0 AND s.expires_at > ?2
  `).bind(sessionId, Date.now()).first<{ passkey_version: string; enrolling_session_id: string | null }>();
}

export async function revokeAccountSession(db: D1Database, sessionId: string): Promise<void> {
  await db.prepare('UPDATE account_sessions SET revoked = 1 WHERE session_id = ?1').bind(sessionId).run();
}
