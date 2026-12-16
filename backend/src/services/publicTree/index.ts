import { PublicTreeRepository, type PublicEventRow } from '../../repositories/PublicTreeRepository.js';
import { SettingsRepository } from '../../repositories/SettingsRepository.js';
import { formatName } from '../../utils/nameFormatter.js';
import type { Name } from '../../types/db.js';
import {
  cutoffKey, dateAge, dayKey, personStatus, publicDate, publicPlace,
  type PersonStatus, type PublicEventType,
} from './rules.js';

/**
 * The public tree, worked out once and held in memory (#95).
 *
 * Search, surname counts and person pages all read from this and never from
 * the database, so they cannot match on, count or link to anything that was
 * not published: a hidden fact is not filtered out of the answer, it was never
 * in the data being asked.
 */

export interface PublicPersonSummary {
  id: string;
  name: string;
  /** "1852–1921", "b. 1890", "d. 1921", or null. Only ever from public events. */
  lifespan: string | null;
}

export interface PublicFact {
  date: string | null;
  place: string | null;
}

export interface PublicEvent extends PublicFact {
  type: PublicEventType;
  /** Marriages and divorces. Null when no spouse is recorded. */
  spouse?: PublicPersonSummary | null;
}

export interface PublicSearchResult extends PublicPersonSummary {
  birth: PublicFact | null;
  death: PublicFact | null;
  spouses: PublicPersonSummary[];
}

export interface PublicPerson extends PublicPersonSummary {
  surname: string | null;
  events: PublicEvent[];
  /** One entry per family they were a child in. */
  parents: { people: PublicPersonSummary[]; siblings: PublicPersonSummary[] }[];
  /** One entry per family they were a spouse in. */
  unions: { spouse: PublicPersonSummary | null; children: PublicPersonSummary[] }[];
}

export interface PublicSearch {
  surname?: string;
  given?: string;
  place?: string;
  bornFrom?: number;
  bornTo?: number;
}

export type PublicTreeStats = Record<PersonStatus, number> & { total: number };

interface Entry {
  person: PublicPerson;
  result: PublicSearchResult;
  birthYear: number | null;
  birthKey: number;
  /** Folded for matching. */
  searchSurname: string;
  searchGiven: string;
  searchPlaces: string[];
}

export interface PublicTreeIndex {
  stats: PublicTreeStats;
  /** Everyone, hidden people included. For admins and the research list only. */
  statuses: Map<string, PersonStatus>;
  entries: Map<string, Entry>;
  /** Public people, by birth year and then name. */
  ordered: Entry[];
  surnames: { surname: string; count: number }[];
}

const UNKNOWN_NAME = 'Name not recorded';
const EVENT_ORDER: PublicEventType[] = [
  'birth', 'christening', 'baptism', 'marriage', 'divorce', 'death', 'cremation', 'burial',
];
const NO_BIRTH = Number.MAX_SAFE_INTEGER;

/** Lower-cased and unaccented, so "lefevre" finds "Lefèvre". */
function fold(text: string | null | undefined): string {
  return (text ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();
}

function groupBy<T>(rows: T[], keyOf: (row: T) => string | null): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const key = keyOf(row);
    if (!key) continue;
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }
  return groups;
}

export function buildPublicTree(options: { years: number; today: number }): PublicTreeIndex {
  const repo = new PublicTreeRepository();
  const formatString = new SettingsRepository().getNameDisplayFormat();
  const cutoff = cutoffKey(options.today, options.years);

  const persons = repo.persons();
  const families = repo.families();
  const events = repo.events();
  const members = repo.members();
  const names = groupBy(repo.names(), (name) => name.person_id);
  const personEvents = groupBy(events, (event) => event.person_id);
  const familyEvents = groupBy(events, (event) => event.family_id);
  const familyMembers = groupBy(members, (member) => member.family_id);
  const familyById = new Map(families.map((family) => [family.id, family]));
  const familiesOf = groupBy(
    families.flatMap((family) =>
      [...new Set([family.spouse1_id, family.spouse2_id])].map((spouse) => ({ spouse, family }))),
    (row) => row.spouse,
  );
  /* A step-child is somebody else's: listing them here would name the wrong
     parents. Adopted and foster children are the couple's own. */
  const childhoods = groupBy(members.filter((member) => member.role !== 'step'), (member) => member.person_id);

  // 1. Who is public.
  const stats: PublicTreeStats = {
    total: persons.length, public: 0, living: 0, private: 0, recent: 0, no_dates: 0, no_death_record: 0,
  };
  const statuses = new Map<string, PersonStatus>();
  for (const person of persons) {
    const evidence = [
      ...(personEvents.get(person.id) ?? []),
      ...(familiesOf.get(person.id) ?? []).flatMap(({ family }) => familyEvents.get(family.id) ?? []),
    ];
    const status = personStatus(person, evidence, options);
    statuses.set(person.id, status);
    stats[status] += 1;
  }
  const isPublic = (id: string | null): id is string => !!id && statuses.get(id) === 'public';
  const publicRows = persons.filter((person) => isPublic(person.id));

  // 2. Their names and the events old enough to show.
  const oldEvents = (rows: PublicEventRow[] | undefined) =>
    (rows ?? []).filter((event) => dateAge(event, cutoff) === 'old');
  const firstOf = (id: string, types: PublicEventType[]) => {
    const own = oldEvents(personEvents.get(id));
    for (const type of types) {
      const event = own.find((row) => row.event_type === type);
      if (event) return event;
    }
    return undefined;
  };
  const factOf = (event: PublicEventRow | undefined): PublicFact | null =>
    event ? { date: publicDate(event)?.text ?? null, place: publicPlace(event.event_place) } : null;

  const summaries = new Map<string, PublicPersonSummary>();
  const primaryNames = new Map<string, Name | undefined>();
  const birthKeys = new Map<string, number>();
  for (const person of publicRows) {
    const own = names.get(person.id) ?? [];
    const birth = firstOf(person.id, ['birth']);
    const death = firstOf(person.id, ['death']);
    const born = birth && publicDate(birth);
    const died = death && publicDate(death);
    let lifespan: string | null = null;
    if (born && died) lifespan = `${born.year}–${died.year}`;
    else if (born) lifespan = `b. ${born.year}`;
    else if (died) lifespan = `d. ${died.year}`;

    primaryNames.set(person.id, own[0]);
    birthKeys.set(person.id, born?.sortKey ?? NO_BIRTH);
    summaries.set(person.id, {
      id: person.id,
      name: formatName({
        personDisplayName: person.display_name, primaryName: own[0], names: own, formatString,
      }) || UNKNOWN_NAME,
      lifespan,
    });
  }

  const childrenOf = (familyId: string, except?: string): PublicPersonSummary[] =>
    (familyMembers.get(familyId) ?? [])
      .filter((member) => member.role !== 'step' && member.person_id !== except && isPublic(member.person_id))
      .sort((a, b) => birthKeys.get(a.person_id)! - birthKeys.get(b.person_id)!)
      .map((member) => summaries.get(member.person_id)!);

  // 3. Each person's page.
  const entries = new Map<string, Entry>();
  for (const { id } of publicRows) {
    const summary = summaries.get(id)!;
    const own = oldEvents(personEvents.get(id));
    const unionRows = (familiesOf.get(id) ?? []).map(({ family }) => ({
      family,
      spouseId: family.spouse1_id === id ? family.spouse2_id : family.spouse1_id,
    }));
    const allSpousesPublic = unionRows.every(({ spouseId }) => !spouseId || isPublic(spouseId));

    const rows: { event: PublicEventRow; spouse?: PublicPersonSummary | null }[] = own
      /* A marriage recorded on the person alone does not say who to. If any
         spouse of theirs is hidden it may be that one, so it stays off. */
      .filter((event) => allSpousesPublic || (event.event_type !== 'marriage' && event.event_type !== 'divorce'))
      .map((event) => ({ event }));
    for (const { family, spouseId } of unionRows) {
      // A hidden spouse takes the marriage with them, or its date gives them away.
      if (spouseId && !isPublic(spouseId)) continue;
      const spouse = spouseId ? summaries.get(spouseId)! : null;
      for (const event of oldEvents(familyEvents.get(family.id))) rows.push({ event, spouse });
    }

    const publicEvents = rows
      .map(({ event, spouse }) => {
        const date = publicDate(event);
        const type = event.event_type as PublicEventType;
        const entry: PublicEvent = { type, date: date?.text ?? null, place: publicPlace(event.event_place) };
        if (spouse !== undefined) entry.spouse = spouse;
        return { entry, sortKey: date?.sortKey ?? 0 };
      })
      .sort((a, b) =>
        EVENT_ORDER.indexOf(a.entry.type) - EVENT_ORDER.indexOf(b.entry.type) || a.sortKey - b.sortKey)
      .map(({ entry }) => entry);

    const unions = unionRows
      .map(({ family, spouseId }) => ({
        // Null for a hidden spouse and for one nobody recorded: the same answer to both.
        spouse: isPublic(spouseId) ? summaries.get(spouseId)! : null,
        children: childrenOf(family.id),
      }))
      .filter((union) => union.spouse || union.children.length > 0);

    const parents = (childhoods.get(id) ?? [])
      .map((member) => {
        const family = familyById.get(member.family_id);
        return {
          people: [family?.spouse1_id ?? null, family?.spouse2_id ?? null]
            .filter(isPublic).map((parentId) => summaries.get(parentId)!),
          siblings: childrenOf(member.family_id, id),
        };
      })
      .filter((group) => group.people.length > 0 || group.siblings.length > 0);

    const name = primaryNames.get(id);
    const birthKey = birthKeys.get(id)!;
    entries.set(id, {
      person: { ...summary, surname: name?.surname?.trim() || null, events: publicEvents, parents, unions },
      result: {
        ...summary,
        birth: factOf(firstOf(id, ['birth'])),
        death: factOf(firstOf(id, ['death'])),
        spouses: unions.flatMap((union) => (union.spouse ? [union.spouse] : [])),
      },
      birthYear: birthKey === NO_BIRTH ? null : Math.floor(birthKey / 10000),
      birthKey,
      searchSurname: fold(name?.surname),
      searchGiven: fold([name?.given_name, name?.middle_name].filter(Boolean).join(' ')),
      searchPlaces: publicEvents.map((event) => fold(event.place)).filter(Boolean),
    });
  }

  const ordered = [...entries.values()].sort((a, b) =>
    a.birthKey - b.birthKey || a.person.name.localeCompare(b.person.name) || (a.person.id < b.person.id ? -1 : 1));

  const surnameCounts = new Map<string, { surname: string; count: number }>();
  for (const entry of ordered) {
    if (!entry.person.surname) continue;
    const seen = surnameCounts.get(entry.searchSurname);
    if (seen) seen.count += 1;
    else surnameCounts.set(entry.searchSurname, { surname: entry.person.surname, count: 1 });
  }

  return {
    stats,
    statuses,
    entries,
    ordered,
    surnames: [...surnameCounts.values()]
      .sort((a, b) => b.count - a.count || a.surname.localeCompare(b.surname)),
  };
}

let cached: { key: string; index: PublicTreeIndex } | null = null;

/**
 * The index for the given number of years, rebuilt only when the database, the
 * date or the setting has moved on. Marking somebody private takes effect on
 * the very next request.
 */
export function getPublicTree(years: number): PublicTreeIndex {
  const today = dayKey(new Date());
  const key = `${new PublicTreeRepository().changeToken()}:${today}:${years}`;
  if (cached?.key !== key) cached = { key, index: buildPublicTree({ years, today }) };
  return cached.index;
}

/** Every filter given must match. Names match from the start of any word. */
export function searchPublicTree(index: PublicTreeIndex, search: PublicSearch): PublicSearchResult[] {
  const surname = fold(search.surname);
  const given = fold(search.given).split(/\s+/).filter(Boolean);
  const place = fold(search.place);
  const startsWord = (text: string, term: string) => text.split(/[\s'-]+/).some((word) => word.startsWith(term));

  return index.ordered
    .filter((entry) => {
      if (surname && !entry.searchSurname.startsWith(surname) && !startsWord(entry.searchSurname, surname)) return false;
      if (!given.every((term) => startsWord(entry.searchGiven, term))) return false;
      if (place && !entry.searchPlaces.some((text) => text.includes(place))) return false;
      if (search.bornFrom !== undefined && (entry.birthYear === null || entry.birthYear < search.bornFrom)) return false;
      if (search.bornTo !== undefined && (entry.birthYear === null || entry.birthYear > search.bornTo)) return false;
      return true;
    })
    .map((entry) => entry.result);
}
