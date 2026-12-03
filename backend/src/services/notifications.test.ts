import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

let db: Database.Database;
vi.mock('../db/connection.js', () => ({ getDatabase: () => db }));

const { activeAdmins, createNotificationService, emailChannel } = await import('./notifications.js');

const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
const notice = { title: 'New account request', body: ['Pat asked to join.'], path: '/admin/users' };

beforeEach(() => {
  db = new Database(':memory:');
  db.exec(`
    CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT, display_name TEXT, role TEXT, status TEXT);
    CREATE TABLE app_settings (key TEXT PRIMARY KEY, value TEXT, value_type TEXT DEFAULT 'string');
    INSERT INTO users VALUES
      ('1', 'boss@example.test', 'Boss', 'admin', 'active'),
      ('2', 'gone@example.test', 'Gone', 'admin', 'suspended'),
      ('3', 'ed@example.test', 'Ed', 'editor', 'active');
  `);
  vi.clearAllMocks();
});
afterEach(() => db.close());

describe('activeAdmins', () => {
  it('is only admins who can still sign in', () => {
    expect(activeAdmins()).toEqual([{ email: 'boss@example.test', display_name: 'Boss' }]);
  });
});

describe('notifyAdmins', () => {
  it('hands the notice to every channel', async () => {
    const deliver = vi.fn().mockResolvedValue(undefined);
    const service = createNotificationService(logger, [{ name: 'test', deliver }]);
    expect(await service.notifyAdmins(notice)).toEqual([{ channel: 'test', ok: true }]);
    expect(deliver).toHaveBeenCalledWith(notice, [{ email: 'boss@example.test', display_name: 'Boss' }]);
  });

  it('logs a failing channel instead of throwing, and still runs the others', async () => {
    const good = vi.fn().mockResolvedValue(undefined);
    const service = createNotificationService(logger, [
      { name: 'broken', deliver: vi.fn().mockRejectedValue(new Error('down')) },
      { name: 'good', deliver: good },
    ]);
    const results = await service.notifyAdmins(notice);
    expect(results).toEqual([
      { channel: 'broken', ok: false },
      { channel: 'good', ok: true },
    ]);
    expect(good).toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalled();
  });
});

describe('emailChannel', () => {
  it('sends each admin their own message, linking to the site', async () => {
    db.prepare("INSERT INTO app_settings (key, value) VALUES ('site_url', 'https://tree.example.test')").run();
    const send = vi.fn().mockResolvedValue(undefined);
    await emailChannel({ send } as never).deliver(notice, [
      { email: 'a@example.test', display_name: 'A' },
      { email: 'b@example.test', display_name: 'B' },
    ]);
    expect(send.mock.calls.map((c) => c[0].to)).toEqual(['a@example.test', 'b@example.test']);
    expect(send.mock.calls[0][0].text).toContain('https://tree.example.test/admin/users');
  });
});
