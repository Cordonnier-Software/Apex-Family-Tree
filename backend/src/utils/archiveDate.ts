import { parseGedcomDate } from './gedcom-date.js';

/**
 * The archive's date shape, derived from what the user typed.
 *
 * Archive tables (relationships, artifacts, animals) store a date as the text
 * the user entered plus columns derived from it: an ISO partial start and end
 * (YYYY, YYYY-MM or YYYY-MM-DD), how precise it is, its qualifier, and a sort
 * key. Deriving them here from one parser keeps "abt 2011" and "Oct 2024"
 * meaning the same thing on an animal as they do on an event.
 */
export interface ArchiveDate {
  text: string | null;
  start: string | null;
  end: string | null;
  precision: 'year' | 'month' | 'day' | null;
  /** about, before, after, between, calculated, estimated; NULL when exact. */
  qualifier: string | null;
  sort_key: number | null;
}

const EMPTY: ArchiveDate = { text: null, start: null, end: null, precision: null, qualifier: null, sort_key: null };

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

function iso(year: number | null, month: number | null, day: number | null): string | null {
  if (!year) return null;
  if (!month) return String(year);
  if (!day) return `${year}-${pad(month)}`;
  return `${year}-${pad(month)}-${pad(day)}`;
}

/**
 * Derive the stored columns from a typed date. Text that does not parse is
 * kept as the user wrote it, with everything derived left NULL -- the same
 * leniency events have, so "the winter after the fire" is a valid answer.
 */
export function deriveArchiveDate(input: string | null | undefined): ArchiveDate {
  const text = input?.trim() || null;
  if (!text) return EMPTY;

  const parsed = parseGedcomDate(text);
  if (!parsed.year) return { ...EMPTY, text };

  return {
    text,
    start: iso(parsed.year, parsed.month, parsed.day),
    end: iso(parsed.endYear, parsed.endMonth, parsed.endDay),
    precision: parsed.day ? 'day' : parsed.month ? 'month' : 'year',
    qualifier: parsed.qualifier === 'exact' ? null : parsed.qualifier,
    sort_key: parsed.sortKey,
  };
}
