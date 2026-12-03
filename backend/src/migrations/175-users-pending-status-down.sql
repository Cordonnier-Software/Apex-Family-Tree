-- Rollback for 175-users-pending-status.sql. A pending account cannot exist
-- under the old constraint, so requests still awaiting approval are dropped
-- (with their settings rows) rather than silently approved.
DELETE FROM user_settings WHERE user_id IN (SELECT id FROM users WHERE status = 'pending');
DELETE FROM users WHERE status = 'pending';

CREATE TABLE _users_new (
  id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  display_name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'viewer' CHECK (role IN ('admin', 'editor', 'limited_editor', 'viewer')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive', 'suspended')),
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
