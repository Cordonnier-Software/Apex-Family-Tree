import { parseGedcomDate } from '../../utils/gedcom-date.js';

const DAY = String.raw`\d{4}(?:-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01]))?`;
const INTAKE_DATE = new RegExp(`^(?:(?:(?:ABT|BEF|AFT|CAL|EST) )?${DAY}|BET ${DAY} AND ${DAY})$`);

/** The forms the extraction prompt asks the model for, which a reviewer's
 *  correction has to match too. */
export function isIntakeDate(value: string): boolean {
  return INTAKE_DATE.test(value);
}

/** A bare year says nothing a fuller unqualified date in that year contradicts. */
function yearCovers(year: string, other: string): boolean {
  if (!/^\d{4}$/.test(year)) return false;
  const parsed = parseGedcomDate(other);
  return parsed.qualifier === 'exact' && !parsed.isPeriod && parsed.year === Number(year);
}

/** Whether `incoming` adds nothing that `known` does not already say. */
export function isCoveredBy(incoming: string, known: string): boolean {
  return incoming.trim().toUpperCase() === known.trim().toUpperCase() || yearCovers(incoming.trim(), known);
}

export function datesAgree(a: string, b: string): boolean {
  return isCoveredBy(a, b) || isCoveredBy(b, a);
}
