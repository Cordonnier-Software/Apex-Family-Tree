import Database from 'better-sqlite3';
import express from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

let db: Database.Database;
vi.mock('../db/connection.js', () => ({ getDatabase: () => db }));

const stub = vi.hoisted(() => ({
  send: vi.fn().mockResolvedValue(undefined),
  sendTest: vi.fn().mockResolvedValue(undefined),
  sendInvite: vi.fn().mockResolvedValue(true),
  sendPasswordReset: vi.fn().mockResolvedValue(true),
}));
vi.mock('../services/email.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../services/email.js')>()),
  createEmailService: () => stub,
}));

const { authRouter } = await import('./auth.js');
const { hashPassword, verifyPassword } = await import('../services/auth.js');

const migrationsDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'migrations');

let addressCounter = 0;
function post(url: string, body: Record<string, unknown>) {
  const app = express();
  app.use(express.json());
  app.use('/api/auth', authRouter);
  return request(app)
    .post(url)
    .set('cf-connecting-ip', `192.0.2.${(addressCounter += 1) % 250}`)
    .send(body);
}

async function addUser(id: string, email: string, status = 'active') {
  db.prepare(
    "INSERT INTO users (id, email, display_name, password_hash, role, status) VALUES (?, ?, 'U', ?, 'editor', ?)",
  ).run(id, email, await hashPassword('oldpass12'), status);
}

/** Asks for a reset and returns the raw token the email would have carried. */
async function requestReset(email: string) {
  stub.sendPasswordReset.mockClear();
  const res = await post('/api/auth/forgot-password', { email });
  expect(res.status).toBe(200);
  return stub.sendPasswordReset.mock.calls[0]?.[1] as string | undefined;
}

const tokens = () => db.prepare('SELECT * FROM password_reset_tokens').all() as { user_id: string; used_at: string | null }[];

beforeEach(() => {
  db = new Database(':memory:');
  db.exec(`
    CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT UNIQUE COLLATE NOCASE, display_name TEXT,
      password_hash TEXT, role TEXT, status TEXT DEFAULT 'active', home_person_id TEXT,
      last_login_at TEXT, created_at TEXT, updated_at TEXT);
    CREATE TABLE refresh_tokens (id TEXT PRIMARY KEY, user_id TEXT, token_hash TEXT, expires_at TEXT, created_at TEXT);
    CREATE TABLE app_settings (key TEXT PRIMARY KEY, value TEXT, value_type TEXT NOT NULL DEFAULT 'string',
      description TEXT, updated_at TEXT);
  `);
  for (const file of ['005-password-reset-tokens.sql', '026-audit-log.sql', '064-audit-log-bulk-actions.sql']) {
    db.exec(fs.readFileSync(path.join(migrationsDir, file), 'utf-8'));
  }
  vi.clearAllMocks();
});
afterEach(() => db.close());

describe('POST /auth/forgot-password', () => {
  it('emails an active account a single-use token, stored only as a hash', async () => {
    await addUser('u1', 'pat@example.test');
    const token = await requestReset('PAT@example.test');

    expect(token).toMatch(/\S{20,}/);
    expect(stub.sendPasswordReset).toHaveBeenCalledWith('pat@example.test', token);
    const stored = JSON.stringify(db.prepare('SELECT * FROM password_reset_tokens').all());
    expect(stored).not.toContain(token);
  });

  it('answers identically for unknown, pending and suspended addresses, and sends nothing', async () => {
    await addUser('u1', 'pat@example.test');
    await addUser('p1', 'pending@example.test', 'pending');
    await addUser('s1', 'gone@example.test', 'suspended');

    const known = await post('/api/auth/forgot-password', { email: 'pat@example.test' });
    stub.sendPasswordReset.mockClear();
    for (const email of ['nobody@example.test', 'pending@example.test', 'gone@example.test', '']) {
      const res = await post('/api/auth/forgot-password', { email });
      expect(res.status).toBe(200);
      expect(res.body).toEqual(known.body);
    }
    expect(stub.sendPasswordReset).not.toHaveBeenCalled();
  });

  it('retires an earlier link when a new one is requested', async () => {
    await addUser('u1', 'pat@example.test');
    const first = await requestReset('pat@example.test');
    const second = await requestReset('pat@example.test');

    expect(tokens()).toHaveLength(1);
    expect((await post('/api/auth/reset-password', { token: first, password: 'newpass12' })).status).toBe(400);
    expect((await post('/api/auth/reset-password', { token: second, password: 'newpass12' })).status).toBe(200);
  });
});

describe('POST /auth/reset-password', () => {
  beforeEach(async () => {
    await addUser('u1', 'pat@example.test');
    db.prepare("INSERT INTO refresh_tokens (id, user_id, token_hash, expires_at) VALUES ('r1', 'u1', 'h', '2099-01-01')").run();
  });

  it('sets the new password, spends the link, and signs the account out everywhere', async () => {
    const token = await requestReset('pat@example.test');
    const res = await post('/api/auth/reset-password', { token, password: 'newpass12' });

    expect(res.status).toBe(200);
    const { password_hash } = db.prepare("SELECT password_hash FROM users WHERE id = 'u1'").get() as { password_hash: string };
    expect(await verifyPassword(password_hash, 'newpass12')).toBe(true);
    expect(db.prepare('SELECT COUNT(*) AS n FROM refresh_tokens').get()).toEqual({ n: 0 });
    expect(tokens()[0].used_at).not.toBeNull();

    // Once only.
    const again = await post('/api/auth/reset-password', { token, password: 'another12' });
    expect(again.status).toBe(400);
  });

  it('holds the new password to the same rules as sign-up', async () => {
    const token = await requestReset('pat@example.test');
    const res = await post('/api/auth/reset-password', { token, password: 'nodigits' });
    expect(res.status).toBe(400);
    expect(tokens()[0].used_at).toBeNull();
  });

  it('refuses an expired link', async () => {
    const token = await requestReset('pat@example.test');
    db.prepare("UPDATE password_reset_tokens SET expires_at = '2000-01-01 00:00:00'").run();
    expect((await post('/api/auth/reset-password', { token, password: 'newpass12' })).status).toBe(400);
  });

  it('refuses a made-up token', async () => {
    expect((await post('/api/auth/reset-password', { token: 'nope', password: 'newpass12' })).status).toBe(400);
  });

  it('refuses a link for an account suspended since it was sent', async () => {
    const token = await requestReset('pat@example.test');
    db.prepare("UPDATE users SET status = 'suspended'").run();
    expect((await post('/api/auth/reset-password', { token, password: 'newpass12' })).status).toBe(400);
  });

  it('records the reset in the audit log without the password', async () => {
    const token = await requestReset('pat@example.test');
    await post('/api/auth/reset-password', { token, password: 'newpass12' });
    const row = db.prepare("SELECT new_values FROM audit_log WHERE entity_type = 'user'").get() as { new_values: string };
    expect(JSON.parse(row.new_values)).toMatchObject({ password_reset: true, _meta: { via: 'reset_link' } });
    expect(row.new_values).not.toContain('newpass12');
  });
});
