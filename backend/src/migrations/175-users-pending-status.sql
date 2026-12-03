-- Issue #88: self-registration puts a new account in a 'pending' status until
-- an admin approves it. users.status is a CHECK-constrained column, and SQLite
-- cannot ALTER a CHECK constraint, so the table is rebuilt.
--
-- The rebuild builds the new table under a temporary name and renames it into
-- place (the shape 028 used). Renaming the *old* table aside first is what
-- rewrote child foreign keys to a dropped events_old in 031/041 -- with
-- legacy_alter_table off, SQLite repoints references to a renamed table. Here
-- nothing references _users_new, so refresh_tokens, audit_log, user_settings
-- and the rest keep pointing at users. The migrator runs with foreign keys
-- off, so dropping users does not cascade into them.
CREATE TABLE _users_new (
  id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  display_name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'viewer' CHECK (role IN ('admin', 'editor', 'limited_editor', 'viewer')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive', 'suspended', 'pending')),
  home_person_id TEXT REFERENCES persons(id) ON DELETE SET NULL,
  last_login_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

INSERT INTO _users_new (id, email, display_name, password_hash, role, status, home_person_id, last_login_at, created_at, updated_at)
  SELECT id, email, display_name, password_hash, role, status, home_person_id, last_login_at, created_at, updated_at FROM users;
DROP TABLE users;
ALTER TABLE _users_new RENAME TO users;

CREATE INDEX IF NOT EXISTS idx_users_email ON users(email);
CREATE INDEX IF NOT EXISTS idx_users_status ON users(status);
