CREATE TABLE session_accounts (
  account_id TEXT PRIMARY KEY NOT NULL,
  generation INTEGER NOT NULL,
  passkey_version TEXT NOT NULL,
  enrolling_session_id TEXT
);

CREATE TABLE account_sessions (
  session_id TEXT PRIMARY KEY NOT NULL,
  account_id TEXT NOT NULL REFERENCES session_accounts(account_id),
  generation INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  revoked INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX account_sessions_expiry ON account_sessions(expires_at);
