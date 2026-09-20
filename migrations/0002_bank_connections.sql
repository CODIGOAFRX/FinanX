-- D1 has no PostgreSQL RLS. All bank repositories require a session-derived user_id.
ALTER TABLE finance_states ADD COLUMN last_write_token TEXT;
CREATE TABLE bank_connections (
 id TEXT PRIMARY KEY,
 user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 provider TEXT NOT NULL DEFAULT 'enablebanking',
 aspsp_name TEXT NOT NULL,
 aspsp_country TEXT NOT NULL,
 session_encrypted TEXT,
 consent_expires_at TEXT NOT NULL,
 last_synced_at TEXT,
 last_attempt_at INTEGER,
 last_sync_error TEXT,
 status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','expired','revoked','error')),
 created_at INTEGER NOT NULL,
 UNIQUE(user_id,aspsp_name,aspsp_country),
 UNIQUE(id,user_id)
);
CREATE TABLE bank_account_links (
 id TEXT PRIMARY KEY,
 user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 connection_id TEXT NOT NULL,
 account_id TEXT,
 external_account_id TEXT NOT NULL,
 identity_hash TEXT NOT NULL,
 iban_hash TEXT,
 iban_masked TEXT,
 label TEXT NOT NULL,
 currency TEXT NOT NULL,
 is_sync_enabled INTEGER NOT NULL DEFAULT 0 CHECK(is_sync_enabled IN (0,1)),
 initialize_balance INTEGER NOT NULL DEFAULT 0 CHECK(initialize_balance IN (0,1)),
 available INTEGER NOT NULL DEFAULT 1 CHECK(available IN (0,1)),
 created_at INTEGER NOT NULL,
 UNIQUE(user_id,connection_id,identity_hash),
 FOREIGN KEY(connection_id,user_id) REFERENCES bank_connections(id,user_id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX bank_one_link_per_account ON bank_account_links(user_id,account_id) WHERE account_id IS NOT NULL AND is_sync_enabled=1;
CREATE TABLE categorization_rules (
 id TEXT PRIMARY KEY,
 user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 match_text TEXT NOT NULL,
 match_type TEXT NOT NULL CHECK(match_type IN ('contains','starts_with','exact')),
 category TEXT NOT NULL,
 priority INTEGER NOT NULL DEFAULT 0,
 created_at INTEGER NOT NULL
);
CREATE INDEX bank_connections_owner ON bank_connections(user_id);
CREATE INDEX bank_links_owner ON bank_account_links(user_id);
CREATE UNIQUE INDEX bank_link_identity ON bank_account_links(user_id,identity_hash);
CREATE INDEX bank_rules_owner ON categorization_rules(user_id,priority DESC);
CREATE TABLE bank_oauth_states (
 state_hash TEXT PRIMARY KEY,
 user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 session_token_hash TEXT NOT NULL,
 connection_id TEXT,
 aspsp_name TEXT NOT NULL,
 aspsp_country TEXT NOT NULL,
 expires_at INTEGER NOT NULL
);
CREATE INDEX bank_oauth_expiry ON bank_oauth_states(expires_at);
CREATE TABLE bank_sync_locks (
 user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
 owner TEXT NOT NULL,
 expires_at INTEGER NOT NULL
);
