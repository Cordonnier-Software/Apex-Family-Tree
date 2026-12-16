import { SettingsRepository } from '../../repositories/SettingsRepository.js';
import { siteUrl } from '../email.js';

export interface PublicTreeSettings {
  /** Off until an admin turns it on. */
  enabled: boolean;
  /** An event is public once it is more than this many years old. */
  years: number;
  /** Heading of the public pages. Blank uses the instance name. */
  title: string;
  /** Offer the public tree on the sign-in page. */
  login_link: boolean;
  /** Invite visitors to request an account, when the instance takes requests. */
  invite_requests: boolean;
  /** Let search engines list the public pages. Off until an admin turns it on. */
  search_engines: boolean;
}

export const DEFAULT_YEARS = 100;
export const MIN_YEARS = 75;
export const MAX_YEARS = 300;
export const MAX_TITLE_LENGTH = 100;

const KEYS = {
  enabled: 'public_tree_enabled',
  years: 'public_tree_years',
  title: 'public_tree_title',
  login_link: 'public_tree_login_link',
  invite_requests: 'public_tree_invite_requests',
  search_engines: 'public_tree_search_engines',
} as const satisfies Record<keyof PublicTreeSettings, string>;

const FLAGS = {
  enabled: 'Public tree: visible to people who are not signed in',
  login_link: 'Public tree: linked from the sign-in page',
  invite_requests: 'Public tree: visitors are invited to request an account',
  search_engines: 'Public tree: search engines may list it',
} as const;

/** Written only through updatePublicTreeSettings, which checks them. */
export const PUBLIC_TREE_SETTING_PREFIX = 'public_tree_';

function isValidYears(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= MIN_YEARS && value <= MAX_YEARS;
}

/**
 * Read defensively, whatever put the row there: no row is off, and a number of
 * years that is missing or out of range falls back to the default.
 */
export function getPublicTreeSettings(): PublicTreeSettings {
  const repo = new SettingsRepository();
  const stored = repo.getSettingValue(KEYS.years);
  const years = stored === null ? NaN : Number(stored);
  return {
    enabled: repo.getSettingValue(KEYS.enabled) === 'true',
    years: isValidYears(years) ? years : DEFAULT_YEARS,
    title: repo.getSettingValue(KEYS.title)?.trim() ?? '',
    login_link: repo.getSettingValue(KEYS.login_link) !== 'false',
    invite_requests: repo.getSettingValue(KEYS.invite_requests) !== 'false',
    search_engines: repo.getSettingValue(KEYS.search_engines) === 'true',
  };
}

/** The heading visitors see. */
export function publicTreeTitle(settings: PublicTreeSettings): string {
  return settings.title || new SettingsRepository().getSettingValue('instance_name')?.trim() || 'Family Tree';
}

/**
 * The address search engines should list the public pages under, or null while
 * they should not list them at all. It takes the configured site address: one
 * guessed from a request could be a LAN address or somebody else's host name.
 */
export function indexableOrigin(settings: PublicTreeSettings): string | null {
  return settings.enabled && settings.search_engines ? siteUrl() : null;
}

export class InvalidPublicTreeSettingError extends Error {}

/** Checks a number of years given to the admin endpoints, as a setting or a preview. */
export function parseYears(value: unknown): number {
  const years = typeof value === 'string' && /^\d+$/.test(value.trim()) ? Number(value) : value;
  if (!isValidYears(years)) {
    throw new InvalidPublicTreeSettingError(`Years must be a whole number from ${MIN_YEARS} to ${MAX_YEARS}`);
  }
  return years;
}

export function updatePublicTreeSettings(
  input: Partial<Record<keyof PublicTreeSettings, unknown>>,
): PublicTreeSettings {
  // Everything is checked before anything is written.
  const flags = Object.keys(FLAGS) as (keyof typeof FLAGS)[];
  for (const flag of flags) {
    if (input[flag] !== undefined && typeof input[flag] !== 'boolean') {
      throw new InvalidPublicTreeSettingError(`"${flag}" must be true or false`);
    }
  }
  const years = input.years === undefined ? undefined : parseYears(input.years);
  if (input.title !== undefined && (typeof input.title !== 'string' || input.title.trim().length > MAX_TITLE_LENGTH)) {
    throw new InvalidPublicTreeSettingError(`Title must be text of at most ${MAX_TITLE_LENGTH} characters`);
  }
  // Only when turning it on, so a site address removed later does not block every other change.
  if (input.search_engines === true && !getPublicTreeSettings().search_engines && !siteUrl()) {
    throw new InvalidPublicTreeSettingError('Search engines need a site address. Set it under Settings → Email (SMTP) first');
  }

  const repo = new SettingsRepository();
  for (const flag of flags) {
    if (input[flag] !== undefined) repo.setSetting(KEYS[flag], String(input[flag]), 'boolean', FLAGS[flag]);
  }
  if (years !== undefined) {
    repo.setSetting(KEYS.years, String(years), 'number', 'Public tree: an event is shown once it is more than this many years old');
  }
  if (input.title !== undefined) {
    repo.setSetting(KEYS.title, (input.title as string).trim() || null, 'string', 'Public tree: heading of the public pages');
  }
  return getPublicTreeSettings();
}
