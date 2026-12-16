import { SettingsRepository } from '../../repositories/SettingsRepository.js';

export interface PublicTreeSettings {
  /** Off until an admin turns it on. */
  enabled: boolean;
  /** An event is public once it is more than this many years old. */
  years: number;
}

export const DEFAULT_YEARS = 100;
export const MIN_YEARS = 75;
export const MAX_YEARS = 300;

const KEYS = { enabled: 'public_tree_enabled', years: 'public_tree_years' } as const;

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
  };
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

export function updatePublicTreeSettings(input: { enabled?: unknown; years?: unknown }): PublicTreeSettings {
  if (input.enabled !== undefined && typeof input.enabled !== 'boolean') {
    throw new InvalidPublicTreeSettingError('"enabled" must be true or false');
  }
  // Everything is checked before anything is written.
  const years = input.years === undefined ? undefined : parseYears(input.years);

  const repo = new SettingsRepository();
  if (years !== undefined) {
    repo.setSetting(KEYS.years, String(years), 'number', 'Public tree: an event is shown once it is more than this many years old');
  }
  if (input.enabled !== undefined) {
    repo.setSetting(KEYS.enabled, String(input.enabled), 'boolean', 'Public tree: visible to people who are not signed in');
  }
  return getPublicTreeSettings();
}
