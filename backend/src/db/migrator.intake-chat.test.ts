import fs from 'fs';
import path from 'path';
import Database from 'better-sqlite3';
import { describe, expect, it, vi } from 'vitest';
import { runMigrations } from './migrator.js';

const migrationsDir = path.join(__dirname, '../migrations');
const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as never;

function seeded() {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  runMigrations(db, migrationsDir, logger);
  db.prepare("INSERT INTO ai_jobs (id, kind, provider, model) VALUES ('j1', 'extract', 'p', 'm')").run();
  db.prepare("INSERT INTO intake_items (id, source_text, source_hash, ai_job_id) VALUES ('i1', 'x', 'h', 'j1')").run();
  return db;
}

describe('179 intake review chat', () => {
  it('accepts review jobs and stores messages that go with their item', () => {
    const db = seeded();
    db.prepare("INSERT INTO ai_jobs (id, kind, provider, model) VALUES ('j2', 'review', 'p', 'm')").run();
    db.prepare("INSERT INTO intake_messages (id, intake_item_id, role, content, ai_job_id) VALUES ('m1', 'i1', 'user', 'hi', 'j2')").run();
    db.prepare("DELETE FROM intake_items WHERE id = 'i1'").run();
    expect(db.prepare('SELECT COUNT(*) AS n FROM intake_messages').get()).toEqual({ n: 0 });
  });

  it('rolls back, keeping the other jobs and their links', () => {
    const db = seeded();
    db.pragma('foreign_keys = OFF');
    db.exec(fs.readFileSync(path.join(migrationsDir, '179-intake-review-chat-down.sql'), 'utf-8'));
    expect(db.prepare("SELECT ai_job_id FROM intake_items WHERE id = 'i1'").get()).toEqual({ ai_job_id: 'j1' });
    expect(db.pragma('foreign_key_check')).toEqual([]);
    expect(() => db.prepare("INSERT INTO ai_jobs (id, kind, provider, model) VALUES ('j3', 'review', 'p', 'm')").run()).toThrow();
  });
});
