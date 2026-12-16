import { parseGedcomDate, type ParsedDate } from '../../utils/gedcom-date.js';

/**
 * Who and what the public tree may show (#95).
 *
 * Pure functions over plain rows, so every rule can be tested without a
 * database and nothing else in the codebase has to restate one. All of them
 * fail closed: a date that cannot be read, or that only says "after 1900", is
 * never assumed to be old.
 */

/** The only events the public tree knows about. Everything else is unseen. */
export const PUBLIC_EVENT_TYPES = [
  'birth', 'christening', 'baptism', 'marriage', 'divorce', 'death', 'burial', 'cremation',
] as const;
export type PublicEventType = (typeof PUBLIC_EVENT_TYPES)[number];

const DEATH_TYPES: ReadonlySet<string> = new Set(['death', 'burial', 'cremation']);

/**
 * Somebody marked deceased with no death on record stays off the tree until
 * this many years after their birth. Fixed, and deliberately not the
 * adjustable setting: lowering that says how old a *record* must be, not how
 * long people live.
 */
export const NO_DEATH_RECORD_YEARS = 110;

/** Today as YYYYMMDD, the shape of a sort key. */
export function dayKey(date: Date): number {
  return date.getFullYear() * 10000 + (date.getMonth() + 1) * 100 + date.getDate();
}

/** The day `years` ago. Anything strictly before it is more than that old. */
export function cutoffKey(today: number, years: number): number {
  return today - years * 10000;
}

export interface EventDateFields {
  event_date: string | null;
  event_date_end: string | null;
  event_date_qualifier: string | null;
  event_date_sort_key: number | null;
  event_date_end_sort_key: number | null;
}

/** "1926" might be New Year's Eve, so an unknown month or day counts as the last one. */
function latestDayOf(sortKey: number): number {
  const year = Math.floor(sortKey / 10000);
  const month = Math.floor(sortKey / 100) % 100 || 12;
  const day = sortKey % 100 || 31;
  return year * 10000 + month * 100 + day;
}

interface DateBounds {
  /** The latest day the date could mean. */
  latest: number;
  /** True for "after 1900" and "from 1900", which have no latest day at all. */
  openEnded: boolean;
}

/**
 * Whether a small year is really what was written. The parser reads "19??",
 * "192_" and "02/04/1930" as the years 19, 192 and 2, all of which would pass
 * for ancient; "850" on its own is a year.
 */
function isWrittenYear(year: number, text: string): boolean {
  if (year >= 1000) return true;
  return year >= 100 && new RegExp(`(?<![\\w?/-])0*${year}(?![\\w?*/-])`).test(text);
}

/** Later years a date's text admits to beyond the one it parses as. */
function impliedYears(text: string): number[] {
  const years = (text.match(/\b\d{4}\b/g) ?? []).map(Number);
  for (const [, decade] of text.matchAll(/\b(\d{3})0'?s\b/gi)) years.push(Number(decade) * 10 + 9);
  for (const [, from, to] of text.matchAll(/\b(\d{4})\s?[-/–]\s?(\d{2})\b/g)) {
    years.push(Math.floor(Number(from) / 100) * 100 + Number(to));
  }
  return years;
}

function dateBounds(event: EventDateFields): DateBounds | null {
  const text = event.event_date?.trim() ?? '';
  const endText = event.event_date_end?.trim() ?? '';
  if (!text && !endText) return null;

  const parsed = parseGedcomDate(text || `TO ${endText}`);
  const year = parsed.year ?? parsed.endYear;
  if (!year || !isWrittenYear(year, `${text} ${endText}`)) return null;

  const keys = [parsed.sortKey, parsed.endSortKey, event.event_date_sort_key, event.event_date_end_sort_key];
  if (endText) keys.push(parseGedcomDate(endText).sortKey);
  const known = keys.filter((key): key is number => !!key && key > 0);

  /* A later year written anywhere in the text counts too. "BET 1920 AND 1930"
     recorded before ranges had an end column kept only 1920 in its sort key,
     and "1920-1940" parses as its first year alone. */
  const years = impliedYears(`${text} ${endText}`);
  const lastKnownYear = Math.floor(Math.max(...known) / 10000);
  const later = years.filter((implied) => implied > lastKnownYear).map((implied) => implied * 10000);

  const latest = Math.max(...[...known, ...later].map(latestDayOf));

  const qualifiers = [parsed.qualifier, event.event_date_qualifier];
  const hasEnd = !!endText || !!parsed.endYear;
  const openEnded =
    qualifiers.includes('after')
    || (/^FROM\s/i.test(text) && !hasEnd)
    || (qualifiers.includes('between') && !hasEnd && years.length < 2);

  return { latest, openEnded };
}

/**
 * `old` may be published. `recent` may not. `unknown` is a date that is
 * missing, unreadable, or open-ended from far enough back that it could be
 * either.
 */
export type DateAge = 'old' | 'recent' | 'unknown';

export function dateAge(event: EventDateFields, cutoff: number): DateAge {
  const bounds = dateBounds(event);
  if (!bounds) return 'unknown';
  if (bounds.latest >= cutoff) return 'recent';
  return bounds.openEnded ? 'unknown' : 'old';
}

export interface RuleEvent extends EventDateFields {
  event_type: string;
}

export interface RulePerson {
  is_living: number | null;
  is_private: number | null;
  public_override: number | null;
}

export type PersonStatus =
  | 'public'
  | 'living'
  | 'private'
  /** Every readable date is inside the cutoff. */
  | 'recent'
  /** Nothing to judge by. On the research list. */
  | 'no_dates'
  /** Old enough, but no death is recorded and they could still be alive. On the research list. */
  | 'no_death_record';

/**
 * @param events the person's own vital events and those of the families they
 *   are a spouse in.
 */
export function personStatus(
  person: RulePerson,
  events: RuleEvent[],
  options: { today: number; years: number },
): PersonStatus {
  // Compared against the one safe value: anything unexpected reads as "hide".
  if (person.is_living !== 0) return 'living';
  if (person.is_private !== 0) return 'private';

  const overridden = person.public_override === 1;
  const cutoff = cutoffKey(options.today, options.years);
  const ages = events.map((event) => dateAge(event, cutoff));

  if (!ages.includes('old')) {
    if (ages.includes('recent')) return 'recent';
    return overridden ? 'public' : 'no_dates';
  }

  if (events.some((event) => DEATH_TYPES.has(event.event_type)) || overridden) return 'public';

  /* Nothing here says they died except the flag on the record. A birth decides
     it when there is one, and every recorded birth has to agree: two births
     thirty years apart are a mistake, not a reason to trust the older one. */
  const lifespan = cutoffKey(options.today, NO_DEATH_RECORD_YEARS);
  const births = events.filter((event) => event.event_type === 'birth');
  const beyondLifespan = births.length > 0
    ? births.every((event) => dateAge(event, lifespan) === 'old')
    : events.some((event) => dateAge(event, lifespan) === 'old');
  return beyondLifespan ? 'public' : 'no_death_record';
}

const MONTHS = ['', 'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function formatParts(year: number | null, month: number | null, day: number | null): string | null {
  if (!year) return null;
  if (month && day && MONTHS[month]) return `${day} ${MONTHS[month]} ${year}`;
  if (month && MONTHS[month]) return `${MONTHS[month]} ${year}`;
  return String(year);
}

const PREFIXES: Partial<Record<ParsedDate['qualifier'], string>> = {
  about: 'about ', before: 'before ', after: 'after ', calculated: 'about ', estimated: 'about ',
};

/**
 * A date rebuilt from the parts that were understood. The text as entered is
 * never passed through: it is a free-text field, and can hold a remark.
 */
export function publicDate(event: EventDateFields): { text: string; year: number; sortKey: number } | null {
  const text = event.event_date?.trim() ?? '';
  const endText = event.event_date_end?.trim() ?? '';
  const parsed = parseGedcomDate(text || (endText ? `TO ${endText}` : ''));
  const endParsed = endText ? parseGedcomDate(endText) : null;

  const start = formatParts(parsed.year, parsed.month, parsed.day);
  const end = endParsed
    ? formatParts(endParsed.year, endParsed.month, endParsed.day)
    : formatParts(parsed.endYear, parsed.endMonth, parsed.endDay);
  const year = parsed.year ?? endParsed?.year ?? parsed.endYear;
  if (!year) return null;

  const sortKey = parsed.sortKey || endParsed?.sortKey || parsed.endSortKey || 0;
  let display: string;
  if (start && end) display = parsed.qualifier === 'between' ? `between ${start} and ${end}` : `${start} – ${end}`;
  else if (start) display = `${PREFIXES[parsed.qualifier] ?? ''}${start}`;
  else display = `by ${end}`;
  return { text: display, year, sortKey };
}

/**
 * A place without its street address. Everything up to and including the
 * numbered street goes, because what precedes one is usually whose house it
 * was: "Home of J. Smith, 12 Oak St, Putnam, CT" becomes "Putnam, CT".
 */
export function publicPlace(place: string | null): string | null {
  if (!place) return null;
  const parts = place.split(',').map((part) => part.trim()).filter(Boolean);
  let street = -1;
  parts.forEach((part, index) => {
    if (/^#?\d+[A-Za-z]?(?:[-/]\d+[A-Za-z]?)?\s+\D/.test(part)) street = index;
  });
  return parts.slice(street + 1).join(', ') || null;
}
