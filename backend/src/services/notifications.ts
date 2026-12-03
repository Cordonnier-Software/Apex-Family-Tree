import { getDatabase } from '../db/connection.js';
import { composeMessage, siteUrl, type EmailService } from './email.js';
import type { Logger } from './logger.js';

/**
 * Notices for the people who run this instance (#88).
 *
 * A notice is written once, channel-neutral, and each channel delivers it its
 * own way. Email is the only channel today; SMS or push would be another
 * NotificationChannel with its own settings, added to the list in
 * createNotificationService without touching the callers.
 */

export interface Recipient {
  email: string;
  display_name: string;
}

export interface Notice {
  /** Short, for a subject line or an SMS. */
  title: string;
  /** Plain sentences; a channel may join or trim them. */
  body: string[];
  /** Where to act on it, relative to the site (e.g. /admin/users). */
  path?: string;
  linkLabel?: string;
}

export interface NotificationChannel {
  readonly name: string;
  deliver(notice: Notice, recipients: Recipient[]): Promise<void>;
}

export function emailChannel(email: EmailService): NotificationChannel {
  return {
    name: 'email',
    async deliver(notice, recipients) {
      const base = siteUrl();
      const link = notice.path && base ? { label: notice.linkLabel ?? 'Open', url: `${base}${notice.path}` } : undefined;
      // One message each: admins need not see one another's addresses.
      const results = await Promise.allSettled(
        recipients.map((r) => email.send(composeMessage(r.email, notice.title, notice.body, link))),
      );
      const failed = results.filter((r) => r.status === 'rejected');
      if (failed.length > 0) throw (failed[0] as PromiseRejectedResult).reason;
    },
  };
}

/** Active admins: the people an instance-level notice is for. */
export function activeAdmins(): Recipient[] {
  return getDatabase()
    .prepare("SELECT email, display_name FROM users WHERE role = 'admin' AND status = 'active'")
    .all() as Recipient[];
}

export interface NotificationService {
  /** Delivers on every channel. Never throws: a failed channel is logged. */
  notifyAdmins(notice: Notice): Promise<{ channel: string; ok: boolean }[]>;
}

export function createNotificationService(
  logger: Logger,
  channels: NotificationChannel[],
  admins: () => Recipient[] = activeAdmins,
): NotificationService {
  return {
    async notifyAdmins(notice) {
      const recipients = admins();
      if (recipients.length === 0) return [];
      return Promise.all(
        channels.map(async (channel) => {
          try {
            await channel.deliver(notice, recipients);
            return { channel: channel.name, ok: true };
          } catch (error) {
            logger.warn(`Admin notice "${notice.title}" not delivered by ${channel.name}`, error);
            return { channel: channel.name, ok: false };
          }
        }),
      );
    },
  };
}
