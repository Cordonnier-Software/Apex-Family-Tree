import Database from 'better-sqlite3';
import express from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

let db: Database.Database;
vi.mock('../db/connection.js', () => ({ getDatabase: () => db }));

/* Email is stubbed at the service seam: what is under test is who gets told
   what, not SMTP (services/email.test.ts covers that). */
const stub = vi.hoisted(() => ({
  send: vi.fn().mockResolvedValue(undefined),
  sendTest: vi.fn().mockResolvedValue(undefined),
  sendInvite: vi.fn().mockResolvedValue(true),
  sendPasswordReset: vi.fn().mockResolvedValue(true),
  notifyAdmins: vi.fn().mockResolvedValue([]),
}));
vi.mock('../services/email.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../services/email.js')>()),
  createEmailService: () => stub,
}));
vi.mock('../services/notifications.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../services/notifications.js')>()),
  createNotificationService: () => ({ notifyAdmins: stub.notifyAdmins }),
}));

const { authRouter } = await import('./auth.js');
const { adminRouter } = await import('./admin.js');
const { settingsRouter } = await import('./settings.js');
const { EmailNotConfiguredError } = await import('../services/email.js');

const migrationsDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'migrations');

function buildApp(asAdmin = false) {
  const app = express();
  app.use(express.json());
  app.use('/api/auth', authRouter);
  if (asAdmin) {
    app.use((req, _res, next) => {
      req.user = { userId: 'admin-1', email: 'boss@example.test', role: 'admin' };
      next();
    });
    app.use('/api/v1/admin', adminRouter);
    app.use('/api/v1/admin', settingsRouter);
  }
  return app;
}

let addressCounter = 0;
const nextAddress = () => `198.51.100.${(addressCounter += 1) % 250}`;
function signup(body: Record<string, unknown>) {
  return request(buildApp()).post('/api/auth/register').set('cf-connecting-ip', nextAddress()).send(body);
}
function login(email: string, password: string) {
  return request(buildApp()).post('/api/auth/login').set('cf-connecting-ip', nextAddress()).send({ email, password });
}

const REQUEST = { email: 'cousin@example.test', display_name: 'Cousin Pat', password: 'goodpass1' };

function openRegistration(open = true) {
  db.prepare("INSERT OR REPLACE INTO app_settings (key, value, value_type) VALUES ('allow_registration', ?, 'boolean')").run(
    String(open),
  );
}
function user(email = REQUEST.email) {
  return db.prepare('SELECT id, role, status FROM users WHERE email = ?').get(email) as
    | { id: string; role: string; status: string }
    | undefined;
}

beforeEach(() => {
  db = new Database(':memory:');
  db.exec(`
    CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT UNIQUE COLLATE NOCASE, display_name TEXT,
      password_hash TEXT, role TEXT, status TEXT DEFAULT 'active', home_person_id TEXT,
      last_login_at TEXT, created_at TEXT, updated_at TEXT);
    CREATE TABLE refresh_tokens (id TEXT PRIMARY KEY, user_id TEXT, token_hash TEXT, expires_at TEXT, created_at TEXT);
    CREATE TABLE invite_tokens (id TEXT PRIMARY KEY, token TEXT UNIQUE, email TEXT, role TEXT,
      invited_by TEXT, message TEXT, expires_at TEXT, used_at TEXT, created_at TEXT);
    CREATE TABLE app_settings (key TEXT PRIMARY KEY, value TEXT, value_type TEXT NOT NULL DEFAULT 'string',
      description TEXT, updated_at TEXT);
  `);
  for (const file of ['026-audit-log.sql', '064-audit-log-bulk-actions.sql', '065-invite-codes.sql']) {
    db.exec(fs.readFileSync(path.join(migrationsDir, file), 'utf-8'));
  }
  vi.clearAllMocks();
});
afterEach(() => db.close());

describe('GET /auth/registration', () => {
  it('tells the sign-up page whether requests are open', async () => {
    expect((await request(buildApp()).get('/api/auth/registration')).body).toEqual({ selfRegistration: false, publicTree: false });
    openRegistration();
    expect((await request(buildApp()).get('/api/auth/registration')).body).toEqual({ selfRegistration: true, publicTree: false });
  });
});

describe('POST /auth/register without an invite', () => {
  it('still requires a code while registration is closed', async () => {
    const res = await signup(REQUEST);
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/invite code is required/);
    expect(user()).toBeUndefined();
  });

  it('creates a pending viewer with no session, and tells the admins and the applicant', async () => {
    openRegistration();
    const res = await signup(REQUEST);

    expect(res.status).toBe(202);
    expect(res.body).toEqual({ pending: true });
    expect(res.headers['set-cookie']).toBeUndefined();
    expect(user()).toMatchObject({ role: 'viewer', status: 'pending' });

    expect(stub.notifyAdmins).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'New account request', path: '/admin/users' }),
    );
    expect(stub.notifyAdmins.mock.calls[0][0].body.join(' ')).toContain('cousin@example.test');
    expect(stub.send).toHaveBeenCalledWith(expect.objectContaining({ to: REQUEST.email }));
  });

  it('records the request in the audit log, with no actor', async () => {
    openRegistration();
    await signup(REQUEST);
    const row = db.prepare("SELECT action, user_id, new_values FROM audit_log WHERE entity_type = 'user'").get() as {
      action: string;
      user_id: string | null;
      new_values: string;
    };
    expect(row.action).toBe('create');
    expect(row.user_id).toBeNull();
    expect(JSON.parse(row.new_values)._meta).toMatchObject({ via: 'self_registration' });
    expect(row.new_values).not.toContain('password');
  });

  it('turns away an address that already has an account', async () => {
    openRegistration();
    await signup(REQUEST);
    const again = await signup({ ...REQUEST, display_name: 'Someone else' });
    expect(again.status).toBe(409);
  });

  it('succeeds even when no email can be sent', async () => {
    openRegistration();
    stub.send.mockRejectedValueOnce(new EmailNotConfiguredError());
    const res = await signup(REQUEST);
    expect(res.status).toBe(202);
  });
});

describe('POST /auth/login for a pending account', () => {
  beforeEach(async () => {
    openRegistration();
    await signup(REQUEST);
  });

  it('says "awaiting approval" only to someone who knows the password', async () => {
    const wrong = await login(REQUEST.email, 'wrongpass1');
    expect(wrong.status).toBe(401);
    expect(JSON.stringify(wrong.body)).not.toMatch(/approv/i);

    const right = await login(REQUEST.email, REQUEST.password);
    expect(right.status).toBe(403);
    expect(right.body.code).toBe('pending_approval');
    expect(right.headers['set-cookie']).toBeUndefined();
  });
});

describe('approving and denying requests', () => {
  beforeEach(async () => {
    openRegistration();
    await signup(REQUEST);
    vi.clearAllMocks();
  });

  it('approve: activates with the chosen role, emails the person, and lets them sign in', async () => {
    const { id } = user()!;
    const res = await request(buildApp(true))
      .post(`/api/v1/admin/users/${id}/approve`)
      .set('Origin', 'https://tree.example.test')
      .send({ role: 'editor' });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ user: { status: 'active', role: 'editor' }, emailSent: true });
    expect(stub.send).toHaveBeenCalledWith(expect.objectContaining({ to: REQUEST.email }));
    expect(stub.send.mock.calls[0][0].text).toContain('https://tree.example.test/login');

    expect((await login(REQUEST.email, REQUEST.password)).status).toBe(200);
  });

  it('approve: will not hand out admin', async () => {
    const { id } = user()!;
    const res = await request(buildApp(true)).post(`/api/v1/admin/users/${id}/approve`).send({ role: 'admin' });
    expect(res.status).toBe(400);
    expect(user()!.status).toBe('pending');
  });

  it('approve: still succeeds when the email cannot go out', async () => {
    stub.send.mockRejectedValueOnce(new Error('smtp down'));
    const { id } = user()!;
    const res = await request(buildApp(true)).post(`/api/v1/admin/users/${id}/approve`).send({});
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ user: { status: 'active', role: 'viewer' }, emailSent: false });
  });

  it('deny: deletes the request, so the address can ask again', async () => {
    const { id } = user()!;
    const res = await request(buildApp(true)).post(`/api/v1/admin/users/${id}/deny`);
    expect(res.status).toBe(200);
    expect(user()).toBeUndefined();
    expect(stub.send).not.toHaveBeenCalled();
  });

  it('only acts on pending accounts', async () => {
    db.prepare(
      "INSERT INTO users (id, email, display_name, password_hash, role, status) VALUES ('a2', 'ed@example.test', 'Ed', 'x', 'editor', 'active')",
    ).run();
    expect((await request(buildApp(true)).post('/api/v1/admin/users/a2/deny')).status).toBe(409);
    expect((await request(buildApp(true)).post('/api/v1/admin/users/a2/approve').send({})).status).toBe(409);
    expect((await request(buildApp(true)).post('/api/v1/admin/users/nobody/deny')).status).toBe(404);
    expect(user('ed@example.test')).toBeDefined();
  });
});

describe('POST /admin/settings/smtp/test', () => {
  it('sends to the signed-in admin', async () => {
    const res = await request(buildApp(true)).post('/api/v1/admin/settings/smtp/test');
    expect(res.status).toBe(200);
    expect(stub.sendTest).toHaveBeenCalledWith('boss@example.test');
  });

  it('passes the mail server\'s complaint back', async () => {
    stub.sendTest.mockRejectedValueOnce(new Error('535-5.7.8 Username and Password not accepted'));
    const res = await request(buildApp(true)).post('/api/v1/admin/settings/smtp/test');
    expect(res.status).toBe(502);
    expect(res.body.error).toContain('535');
  });

  it('says plainly when email is not set up', async () => {
    stub.sendTest.mockRejectedValueOnce(new EmailNotConfiguredError());
    const res = await request(buildApp(true)).post('/api/v1/admin/settings/smtp/test');
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/not configured/);
  });
});

describe('PUT /admin/settings site_url', () => {
  it('accepts an https address and rejects anything else', async () => {
    const app = buildApp(true);
    const ok = await request(app).put('/api/v1/admin/settings').send({ settings: { site_url: 'https://tree.example.test' } });
    expect(ok.status).toBe(200);
    const bad = await request(app).put('/api/v1/admin/settings').send({ settings: { site_url: 'tree.example.test' } });
    expect(bad.status).toBe(400);
  });
});
