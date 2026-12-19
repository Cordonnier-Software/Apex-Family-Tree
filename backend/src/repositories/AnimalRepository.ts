import { BaseRepository } from './base.js';
import { ArchiveObjectRepository } from './ArchiveObjectRepository.js';
import { RelationshipRepository } from './RelationshipRepository.js';
import { decodeUpdatedAtCursor, encodeUpdatedAtCursor } from '../utils/cursor.js';
import { deriveArchiveDate, type ArchiveDate } from '../utils/archiveDate.js';
import type {
  AnimalDetail,
  AnimalKeeper,
  AnimalRecord,
  AnimalTimelineEntry,
  CompanionEntry,
  CreateAnimalInput,
  HouseholdCompanions,
  PersonCompanions,
  UpdateAnimalInput,
} from '../types/animal.js';

const COMPANION_TYPE = 'rel_type_companion_of';

/* keeper_count counts live stints, so a soft-deleted link stops counting the
   moment it is removed, the same way it stops being listed. */
const ANIMAL_SELECT = `
  SELECT ao.*, an.*,
         (SELECT COUNT(*)
            FROM relationship_members rm
            INNER JOIN relationships r ON r.id = rm.relationship_id
            INNER JOIN archive_objects rao ON rao.id = r.id
           WHERE rm.object_id = an.id AND rm.role = 'animal'
             AND r.relationship_type_id = '${COMPANION_TYPE}'
             AND rao.is_deleted = 0) AS keeper_count
  FROM animals an
  INNER JOIN archive_objects ao ON ao.id = an.id`;

/* One row per live stint, with its keeper resolved.
 *
 * A household keeper is the family union, an archive object titled 'Family
 * Union' -- useless as a label -- so households are named from the partners'
 * own archive titles instead, which is what the people pages show. */
const KEEPER_SELECT = `
  SELECT r.id AS link_id,
         a_m.object_id AS animal_id,
         k_m.object_id AS keeper_id,
         CASE WHEN k_ao.object_type = 'person' THEN 'person' ELSE 'household' END AS keeper_type,
         CASE WHEN k_ao.object_type = 'person' THEN k_ao.title
              ELSE COALESCE(NULLIF(TRIM(COALESCE(s1.title, '') ||
                     CASE WHEN s1.title IS NOT NULL AND s2.title IS NOT NULL THEN ' & ' ELSE '' END ||
                     COALESCE(s2.title, '')), ''), 'Household')
         END AS keeper_title,
         r.date_text, r.date_start, r.date_end, r.label, r.notes
  FROM relationships r
  INNER JOIN archive_objects rao ON rao.id = r.id AND rao.is_deleted = 0
  INNER JOIN relationship_members a_m ON a_m.relationship_id = r.id AND a_m.role = 'animal'
  INNER JOIN relationship_members k_m ON k_m.relationship_id = r.id AND k_m.role = 'keeper'
  INNER JOIN archive_objects k_ao ON k_ao.id = k_m.object_id AND k_ao.is_deleted = 0
  LEFT JOIN families f ON f.id = k_m.object_id AND k_ao.object_type = 'relationship'
  LEFT JOIN archive_objects s1 ON s1.id = f.spouse1_id
  LEFT JOIN archive_objects s2 ON s2.id = f.spouse2_id
  WHERE r.relationship_type_id = '${COMPANION_TYPE}'`;

const KEEPER_ORDER = 'ORDER BY r.date_start IS NULL, r.date_start ASC, r.id ASC';

interface KeeperRow {
  link_id: string;
  animal_id: string;
  keeper_id: string;
  keeper_type: 'person' | 'household';
  keeper_title: string;
  date_text: string | null;
  date_start: string | null;
  date_end: string | null;
  label: string | null;
  notes: string | null;
}

/**
 * A stint's dates are stored as one relationships.date_text, "FROM x TO y",
 * so the Connections view and the audit log show them as written. date_start
 * and date_end hold the parsed ISO forms for ordering.
 */
export function composeStintText(from: string | null, to: string | null): string | null {
  if (from && to) return `FROM ${from} TO ${to}`;
  if (from) return `FROM ${from}`;
  if (to) return `TO ${to}`;
  return null;
}

export function splitStintText(text: string | null): { from: string | null; to: string | null } {
  if (!text) return { from: null, to: null };
  const span = /^FROM\s+(.+?)(?:\s+TO\s+(.+))?$/i.exec(text);
  if (span) return { from: span[1].trim(), to: span[2]?.trim() ?? null };
  const toOnly = /^TO\s+(.+)$/i.exec(text);
  if (toOnly) return { from: null, to: toOnly[1].trim() };
  return { from: text, to: null };
}

function toKeeper(row: KeeperRow): AnimalKeeper {
  const { from, to } = splitStintText(row.date_text);
  return {
    link_id: row.link_id,
    animal_id: row.animal_id,
    keeper_id: row.keeper_id,
    keeper_type: row.keeper_type,
    keeper_title: row.keeper_title,
    from_text: from,
    to_text: to,
    date_start: row.date_start,
    date_end: row.date_end,
    label: row.label,
    notes: row.notes,
  };
}

/** The latest moment a death date could mean: "1979" could be 31 December. */
function latestSortKey(sortKey: number | null, precision: string | null): number | null {
  if (sortKey === null) return null;
  if (precision === 'year') return sortKey + 1231;
  if (precision === 'month') return sortKey + 31;
  return sortKey;
}

function dateColumns(prefix: 'birth' | 'death', date: ArchiveDate): Record<string, unknown> {
  return {
    [`${prefix}_date_text`]: date.text,
    [`${prefix}_date_start`]: date.start,
    [`${prefix}_date_end`]: date.end,
    [`${prefix}_date_precision`]: date.precision,
    [`${prefix}_date_qualifier`]: date.qualifier,
    [`${prefix}_date_sort_key`]: date.sort_key,
  };
}

export class AnimalRepository extends BaseRepository {
  private archiveObjects = new ArchiveObjectRepository();
  private relationships = new RelationshipRepository();

  findById(id: string): AnimalRecord | undefined {
    return this.db.prepare(`${ANIMAL_SELECT} WHERE an.id = ? AND ao.is_deleted = 0`).get(id) as AnimalRecord | undefined;
  }

  findDetail(id: string): AnimalDetail | undefined {
    const animal = this.findById(id);
    if (!animal) return undefined;
    const keepers = this.findKeepers(id);
    return {
      ...animal,
      keepers,
      connected_objects: this.relationships
        .findConnectedObjects(id)
        .filter((c) => c.relationship_type_code !== 'companion_of'),
      timeline: this.buildTimeline(animal, keepers),
    };
  }

  /**
   * The animal's life, assembled from dates the archive already holds: its
   * own birth and death, the start and end of each stint with a keeper, and
   * the dates of photos it appears in and stories about it. Nothing here is
   * stored, so there is nothing to fall out of step; a vet visit or a show
   * win belongs in a story, which then appears here by its date.
   */
  private buildTimeline(animal: AnimalRecord, keepers: AnimalKeeper[]): AnimalTimelineEntry[] {
    const entries: AnimalTimelineEntry[] = [];
    const add = (entry: Omit<AnimalTimelineEntry, 'object_id' | 'object_type'> & Partial<AnimalTimelineEntry>) =>
      entries.push({ object_id: null, object_type: null, ...entry });

    if (animal.birth_date_start && animal.birth_date_text) {
      add({ kind: 'birth', date: animal.birth_date_start, date_text: animal.birth_date_text, label: 'Born', source: 'record' });
    }
    if (animal.death_date_start && animal.death_date_text) {
      add({ kind: 'death', date: animal.death_date_start, date_text: animal.death_date_text, label: 'Died', source: 'record' });
    }

    const starts = new Set(keepers.map((k) => k.date_start).filter(Boolean));
    for (const keeper of keepers) {
      const who = keeper.keeper_type === 'household' ? `the ${keeper.keeper_title} household` : keeper.keeper_title;
      if (keeper.date_start && keeper.from_text) {
        add({
          kind: 'keeper_start', date: keeper.date_start, date_text: keeper.from_text,
          label: `Came to live with ${who}`, source: 'keeper_link', object_id: keeper.keeper_id,
          object_type: keeper.keeper_type === 'household' ? 'family' : 'person',
        });
      }
      /* An end that is the animal's death, or the start of its next home, is
         already on the timeline as that; saying "left" as well reads as a
         separate event. */
      if (keeper.date_end && keeper.to_text
        && keeper.date_end !== animal.death_date_start && !starts.has(keeper.date_end)) {
        add({
          kind: 'keeper_end', date: keeper.date_end, date_text: keeper.to_text,
          label: `Left ${who}`, source: 'keeper_link', object_id: keeper.keeper_id,
          object_type: keeper.keeper_type === 'household' ? 'family' : 'person',
        });
      }
    }

    const dated = this.db.prepare(
      `SELECT ao.id, ao.object_type, ao.title, rt.code,
              COALESCE(a.original_date_start, s.date_start) AS date_start,
              COALESCE(a.original_date_text, s.date_text) AS date_text
       FROM relationship_members self
       INNER JOIN relationships r ON r.id = self.relationship_id
       INNER JOIN archive_objects rao ON rao.id = r.id AND rao.is_deleted = 0
       INNER JOIN relationship_types rt ON rt.id = r.relationship_type_id AND rt.code IN ('appears_in', 'describes')
       INNER JOIN relationship_members other ON other.relationship_id = r.id AND other.object_id != self.object_id
       INNER JOIN archive_objects ao ON ao.id = other.object_id AND ao.is_deleted = 0
       LEFT JOIN artifacts a ON a.id = ao.id AND rt.code = 'appears_in'
       LEFT JOIN stories s ON s.id = ao.id AND rt.code = 'describes'
       WHERE self.object_id = ?
         AND COALESCE(a.original_date_start, s.date_start, a.original_date_text, s.date_text) IS NOT NULL`,
    ).all(animal.id) as { id: string; object_type: string; title: string; code: string; date_start: string | null; date_text: string | null }[];
    const seen = new Set<string>();
    for (const row of dated) {
      if (seen.has(row.id)) continue;
      /* Most photos and stories hold only the date as typed (the story form
         has no start field, and 527 of the archive's dated artifacts carry
         text alone), so the start is derived from it when it is missing. */
      const start = row.date_start ?? deriveArchiveDate(row.date_text).start;
      if (!start) continue;
      seen.add(row.id);
      row.date_start = start;
      row.date_text = row.date_text ?? start;
      const photo = row.code === 'appears_in';
      add({
        kind: photo ? 'photo' : 'story', date: start, date_text: row.date_text,
        label: photo ? `Photo: ${row.title}` : `Story: ${row.title}`, source: photo ? 'photo' : 'story',
        object_id: row.id, object_type: row.object_type,
      });
    }

    const rank: Record<AnimalTimelineEntry['kind'], number> = {
      birth: 0, keeper_start: 1, photo: 2, story: 2, keeper_end: 3, death: 4,
    };
    return entries.sort((a, b) => a.date.localeCompare(b.date) || rank[a.kind] - rank[b.kind]);
  }

  findAll(options?: { limit?: number; cursor?: string; search?: string }): { data: AnimalRecord[]; next_cursor: string | null; total_count: number } {
    const limit = options?.limit ?? 50;
    const conditions = ['ao.is_deleted = 0'];
    const params: unknown[] = [];

    if (options?.search?.trim()) {
      const term = `%${options.search.trim()}%`;
      conditions.push('(ao.title LIKE ? OR ao.summary LIKE ? OR an.species LIKE ? OR an.breed LIKE ? OR an.description LIKE ?)');
      params.push(term, term, term, term, term);
    }

    const countRow = this.db.prepare(
      `SELECT COUNT(*) AS cnt FROM animals an INNER JOIN archive_objects ao ON ao.id = an.id
       WHERE ${conditions.join(' AND ')}`,
    ).get(...params) as { cnt: number };

    if (options?.cursor) {
      const decoded = decodeUpdatedAtCursor(options.cursor);
      if (decoded) {
        conditions.push('(ao.updated_at < ? OR (ao.updated_at = ? AND ao.id > ?))');
        params.push(decoded.updatedAt, decoded.updatedAt, decoded.id);
      }
    }

    params.push(limit + 1);
    const rows = this.db.prepare(
      `${ANIMAL_SELECT} WHERE ${conditions.join(' AND ')}
       ORDER BY ao.updated_at DESC, ao.id ASC
       LIMIT ?`,
    ).all(...params) as AnimalRecord[];

    const hasMore = rows.length > limit;
    if (hasMore) rows.pop();
    const last = rows[rows.length - 1];
    return {
      data: rows,
      next_cursor: hasMore && last ? encodeUpdatedAtCursor(last.updated_at, last.id) : null,
      total_count: countRow.cnt,
    };
  }

  create(data: CreateAnimalInput): AnimalRecord {
    const createAnimal = this.db.transaction(() => {
      const archiveObject = this.archiveObjects.create({
        object_type: 'animal',
        title: data.title,
        summary: data.summary ?? null,
        privacy_level: data.privacy_level ?? 'family',
        created_by: data.created_by ?? null,
      });

      const columns: Record<string, unknown> = {
        id: archiveObject.id,
        species: data.species ?? null,
        breed: data.breed ?? null,
        sex: data.sex ?? null,
        description: data.description ?? null,
        cover_artifact_id: data.cover_artifact_id ?? null,
        ...dateColumns('birth', deriveArchiveDate(data.birth_date)),
        ...dateColumns('death', deriveArchiveDate(data.death_date)),
      };
      const names = Object.keys(columns);
      this.db.prepare(
        `INSERT INTO animals (${names.join(', ')}) VALUES (${names.map(() => '?').join(', ')})`,
      ).run(...names.map((n) => columns[n]));

      return archiveObject.id;
    });

    return this.findById(createAnimal())!;
  }

  update(id: string, data: UpdateAnimalInput): AnimalRecord | undefined {
    if (!this.findById(id)) return undefined;

    const updateAnimal = this.db.transaction(() => {
      this.archiveObjects.update(id, {
        title: data.title,
        summary: data.summary,
        privacy_level: data.privacy_level,
        updated_by: data.updated_by,
      });

      const columns: Record<string, unknown> = {};
      for (const key of ['species', 'breed', 'sex', 'description', 'cover_artifact_id'] as const) {
        if (data[key] !== undefined) columns[key] = data[key];
      }
      if (data.birth_date !== undefined) Object.assign(columns, dateColumns('birth', deriveArchiveDate(data.birth_date)));
      if (data.death_date !== undefined) Object.assign(columns, dateColumns('death', deriveArchiveDate(data.death_date)));

      const names = Object.keys(columns);
      if (names.length > 0) {
        this.db.prepare(`UPDATE animals SET ${names.map((n) => `${n} = ?`).join(', ')} WHERE id = ?`)
          .run(...names.map((n) => columns[n]), id);
        // A detail-only edit still changes the record, and the list is
        // ordered by updated_at.
        this.db.prepare('UPDATE archive_objects SET updated_at = ? WHERE id = ?').run(this.now(), id);
      }
    });

    updateAnimal();
    return this.findById(id);
  }

  /** Soft delete, like every other archive object. Its links stay, hidden. */
  delete(id: string, updatedBy?: string | null): boolean {
    if (!this.findById(id)) return false;
    return this.archiveObjects.softDelete(id, updatedBy);
  }

  isLiveArtifact(id: string): boolean {
    return !!this.db.prepare(
      `SELECT 1 FROM artifacts a INNER JOIN archive_objects ao ON ao.id = a.id
       WHERE a.id = ? AND ao.is_deleted = 0`,
    ).get(id);
  }

  // ─── Keepers ─────────────────────────────────────────────────────────────

  findKeepers(animalId: string): AnimalKeeper[] {
    return (this.db.prepare(`${KEEPER_SELECT} AND a_m.object_id = ? ${KEEPER_ORDER}`).all(animalId) as KeeperRow[])
      .map(toKeeper);
  }

  findKeeperLink(animalId: string, linkId: string): AnimalKeeper | undefined {
    const row = this.db.prepare(`${KEEPER_SELECT} AND a_m.object_id = ? AND r.id = ?`).get(animalId, linkId) as KeeperRow | undefined;
    return row ? toKeeper(row) : undefined;
  }

  /** 'person', 'household', or undefined when the id is neither. */
  keeperKind(keeperId: string): 'person' | 'household' | undefined {
    const row = this.db.prepare(
      `SELECT ao.object_type, r.relationship_type_id
       FROM archive_objects ao
       LEFT JOIN relationships r ON r.id = ao.id
       WHERE ao.id = ? AND ao.is_deleted = 0`,
    ).get(keeperId) as { object_type: string; relationship_type_id: string | null } | undefined;
    if (!row) return undefined;
    if (row.object_type === 'person') return 'person';
    if (row.object_type === 'relationship' && row.relationship_type_id === 'rel_type_family_union') return 'household';
    return undefined;
  }

  /** Update a stint's dates, label or notes. The keeper itself never changes:
      a different keeper is a different stint. */
  updateKeeperLink(linkId: string, data: { from?: string | null; to?: string | null; label?: string | null; notes?: string | null; updated_by?: string | null }, current: AnimalKeeper): void {
    const from = data.from !== undefined ? data.from : current.from_text;
    const to = data.to !== undefined ? data.to : current.to_text;
    const fromDate = deriveArchiveDate(from);
    const toDate = deriveArchiveDate(to);

    this.db.transaction(() => {
      this.db.prepare(
        `UPDATE relationships
         SET date_text = ?, date_start = ?, date_end = ?, date_precision = ?, date_qualifier = ?,
             label = ?, notes = ?
         WHERE id = ?`,
      ).run(
        composeStintText(fromDate.text, toDate.text),
        fromDate.start,
        toDate.end ?? toDate.start,
        fromDate.precision,
        fromDate.qualifier,
        data.label !== undefined ? data.label : current.label,
        data.notes !== undefined ? data.notes : current.notes,
        linkId,
      );
      this.db.prepare('UPDATE archive_objects SET updated_at = ?, updated_by = ? WHERE id = ?')
        .run(this.now(), data.updated_by ?? null, linkId);
    })();
  }

  // ─── Profiles ────────────────────────────────────────────────────────────

  private entriesFor(keeperIds: string[]): Map<string, CompanionEntry[]> {
    const result = new Map<string, CompanionEntry[]>();
    if (keeperIds.length === 0) return result;

    const placeholders = keeperIds.map(() => '?').join(', ');
    const links = (this.db.prepare(
      `${KEEPER_SELECT} AND k_m.object_id IN (${placeholders})
         AND EXISTS (SELECT 1 FROM archive_objects x WHERE x.id = a_m.object_id AND x.is_deleted = 0)
       ${KEEPER_ORDER}`,
    ).all(...keeperIds) as KeeperRow[]).map(toKeeper);

    const animals = new Map<string, AnimalRecord>();
    const keepers = new Map<string, AnimalKeeper[]>();
    for (const link of links) {
      if (!animals.has(link.animal_id)) {
        const animal = this.findById(link.animal_id);
        if (animal) animals.set(link.animal_id, animal);
        keepers.set(link.animal_id, this.findKeepers(link.animal_id));
      }
      const animal = animals.get(link.animal_id);
      if (!animal) continue;
      const entry: CompanionEntry = {
        animal,
        link,
        also_with: (keepers.get(link.animal_id) ?? []).filter((k) => k.keeper_id !== link.keeper_id),
      };
      const list = result.get(link.keeper_id) ?? [];
      list.push(entry);
      result.set(link.keeper_id, list);
    }
    return result;
  }

  /**
   * Live pets per keeper, for the tree's badges (#50): a person's own pets,
   * and each household's. Counts only -- the tree fetches the pets themselves
   * when a badge is opened. A pet with two stints with one keeper counts once.
   */
  countsByKeeper(): { persons: Record<string, number>; households: Record<string, number> } {
    const rows = this.db.prepare(
      `SELECT k.keeper_id, k.keeper_type, COUNT(DISTINCT k.animal_id) AS n
       FROM (${KEEPER_SELECT}) k
       INNER JOIN archive_objects a_ao ON a_ao.id = k.animal_id AND a_ao.is_deleted = 0
       GROUP BY k.keeper_id, k.keeper_type`,
    ).all() as { keeper_id: string; keeper_type: 'person' | 'household'; n: number }[];
    const persons: Record<string, number> = {};
    const households: Record<string, number> = {};
    for (const row of rows) (row.keeper_type === 'person' ? persons : households)[row.keeper_id] = row.n;
    return { persons, households };
  }

  /**
   * A person's companions: their own, and their households'.
   *
   * Households are every family union the person is in, as a partner or as a
   * child, so a childhood dog shows on the grown child's page. Household
   * animals that died before the person was born are set aside rather than
   * listed: the family's dog of the 1960s was never theirs.
   *
   * Returns undefined when the person does not exist.
   */
  findCompanionsForPerson(personId: string): PersonCompanions | undefined {
    const person = this.db.prepare(
      "SELECT 1 FROM archive_objects WHERE id = ? AND object_type = 'person' AND is_deleted = 0",
    ).get(personId);
    if (!person) return undefined;

    const households = this.db.prepare(
      `SELECT f.id AS family_id, 'partner' AS member_role
         FROM families f WHERE f.spouse1_id = ? OR f.spouse2_id = ?
       UNION
       SELECT fm.family_id, 'child' AS member_role
         FROM family_members fm WHERE fm.person_id = ?`,
    ).all(personId, personId, personId) as { family_id: string; member_role: 'partner' | 'child' }[];

    const birth = this.db.prepare(
      `SELECT event_date_sort_key AS sort_key FROM events
       WHERE person_id = ? AND event_type = 'birth' AND event_date_sort_key > 0
       ORDER BY event_date_sort_key ASC LIMIT 1`,
    ).get(personId) as { sort_key: number } | undefined;

    const entries = this.entriesFor([personId, ...households.map((h) => h.family_id)]);

    /* Every household is returned, pets or not: the Add pet dialog offers
       them from this list, and a household with no pets yet is exactly the
       one someone is about to add the first pet to. */
    const titleOf = this.db.prepare(
      `SELECT COALESCE(NULLIF(TRIM(COALESCE(s1.title, '') ||
                CASE WHEN s1.title IS NOT NULL AND s2.title IS NOT NULL THEN ' & ' ELSE '' END ||
                COALESCE(s2.title, '')), ''), 'Household') AS title
       FROM families f
       LEFT JOIN archive_objects s1 ON s1.id = f.spouse1_id
       LEFT JOIN archive_objects s2 ON s2.id = f.spouse2_id
       WHERE f.id = ?`,
    );

    const result: HouseholdCompanions[] = [];
    for (const household of households) {
      const all = entries.get(household.family_id) ?? [];
      const diedBefore = (entry: CompanionEntry) => {
        const death = latestSortKey(entry.animal.death_date_sort_key, entry.animal.death_date_precision);
        return birth !== undefined && death !== null && death > 0 && death < birth.sort_key;
      };
      result.push({
        family_id: household.family_id,
        family_title: (titleOf.get(household.family_id) as { title: string } | undefined)?.title ?? 'Household',
        member_role: household.member_role,
        animals: all.filter((e) => !diedBefore(e)),
        hidden_before_birth: all.filter(diedBefore),
      });
    }

    return { own: entries.get(personId) ?? [], households: result };
  }

  /** A household's animals, for the family page. */
  findCompanionsForFamily(familyId: string): CompanionEntry[] {
    return this.entriesFor([familyId]).get(familyId) ?? [];
  }
}
