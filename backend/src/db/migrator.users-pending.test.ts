import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';
import { registerCustomFunctions } from './connection.js';
import { runMigrations } from './migrator.js';
import type { Logger } from '../services/logger.js';

const migrationsDir = path.resolve(process.cwd(), 'src/migrations');
const logger: Logger = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} };

function migratedDatabase(): Database.Database {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  registerCustomFunctions(db);
  runMigrations(db, migrationsDir, logger);
  return db;
}

function addUser(db: Database.Database, id: string, status = 'active') {
  db.prepare(
    "INSERT INTO users (id, email, display_name, password_hash, status) VALUES (?, ?, 'U', 'x', ?)",
  ).run(id, `${id}@example.test`, status);
}

/** Tables whose foreign keys point at users, as "table.column". */
function referencesToUsers(db: Database.Database): string[] {
  return (
    db
      .prepare(
        `SELECT m.name || '.' || p."from" AS ref FROM sqlite_master m, pragma_foreign_key_list(m.name) p
         WHERE m.type = 'table' AND p."table" = 'users' ORDER BY ref`,
      )
      .all() as { ref: string }[]
  ).map((r) => r.ref);
}

describe('175: users.status accepts pending', () => {
  it('stores a pending account', () => {
    const db = migratedDatabase();
    addUser(db, 'p1', 'pending');
    expect(db.prepare("SELECT status FROM users WHERE id = 'p1'").get()).toEqual({ status: 'pending' });
    expect(() => addUser(db, 'x1', 'bogus')).toThrow(/CHECK constraint/);
  });

  /* The rebuild must not leave children pointing at the scratch table -- the
     trap 031 and 041 fell into with events. */
  it('leaves every foreign key pointing at users, and cascades still work', () => {
    const db = migratedDatabase();
    const strays = db
      .prepare("SELECT name FROM sqlite_master WHERE sql LIKE '%_users_new%'")
      .all();
    expect(strays).toEqual([]);
    expect(referencesToUsers(db)).toEqual(
      expect.arrayContaining(['refresh_tokens.user_id', 'user_settings.user_id', 'invite_tokens.invited_by']),
    );

    addUser(db, 'u1');
    db.prepare(
      "INSERT INTO refresh_tokens (id, user_id, token_hash, expires_at) VALUES ('t1', 'u1', 'h', '2099-01-01')",
    ).run();
    db.prepare("DELETE FROM users WHERE id = 'u1'").run();
    expect(db.prepare('SELECT COUNT(*) AS n FROM refresh_tokens').get()).toEqual({ n: 0 });
    expect(db.pragma('foreign_key_check')).toEqual([]);
  });

  it('rolls back: pending requests are dropped, everyone else is kept', () => {
    const db = migratedDatabase();
    addUser(db, 'a1');
    addUser(db, 'p1', 'pending');
    const before = referencesToUsers(db);

    db.pragma('foreign_keys = OFF');
    for (const file of ['176-site-url-setting-down.sql', '175-users-pending-status-down.sql']) {
      db.exec(fs.readFileSync(path.join(migrationsDir, file), 'utf-8'));
    }
    db.pragma('foreign_keys = ON');

    expect(db.prepare('SELECT id FROM users ORDER BY id').all()).toEqual([{ id: 'a1' }]);
    expect(() => addUser(db, 'p2', 'pending')).toThrow(/CHECK constraint/);
    expect(referencesToUsers(db)).toEqual(before);
    expect(db.pragma('foreign_key_check')).toEqual([]);
    expect(db.prepare("SELECT COUNT(*) AS n FROM app_settings WHERE key = 'site_url'").get()).toEqual({ n: 0 });
  });
});

describe('176: site_url setting', () => {
  it('is seeded empty', () => {
    const db = migratedDatabase();
    expect(db.prepare("SELECT value, value_type FROM app_settings WHERE key = 'site_url'").get()).toEqual({
      value: null,
      value_type: 'string',
    });
  });
});
