import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

let db: Database.Database;
vi.mock('../db/connection.js', () => ({ getDatabase: () => db }));

const { createEmailService, composeMessage, siteUrl, EmailNotConfiguredError } = await import('./email.js');
const { encrypt } = await import('./encryption.js');

const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };

function setting(key: string, value: string | null, type = 'string') {
  db.prepare('INSERT OR REPLACE INTO app_settings (key, value, value_type) VALUES (?, ?, ?)').run(key, value, type);
}

function gmail() {
  setting('smtp_host', 'smtp.gmail.com');
  setting('smtp_port', '587');
  setting('smtp_secure', 'false');
  setting('smtp_user', 'tree@example.test');
  setting('smtp_pass', encrypt('abcd efgh ijkl mnop'), 'encrypted');
  setting('smtp_from', 'Family Tree <tree@example.test>');
}

beforeEach(() => {
  db = new Database(':memory:');
  db.exec(`CREATE TABLE app_settings (key TEXT PRIMARY KEY, value TEXT, value_type TEXT NOT NULL DEFAULT 'string',
    description TEXT, updated_at TEXT)`);
  vi.clearAllMocks();
});
afterEach(() => db.close());

describe('send', () => {
  it('connects with the saved settings and the decrypted app password', async () => {
    gmail();
    const sendMail = vi.fn().mockResolvedValue({});
    const makeTransport = vi.fn().mockReturnValue({ sendMail });

    await createEmailService(logger, makeTransport).sendTest('admin@example.test');

    expect(makeTransport).toHaveBeenCalledWith({
      host: 'smtp.gmail.com',
      port: 587,
      secure: false,
      user: 'tree@example.test',
      pass: 'abcd efgh ijkl mnop',
      from: 'Family Tree <tree@example.test>',
    });
    expect(sendMail).toHaveBeenCalledWith(
      expect.objectContaining({ from: 'Family Tree <tree@example.test>', to: 'admin@example.test' }),
    );
  });

  it('refuses to send without a host and From address', async () => {
    setting('smtp_host', 'smtp.gmail.com');
    const service = createEmailService(logger, vi.fn());
    await expect(service.sendTest('a@example.test')).rejects.toBeInstanceOf(EmailNotConfiguredError);
  });

  it('passes the SMTP error through, for the test button to show', async () => {
    gmail();
    const sendMail = vi.fn().mockRejectedValue(new Error('535-5.7.8 Username and Password not accepted'));
    const service = createEmailService(logger, () => ({ sendMail }));
    await expect(service.sendTest('a@example.test')).rejects.toThrow(/535/);
  });
});

describe('sendInvite', () => {
  it('links to the invitation on the site address', async () => {
    gmail();
    setting('site_url', 'https://tree.example.test/');
    const sendMail = vi.fn().mockResolvedValue({});
    const sent = await createEmailService(logger, () => ({ sendMail })).sendInvite('new@example.test', 'tok/en', 'Pat');

    expect(sent).toBe(true);
    const mail = sendMail.mock.calls[0][0];
    expect(mail.text).toContain('https://tree.example.test/register/tok%2Fen');
    expect(mail.html).toContain('https://tree.example.test/register/tok%2Fen');
  });

  it('falls back to the inviting admin\'s origin when no site address is set', async () => {
    gmail();
    const sendMail = vi.fn().mockResolvedValue({});
    await createEmailService(logger, () => ({ sendMail })).sendInvite('n@example.test', 't', 'Pat', undefined, 'https://a.example.test');
    expect(sendMail.mock.calls[0][0].text).toContain('https://a.example.test/register/t');
  });

  it('reports not-sent, without throwing, when email is not set up', async () => {
    setting('site_url', 'https://tree.example.test');
    const sent = await createEmailService(logger, vi.fn()).sendInvite('n@example.test', 't', 'Pat');
    expect(sent).toBe(false);
  });

  it('does not write the invite token to the log', async () => {
    setting('site_url', 'https://tree.example.test');
    await createEmailService(logger, vi.fn()).sendInvite('n@example.test', 'secret-token', 'Pat');
    const logged = JSON.stringify([...logger.warn.mock.calls, ...logger.info.mock.calls, ...logger.error.mock.calls]);
    expect(logged).not.toContain('secret-token');
  });
});

describe('sendPasswordReset', () => {
  it('links to the reset page on the configured site address', async () => {
    gmail();
    setting('site_url', 'https://tree.example.test');
    const sendMail = vi.fn().mockResolvedValue({});
    expect(await createEmailService(logger, () => ({ sendMail })).sendPasswordReset('pat@example.test', 'abc')).toBe(true);
    expect(sendMail.mock.calls[0][0].text).toContain('https://tree.example.test/reset-password?token=abc');
  });

  /* The request is anonymous: a forged Origin must never become the link. */
  it('sends nothing when no site address is set, rather than guessing one', async () => {
    gmail();
    const sendMail = vi.fn();
    expect(await createEmailService(logger, () => ({ sendMail })).sendPasswordReset('pat@example.test', 'abc')).toBe(false);
    expect(sendMail).not.toHaveBeenCalled();
  });
});

describe('composeMessage', () => {
  it('escapes names in the HTML and keeps the subject to one line', () => {
    const mail = composeMessage('a@example.test', 'Hello <b>Eve</b>\r\nBcc: x@evil.test', ['<script>alert(1)</script>']);
    expect(mail.html).not.toContain('<script>');
    expect(mail.html).toContain('&lt;script&gt;');
    expect(mail.subject).not.toMatch(/[\r\n]/);
  });
});

describe('siteUrl', () => {
  it('prefers the setting, ignores junk, and drops paths', () => {
    expect(siteUrl('https://fallback.example.test')).toBe('https://fallback.example.test');
    setting('site_url', 'javascript:alert(1)');
    expect(siteUrl('https://fallback.example.test/x/y')).toBe('https://fallback.example.test');
    setting('site_url', 'https://tree.example.test/some/path');
    expect(siteUrl(null)).toBe('https://tree.example.test');
  });
});
