import { describe, expect, it } from 'vitest';
import { parseGedcomDate } from '../../utils/gedcom-date.js';
import {
  cutoffKey, dateAge, personStatus, publicDate, publicPlace,
  type EventDateFields, type RuleEvent, type RulePerson,
} from './rules.js';

const TODAY = 20261216;
const CUTOFF = cutoffKey(TODAY, 100);

/** A date the way EventRepository stores it. */
function dated(text: string | null, end: string | null = null): EventDateFields {
  const parsed = text ? parseGedcomDate(text) : null;
  return {
    event_date: text,
    event_date_end: end,
    event_date_qualifier: parsed?.qualifier ?? 'exact',
    event_date_sort_key: parsed?.sortKey || null,
    event_date_end_sort_key: end ? parseGedcomDate(end).sortKey || null : null,
  };
}
const event = (event_type: string, text: string | null, end: string | null = null): RuleEvent =>
  ({ event_type, ...dated(text, end) });

const deceased: RulePerson = { is_living: 0, is_private: 0, public_override: 0 };
const flagged: RulePerson = { ...deceased, public_override: 1 };
const status = (person: RulePerson, events: RuleEvent[], years = 100) =>
  personStatus(person, events, { today: TODAY, years });

describe('dateAge', () => {
  it.each([
    ['15 DEC 1926', 'old'],
    ['16 DEC 1926', 'hidden'], // a hundred years old today, not more than
    ['1925', 'old'],
    ['1926', 'hidden'], // might be 31 December
    ['NOV 1926', 'old'],
    ['DEC 1926', 'hidden'],
    ['1926-12-15', 'old'],
    ['ABT 1890', 'old'],
    ['BEF 1900', 'old'],
    ['850', 'old'],
    ['BET 1920 AND 1925', 'old'],
    ['BET 1920 AND 1930', 'hidden'],
    ['FROM 1920 TO 1930', 'hidden'],
    ['1920 or 1940', 'hidden'],
    ['1920-1940', 'hidden'],
    ['1920-40', 'hidden'],
    ['1920s', 'hidden'],
    ['AFT 1900', 'hidden'],
    ['AFT 1950', 'hidden'],
    ['FROM 1900', 'hidden'],
    ['BET 1900', 'hidden'],
    ['19??', 'hidden'],
    ['192?', 'hidden'],
    ['192_', 'hidden'],
    ['02/04/1930', 'hidden'],
    ['02/04/1890', 'hidden'],
    ['unknown', 'hidden'],
    ['', 'hidden'],
    [null, 'hidden'],
  ])('reads %j as %s', (text, expected) => {
    // Recent and unknown both hide; only "old" ever publishes.
    const age = dateAge(dated(text), CUTOFF);
    expect(age === 'old' ? 'old' : 'hidden').toBe(expected);
  });

  it('tells a recent date from one that cannot be read', () => {
    expect(dateAge(dated('1950'), CUTOFF)).toBe('recent');
    expect(dateAge(dated('AFT 1950'), CUTOFF)).toBe('recent');
    expect(dateAge(dated('AFT 1900'), CUTOFF)).toBe('unknown');
  });

  it('believes the later of the text and the stored end date', () => {
    expect(dateAge(dated('1920', '1930'), CUTOFF)).toBe('recent');
    expect(dateAge({ ...dated('1920'), event_date_sort_key: 19500000 }, CUTOFF)).toBe('recent');
  });

  it('honours an "after" held only in the qualifier column', () => {
    expect(dateAge({ ...dated('1900'), event_date_qualifier: 'after' }, CUTOFF)).toBe('unknown');
  });
});

describe('personStatus', () => {
  const longAgo = [event('birth', '1820'), event('death', '1889')];

  it('never publishes anyone living or private, flagged or not', () => {
    expect(status({ ...flagged, is_living: 1 }, longAgo)).toBe('living');
    expect(status({ ...flagged, is_living: null }, longAgo)).toBe('living');
    expect(status({ ...flagged, is_private: 1 }, longAgo)).toBe('private');
  });

  it('publishes someone with one event over the limit, whatever came later', () => {
    expect(status(deceased, longAgo)).toBe('public');
    expect(status(deceased, [event('birth', '1890'), event('death', '1950')])).toBe('public');
  });

  it('hides someone whose every date is recent, and the flag does not change that', () => {
    const recent = [event('birth', '1930'), event('death', '2001')];
    expect(status(deceased, recent)).toBe('recent');
    expect(status(flagged, recent)).toBe('recent');
  });

  it('holds back people without usable dates until they are flagged', () => {
    for (const events of [[], [event('death', null)], [event('birth', 'AFT 1900')]]) {
      expect(status(deceased, events)).toBe('no_dates');
      expect(status(flagged, events)).toBe('public');
    }
  });

  it('holds back a birth 100 to 110 years ago with no death on record', () => {
    expect(status(deceased, [event('birth', '1920')])).toBe('no_death_record');
    expect(status(flagged, [event('birth', '1920')])).toBe('public');
    expect(status(deceased, [event('birth', '1915')])).toBe('public');
    // An undated burial is still a record that they died.
    expect(status(deceased, [event('birth', '1920'), event('burial', null)])).toBe('public');
  });

  it('keeps the 110 years when the setting is lower', () => {
    expect(status(deceased, [event('birth', '1945')], 75)).toBe('no_death_record');
    expect(status(deceased, [event('marriage', '1945')], 75)).toBe('no_death_record');
  });

  it('needs every recorded birth to be old enough', () => {
    expect(status(deceased, [event('birth', '1890'), event('birth', '1930')])).toBe('no_death_record');
    expect(status(deceased, [event('marriage', '1890'), event('birth', 'AFT 1900')])).toBe('no_death_record');
  });

  it('judges by the oldest other date when no birth is recorded', () => {
    expect(status(deceased, [event('marriage', '1910')])).toBe('public');
    expect(status(deceased, [event('marriage', '1920')])).toBe('no_death_record');
  });
});

describe('publicDate', () => {
  it.each([
    ['4 FEB 1890', null, '4 Feb 1890'],
    ['1890-02-04', null, '4 Feb 1890'],
    ['ABT 1890', null, 'about 1890'],
    ['BEF FEB 1890', null, 'before Feb 1890'],
    ['BET 1890 AND 1895', null, 'between 1890 and 1895'],
    ['1890', '1895', '1890 – 1895'],
  ])('shows %j to %j as %j', (text, end, expected) => {
    expect(publicDate(dated(text, end))?.text).toBe(expected);
  });

  it('never repeats free text', () => {
    expect(publicDate(dated('c1890 says Aunt Sue'))).toBeNull();
    expect(publicDate(dated('Easter 1890'))?.text).toBe('1890');
  });
});

describe('publicPlace', () => {
  it.each([
    ['Reading, Berks Co., Pennsylvania', 'Reading, Berks Co., Pennsylvania'],
    ['12 Oak St, Putnam, CT', 'Putnam, CT'],
    ['Home of J. Smith, 12 Oak St, Putnam, CT', 'Putnam, CT'],
    ['12B Oak St', null],
    ['1st Ward, Boston, MA', '1st Ward, Boston, MA'],
    ['Putnam, CT, 06260', 'Putnam, CT, 06260'],
    [null, null],
  ])('%j becomes %j', (place, expected) => {
    expect(publicPlace(place)).toBe(expected);
  });
});
