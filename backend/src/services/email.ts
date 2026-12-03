import nodemailer from 'nodemailer';
import type { Transporter } from 'nodemailer';
import { SettingsRepository } from '../repositories/SettingsRepository.js';
import { LocalSecretProvider } from '../providers/secrets/LocalSecretProvider.js';
import type { Logger } from './logger.js';

/**
 * Outgoing email, over SMTP with the admin's smtp_* settings (#88).
 *
 * Built and tested against a Google Workspace mailbox: smtp.gmail.com, port
 * 587, STARTTLS, and a 16-character app password generated on that account.
 * Nothing here is Gmail-specific, so any SMTP server works.
 */

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
  html: string;
}

export interface SmtpConfig {
  host: string;
  port: number;
  /** Implicit TLS from the first byte (port 465). Off means STARTTLS. */
  secure: boolean;
  user: string | null;
  pass: string | null;
  from: string;
}

export class EmailNotConfiguredError extends Error {
  constructor() {
    super('Email is not configured. Set the SMTP host and From address in Admin → Settings → SMTP.');
    this.name = 'EmailNotConfiguredError';
  }
}

type TransportFactory = (config: SmtpConfig) => Pick<Transporter, 'sendMail'>;

const defaultTransport: TransportFactory = (config) =>
  nodemailer.createTransport({
    host: config.host,
    port: config.port,
    secure: config.secure,
    // On 587 the connection must upgrade to TLS; never fall back to plain text
    // with the account's password on the wire.
    requireTLS: !config.secure && config.port !== 25,
    auth: config.user ? { user: config.user, pass: config.pass ?? '' } : undefined,
    connectionTimeout: 15_000,
    greetingTimeout: 10_000,
    socketTimeout: 20_000,
  });

/** The SMTP settings, or null when there is not enough to send with. */
export async function readSmtpConfig(): Promise<SmtpConfig | null> {
  const settings = new SettingsRepository();
  const host = settings.getSettingValue('smtp_host')?.trim();
  const from = settings.getSettingValue('smtp_from')?.trim();
  if (!host || !from) return null;

  const port = Number(settings.getSettingValue('smtp_port')) || 587;
  return {
    host,
    port,
    secure: settings.getSettingValue('smtp_secure') === 'true',
    user: settings.getSettingValue('smtp_user')?.trim() || null,
    pass: await new LocalSecretProvider().getSecret('smtp_pass'),
    from,
  };
}

/** The instance's public address for links, with no trailing slash. */
export function siteUrl(fallbackOrigin?: string | null): string | null {
  const configured = new SettingsRepository().getSettingValue('site_url')?.trim();
  for (const candidate of [configured, fallbackOrigin]) {
    if (!candidate) continue;
    try {
      const url = new URL(candidate);
      if (url.protocol === 'https:' || url.protocol === 'http:') return url.origin;
    } catch {
      // not a URL; try the next
    }
  }
  return null;
}

function instanceName(): string {
  return new SettingsRepository().getSettingValue('instance_name')?.trim() || 'Apex Family Tree';
}

export function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

/** Subjects are a header: a display name must not be able to add lines to it. */
const oneLine = (value: string) => value.replace(/[\r\n]+/g, ' ').trim();

/**
 * A plain message in both forms. `paragraphs` are plain text; `link` becomes a
 * button in HTML and a bare URL in text.
 */
export function composeMessage(
  to: string,
  subject: string,
  paragraphs: string[],
  link?: { label: string; url: string },
): MailMessage {
  const name = instanceName();
  const text = [...paragraphs, ...(link ? [`${link.label}: ${link.url}`] : []), '', `— ${name}`].join('\n\n');
  const html = `<!DOCTYPE html><html><body style="font-family:-apple-system,Segoe UI,Roboto,sans-serif;color:#1f2937;line-height:1.5;max-width:560px;margin:0 auto;padding:24px">
${paragraphs.map((p) => `<p>${escapeHtml(p)}</p>`).join('\n')}
${link ? `<p><a href="${escapeHtml(link.url)}" style="display:inline-block;background:#0d9488;color:#fff;padding:10px 18px;border-radius:6px;text-decoration:none">${escapeHtml(link.label)}</a></p>` : ''}
<p style="color:#6b7280;font-size:13px">— ${escapeHtml(name)}</p>
</body></html>`;
  return { to, subject: oneLine(`${subject} — ${name}`), text, html };
}

export interface EmailService {
  /** Sends one message; throws EmailNotConfiguredError or the SMTP error. */
  send(message: MailMessage): Promise<void>;
  /** A test message to the given address, for the settings page. Throws. */
  sendTest(to: string): Promise<void>;
  /** True if sent; false if email is not configured or the send failed. */
  sendInvite(to: string, inviteToken: string, invitedBy: string, message?: string, origin?: string | null): Promise<boolean>;
  /**
   * Links only to the configured Site address, never a request's own origin:
   * a forgot-password request is anonymous, and a forged Origin would
   * otherwise send the real owner a link that hands their token to someone else.
   */
  sendPasswordReset(to: string, resetToken: string): Promise<boolean>;
}

export function createEmailService(logger: Logger, makeTransport: TransportFactory = defaultTransport): EmailService {
  const service: EmailService = {
    async send(message) {
      const config = await readSmtpConfig();
      if (!config) throw new EmailNotConfiguredError();
      await makeTransport(config).sendMail({
        from: config.from,
        to: message.to,
        subject: message.subject,
        text: message.text,
        html: message.html,
      });
      logger.info(`Email sent to ${message.to}: ${message.subject}`);
    },

    async sendTest(to) {
      await service.send(
        composeMessage(to, 'Test email', [
          'This is a test message from your family tree.',
          'If you can read this, outgoing email is set up correctly.',
        ]),
      );
    },

    async sendInvite(to, inviteToken, invitedBy, message, origin) {
      const base = siteUrl(origin);
      if (!base) {
        logger.warn(`Invite for ${to} not emailed: set Site address in Admin → Settings → SMTP`);
        return false;
      }
      const paragraphs = [`${invitedBy} has invited you to join the family tree.`];
      if (message?.trim()) paragraphs.push(`"${message.trim()}"`);
      paragraphs.push('The link below is for this email address only and expires in 7 days.');
      return deliver(
        composeMessage(to, "You're invited", paragraphs, {
          label: 'Accept the invitation',
          url: `${base}/register/${encodeURIComponent(inviteToken)}`,
        }),
      );
    },

    async sendPasswordReset(to, resetToken) {
      const base = siteUrl();
      if (!base) {
        logger.warn(`Password reset for ${to} not emailed: set Site address in Admin → Settings → SMTP`);
        return false;
      }
      return deliver(
        composeMessage(
          to,
          'Reset your password',
          [
            'Someone asked to reset the password for this account. If it was not you, ignore this email; your password has not changed.',
            'The link works once, within the next hour.',
          ],
          { label: 'Choose a new password', url: `${base}/reset-password?token=${encodeURIComponent(resetToken)}` },
        ),
      );
    },
  };

  /** For the fire-and-check callers: a failure is logged, never thrown. */
  async function deliver(message: MailMessage): Promise<boolean> {
    try {
      await service.send(message);
      return true;
    } catch (error) {
      if (error instanceof EmailNotConfiguredError) {
        logger.warn(`Email not configured; not sent to ${message.to}: ${message.subject}`);
      } else {
        logger.error(`Email to ${message.to} failed`, error);
      }
      return false;
    }
  }

  return service;
}
