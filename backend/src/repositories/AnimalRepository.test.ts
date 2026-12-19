import Database from 'better-sqlite3';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

let db: Database.Database;
vi.mock('../db/connection.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../db/connection.js')>();
  return { ...actual, getDatabase: () => db };
});

const { registerCustomFunctions } = await import('../db/connection.js');
const { runMigrations } = await import('../db/migrator.js');
const { AnimalRepository, splitStintText, composeStintText } = await import('./AnimalRepository.js');
const { AnimalService, AnimalValidationError } = await import('../services/animal.js');
const { ArchiveObjectRepository } = await import('./ArchiveObjectRepository.js');
const { EventRepository } = await import('./EventRepository.js');
const { FamilyRepository } = await import('./FamilyRepository.js');
const { PersonRepository } = await import('./PersonRepository.js');
const { RelationshipRepository } = await import('./RelationshipRepository.js');
const { RelationshipService, RelationshipValidationError } = await import('../services/relationship.js');
const { SearchRepository } = await import('./SearchRepository.js');
const { StoryRepository } = await import('./StoryRepository.js');
const { TreeRepository } = await import('./TreeRepository.js');
const { gatherExportData, generateGedcom551, getPersonIdsInScope } = await import('../services/gedcom/exporter551.js');
const { applyPeopleMerge } = await import('../services/tools/personDedup.js');

const migrationsDir = path.resolve(process.cwd(), 'src/migrations');
const logger = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} };

beforeEach(() => {
  db = new Database(':memory:');
  registerCustomFunctions(db);
  runMigrations(db, migrationsDir, logger);
  db.pragma('foreign_keys = ON');
});

afterEach(() => db.close());

/**
 * The made-up family from the mockups on #50. Sam never married, so he is a
 * partner in no family -- only a child in Robert & Linda's.
 */
function carterFamily() {
  const people = new PersonRepository();
  const families = new FamilyRepository();
  const events = new EventRepository();

  const robert = people.create({ display_name: 'Robert Carter', sex: 'M' });
  const linda = people.create({ display_name: 'Linda Carter', sex: 'F' });
  const sam = people.create({ display_name: 'Sam Carter', sex: 'M' });
  const emma = people.create({ display_name: 'Emma Carter', sex: 'F' });
  events.create({ person_id: sam.id, event_type: 'birth', event_date: '14 MAY 1979' });
  events.create({ person_id: emma.id, event_type: 'birth', event_date: '1982' });

  const family = families.create({ spouse1_id: robert.id, spouse2_id: linda.id });
  families.addMember(family.id, sam.id, 'child');
  families.addMember(family.id, emma.id, 'child');

  return { robert, linda, sam, emma, family };
}

const service = () => new AnimalService();
const repo = () => new AnimalRepository();

describe('animal records', () => {
  it('stores the name on the archive object and derives the dates', () => {
    const juno = service().create({
      title: '  Juno ',
      species: 'Dog',
      breed: 'Labrador Retriever',
      sex: 'female',
      birth_date: 'abt 2011',
      death_date: 'Oct 2024',
    });

    expect(juno.object_type).toBe('animal');
    expect(juno.title).toBe('Juno');
    expect(juno).toMatchObject({
      birth_date_text: 'abt 2011',
      birth_date_start: '2011',
      birth_date_precision: 'year',
      birth_date_qualifier: 'about',
      birth_date_sort_key: 20110000,
      death_date_text: 'Oct 2024',
      death_date_start: '2024-10',
      death_date_precision: 'month',
      death_date_qualifier: null,
      death_date_sort_key: 20241000,
      keeper_count: 0,
    });
  });

  it('keeps a date it cannot read, as written', () => {
    const rex = service().create({ title: 'Rex', birth_date: 'the winter after the fire' });
    expect(rex).toMatchObject({
      birth_date_text: 'the winter after the fire',
      birth_date_start: null,
      birth_date_sort_key: null,
    });
  });

  it('validates sex and the cover photo in the service, not the schema', () => {
    expect(() => service().create({ title: 'Rex', sex: 'neutered' as never })).toThrow(AnimalValidationError);
    expect(() => service().create({ title: 'Rex', cover_artifact_id: 'nope' })).toThrow(/not an artifact/);
    expect(() => service().create({ title: '   ' })).toThrow(/name is required/);
  });

  it('updates details and clears a date', () => {
    const rex = service().create({ title: 'Rex', birth_date: '1990' });
    const updated = service().update(rex.id, { breed: 'Beagle', birth_date: null });
    expect(updated).toMatchObject({ breed: 'Beagle', birth_date_text: null, birth_date_sort_key: null });
  });

  it('soft deletes, and a deleted animal is gone from reads', () => {
    const rex = service().create({ title: 'Rex' });
    expect(repo().delete(rex.id)).toBe(true);
    expect(repo().findById(rex.id)).toBeUndefined();
    expect(repo().findAll().data).toEqual([]);
    expect(repo().delete(rex.id)).toBe(false);
  });

  it('lists and filters by species and breed', () => {
    service().create({ title: 'Juno', species: 'Dog', breed: 'Labrador Retriever' });
    service().create({ title: 'Mittens', species: 'Cat' });
    expect(repo().findAll({ search: 'labrador' }).data.map((a) => a.title)).toEqual(['Juno']);
    expect(repo().findAll().total_count).toBe(2);
  });
});

describe('stint dates', () => {
  it('round-trips from and to through one date_text', () => {
    for (const [from, to] of [['Jun 2011', 'Aug 2022'], ['abt 2011', null], [null, 'Oct 2024'], [null, null]] as const) {
      expect(splitStintText(composeStintText(from, to))).toEqual({ from, to });
    }
  });
});

describe('keepers', () => {
  /* Acceptance: one animal linked to two people, with different or
     overlapping dates, and to one household, appears on every profile. */
  it('links one animal to two people and a household, and shows it on each', () => {
    const { sam, emma, robert, family } = carterFamily();
    const juno = service().create({ title: 'Juno', species: 'Dog', birth_date: 'abt 2011', death_date: 'Oct 2024' });

    service().addKeeper(juno.id, { keeper_id: sam.id, from: 'Jun 2011', to: 'Aug 2022' });
    service().addKeeper(juno.id, { keeper_id: emma.id, from: 'Jan 2022', to: 'Oct 2024', label: 'Took Juno when Sam moved overseas' });
    service().addKeeper(juno.id, { keeper_id: family.id });

    const detail = repo().findDetail(juno.id)!;
    expect(detail.keeper_count).toBe(3);
    expect(detail.keepers.map((k) => [k.keeper_title, k.keeper_type, k.from_text, k.to_text])).toEqual([
      ['Sam Carter', 'person', 'Jun 2011', 'Aug 2022'],
      ['Emma Carter', 'person', 'Jan 2022', 'Oct 2024'],
      ['Robert Carter & Linda Carter', 'household', null, null],
    ]);
    expect(detail.keepers[0]).toMatchObject({ date_start: '2011-06', date_end: '2022-08' });

    const samView = repo().findCompanionsForPerson(sam.id)!;
    expect(samView.own.map((e) => e.animal.title)).toEqual(['Juno']);
    expect(samView.own[0].also_with.map((k) => k.keeper_title)).toEqual(['Emma Carter', 'Robert Carter & Linda Carter']);
    expect(samView.households).toHaveLength(1);
    expect(samView.households[0]).toMatchObject({ family_id: family.id, member_role: 'child', family_title: 'Robert Carter & Linda Carter' });

    expect(repo().findCompanionsForPerson(emma.id)!.own.map((e) => e.animal.title)).toEqual(['Juno']);
    const robertView = repo().findCompanionsForPerson(robert.id)!;
    expect(robertView.own).toEqual([]);
    expect(robertView.households[0].member_role).toBe('partner');
    expect(repo().findCompanionsForFamily(family.id).map((e) => e.animal.title)).toEqual(['Juno']);
  });

  it('accepts only a person or a family union as keeper, and exactly one', () => {
    const { sam } = carterFamily();
    const juno = service().create({ title: 'Juno' });
    const story = new StoryRepository().create({ title: 'A story', body_markdown: 'x' });

    expect(() => service().addKeeper(juno.id, { keeper_id: story.id })).toThrow(/person or a family/);
    // An event-subject edge is a 'relationship' object too, but not a household.
    const event = new EventRepository().create({ person_id: sam.id, event_type: 'census' });
    expect(() => service().addKeeper(juno.id, { keeper_id: `rel_event_subject_${event.id}` })).toThrow(/person or a family/);
    expect(() => service().addKeeper('missing', { keeper_id: sam.id })).toThrow(/animal not found/);

    const link = service().addKeeper(juno.id, { keeper_id: sam.id });
    const members = db.prepare('SELECT role FROM relationship_members WHERE relationship_id = ? ORDER BY sort_order').all(link.link_id);
    expect(members).toEqual([{ role: 'animal' }, { role: 'keeper' }]);
  });

  it('allows a second stint with the same keeper', () => {
    const { sam } = carterFamily();
    const juno = service().create({ title: 'Juno' });
    service().addKeeper(juno.id, { keeper_id: sam.id, from: '2011', to: '2015' });
    service().addKeeper(juno.id, { keeper_id: sam.id, from: '2018' });
    expect(repo().findKeepers(juno.id)).toHaveLength(2);
  });

  it('edits a stint, and removing it hides it everywhere', () => {
    const { sam } = carterFamily();
    const juno = service().create({ title: 'Juno' });
    const link = service().addKeeper(juno.id, { keeper_id: sam.id, from: 'Jun 2011' });

    const edited = service().updateKeeper(juno.id, link.link_id, { to: 'Aug 2022' })!;
    expect(edited).toMatchObject({ from_text: 'Jun 2011', to_text: 'Aug 2022', date_end: '2022-08' });
    expect(service().updateKeeper(juno.id, 'missing', { to: '2020' })).toBeUndefined();

    new ArchiveObjectRepository().softDelete(link.link_id);
    expect(repo().findKeepers(juno.id)).toEqual([]);
    expect(repo().findById(juno.id)!.keeper_count).toBe(0);
    expect(repo().findCompanionsForPerson(sam.id)!.own).toEqual([]);
  });

  /* Acceptance: editing a family leaves its household animals linked.
     syncFamilyUnionFromLegacyFamily deletes and rewrites every member of the
     union; the household link survives because it is its own edge. */
  it('keeps household animals linked through family edits', () => {
    const { family, emma } = carterFamily();
    const people = new PersonRepository();
    const families = new FamilyRepository();
    const biscuit = service().create({ title: 'Biscuit' });
    service().addKeeper(biscuit.id, { keeper_id: family.id });

    const baby = people.create({ display_name: 'Baby Carter' });
    families.addMember(family.id, baby.id, 'child');
    families.removeMember(family.id, emma.id);
    const newSpouse = people.create({ display_name: 'Linda Jones' });
    families.update(family.id, { spouse2_id: newSpouse.id, marriage_date: '1975' });

    expect(repo().findKeepers(biscuit.id).map((k) => k.keeper_id)).toEqual([family.id]);
    expect(repo().findCompanionsForPerson(baby.id)!.households[0].animals.map((e) => e.animal.title)).toEqual(['Biscuit']);
  });

  /* Acceptance: deleting a person or family removes their companion edges and
     leaves the animal. */
  it('removes the stint when the keeper is deleted, and keeps the animal', () => {
    const { sam, family } = carterFamily();
    const juno = service().create({ title: 'Juno' });
    const own = service().addKeeper(juno.id, { keeper_id: sam.id });
    const household = service().addKeeper(juno.id, { keeper_id: family.id });

    expect(new PersonRepository().delete(sam.id)).toBe(true);
    expect(db.prepare('SELECT 1 FROM relationships WHERE id = ?').get(own.link_id)).toBeUndefined();
    expect(repo().findKeepers(juno.id).map((k) => k.link_id)).toEqual([household.link_id]);

    expect(new FamilyRepository().delete(family.id)).toBe(true);
    expect(db.prepare('SELECT 1 FROM archive_objects WHERE id = ?').get(household.link_id)).toBeUndefined();
    expect(repo().findById(juno.id)).toBeDefined();
    expect(db.prepare("SELECT COUNT(*) AS n FROM relationship_members WHERE role = 'animal'").get()).toEqual({ n: 0 });
    expect(db.pragma('foreign_key_check')).toEqual([]);
  });

  it('carries a stint across a person merge, even to two edges for one keeper', () => {
    const people = new PersonRepository();
    const canonical = people.create({ display_name: 'Sam Carter' });
    const duplicate = people.create({ display_name: 'Samuel Carter' });
    const juno = service().create({ title: 'Juno' });
    service().addKeeper(juno.id, { keeper_id: canonical.id, from: '2011', to: '2015' });
    service().addKeeper(juno.id, { keeper_id: duplicate.id, from: '2018' });

    applyPeopleMerge({
      groupId: [canonical.id, duplicate.id].sort().join('__'),
      canonicalPersonId: canonical.id,
      duplicatePersonIds: [duplicate.id],
    });

    const keepers = repo().findKeepers(juno.id);
    expect(keepers.map((k) => [k.keeper_id, k.from_text])).toEqual([
      [canonical.id, '2011'],
      [canonical.id, '2018'],
    ]);
    expect(db.pragma('foreign_key_check')).toEqual([]);
  });

  it('sets aside household animals that died before the person was born', () => {
    const { sam, family } = carterFamily();
    const duke = service().create({ title: 'Duke', birth_date: '1968', death_date: '1977' });
    const late = service().create({ title: 'Patch', death_date: '1979' });
    const biscuit = service().create({ title: 'Biscuit', birth_date: '1985', death_date: '1998' });
    for (const a of [duke, late, biscuit]) service().addKeeper(a.id, { keeper_id: family.id });

    const household = repo().findCompanionsForPerson(sam.id)!.households[0];
    // Patch died in 1979 and Sam was born in May 1979: that could be December.
    expect(household.animals.map((e) => e.animal.title).sort()).toEqual(['Biscuit', 'Patch']);
    expect(household.hidden_before_birth.map((e) => e.animal.title)).toEqual(['Duke']);
    // The family page itself hides nothing.
    expect(repo().findCompanionsForFamily(family.id)).toHaveLength(3);
  });

  it('lists a household with no pets yet, so the Add pet dialog can offer it', () => {
    const { robert, sam, family } = carterFamily();
    const view = repo().findCompanionsForPerson(robert.id)!;
    expect(view.households).toEqual([{
      family_id: family.id, family_title: 'Robert Carter & Linda Carter', member_role: 'partner',
      animals: [], hidden_before_birth: [],
    }]);
    expect(repo().findCompanionsForPerson(sam.id)!.households.map((h) => h.member_role)).toEqual(['child']);
  });

  it('counts live pets per person and per household for the tree', () => {
    const { sam, emma, family } = carterFamily();
    const juno = service().create({ title: 'Juno' });
    const biscuit = service().create({ title: 'Biscuit' });
    const gone = service().create({ title: 'Gone' });
    service().addKeeper(juno.id, { keeper_id: sam.id, from: '2011', to: '2015' });
    service().addKeeper(juno.id, { keeper_id: sam.id, from: '2018' });
    service().addKeeper(juno.id, { keeper_id: emma.id });
    service().addKeeper(biscuit.id, { keeper_id: family.id });
    service().addKeeper(gone.id, { keeper_id: family.id });
    const removed = service().addKeeper(biscuit.id, { keeper_id: emma.id });
    new ArchiveObjectRepository().softDelete(removed.link_id);
    repo().delete(gone.id, null);

    expect(repo().countsByKeeper()).toEqual({
      persons: { [sam.id]: 1, [emma.id]: 1 },
      households: { [family.id]: 1 },
    });
  });

  it('returns undefined for a person that does not exist', () => {
    expect(repo().findCompanionsForPerson('missing')).toBeUndefined();
  });
});

describe('the timeline', () => {
  /* Juno, from the mockup: born about 2011, with Sam from Jun 2011, with Emma
     from Aug 2022, died Oct 2024, and a dated photo and story between. */
  it('is assembled from dates already in the archive, in order', () => {
    const { sam, emma } = carterFamily();
    const juno = service().create({ title: 'Juno', birth_date: 'abt 2011', death_date: 'Oct 2024' });
    service().addKeeper(juno.id, { keeper_id: sam.id, from: 'Jun 2011', to: 'Aug 2022' });
    service().addKeeper(juno.id, { keeper_id: emma.id, from: 'Aug 2022', to: 'Oct 2024' });

    // The story holds only date_text, as the story form writes it.
    const story = new StoryRepository().create({ title: 'Juno\'s first snow', body_markdown: 'x', date_text: 'DEC 2011' });
    const undated = new StoryRepository().create({ title: 'Undated', body_markdown: 'x' });
    const photoId = 'art_juno_lake';
    db.prepare("INSERT INTO archive_objects (id, object_type, title) VALUES (?, 'artifact', 'Juno at Lake George')").run(photoId);
    db.prepare("INSERT INTO artifacts (id, artifact_type_id, original_date_text) VALUES (?, 'artifact_type_uncategorized', '2016-07-04')").run(photoId);
    const relationships = new RelationshipService();
    relationships.create({ relationship_type_code: 'describes', members: [{ object_id: story.id, role: 'story' }, { object_id: juno.id, role: 'subject' }] });
    relationships.create({ relationship_type_code: 'describes', members: [{ object_id: undated.id, role: 'story' }, { object_id: juno.id, role: 'subject' }] });
    relationships.create({ relationship_type_code: 'appears_in', members: [{ object_id: photoId, role: 'artifact' }, { object_id: juno.id, role: 'subject' }] });

    const timeline = repo().findDetail(juno.id)!.timeline;
    expect(timeline.map((e) => [e.date_text, e.label, e.source])).toEqual([
      ['abt 2011', 'Born', 'record'],
      ['Jun 2011', 'Came to live with Sam Carter', 'keeper_link'],
      ['DEC 2011', 'Story: Juno\'s first snow', 'story'],
      ['2016-07-04', 'Photo: Juno at Lake George', 'photo'],
      // Sam's stint ends where Emma's begins, and Emma's at Juno's death, so
      // neither end is listed again as "Left ...".
      ['Aug 2022', 'Came to live with Emma Carter', 'keeper_link'],
      ['Oct 2024', 'Died', 'record'],
    ]);
  });

  it('lists the end of a stint that nothing else accounts for', () => {
    const { family } = carterFamily();
    const rex = service().create({ title: 'Rex' });
    service().addKeeper(rex.id, { keeper_id: family.id, from: '1990', to: 'abt 1995', label: 'rehomed' });
    expect(repo().findDetail(rex.id)!.timeline.map((e) => e.label)).toEqual([
      'Came to live with the Robert Carter & Linda Carter household',
      'Left the Robert Carter & Linda Carter household',
    ]);
  });
});

describe('animals in the rest of the archive', () => {
  it('can be the only subject of a photo, a story or a paper', () => {
    const juno = service().create({ title: 'Juno' });
    const story = new StoryRepository().create({ title: 'Juno\'s first snow', body_markdown: 'x' });
    const relationships = new RelationshipService();

    relationships.create({
      relationship_type_code: 'describes',
      members: [{ object_id: story.id, role: 'story' }, { object_id: juno.id, role: 'subject' }],
    });

    const detail = repo().findDetail(juno.id)!;
    expect(detail.connected_objects.map((c) => [c.title, c.relationship_type_code])).toEqual([
      ['Juno\'s first snow', 'describes'],
    ]);
  });

  it('keeps companion links out of the generic Connections picker', () => {
    const codes = new RelationshipRepository().findConnectableTypes().map((t) => t.code);
    expect(codes).not.toContain('companion_of');
    expect(codes).toEqual(expect.arrayContaining(['appears_in', 'describes', 'documents', 'associated_with']));
  });

  it('enforces one household-or-person keeper on every route, not just /animals', () => {
    // The role contract alone would accept one person AND one household, or
    // an event-subject edge as a "household". RelationshipService refuses
    // both, so POST /relationships cannot build what /animals would not.
    const { sam, family } = carterFamily();
    const juno = service().create({ title: 'Juno' });
    const generic = new RelationshipService();
    expect(() => generic.create({
      relationship_type_code: 'companion_of',
      members: [{ object_id: juno.id, role: 'animal' }],
    })).toThrow(RelationshipValidationError);
    expect(() => generic.create({
      relationship_type_code: 'companion_of',
      members: [
        { object_id: juno.id, role: 'animal' },
        { object_id: sam.id, role: 'keeper' },
        { object_id: family.id, role: 'keeper' },
      ],
    })).toThrow(/exactly one keeper/);
    const event = new EventRepository().create({ person_id: sam.id, event_type: 'census' });
    expect(() => generic.create({
      relationship_type_code: 'companion_of',
      members: [{ object_id: juno.id, role: 'animal' }, { object_id: `rel_event_subject_${event.id}`, role: 'keeper' }],
    })).toThrow(/family union/);
  });

  /* Acceptance: a private animal is hidden from a viewer's search. */
  it('is searchable by species and breed, within the viewer\'s privacy levels', () => {
    service().create({ title: 'Juno', species: 'Dog', breed: 'Labrador Retriever' });
    service().create({ title: 'Shadow', breed: 'Labrador Mix', privacy_level: 'private' });
    const search = new SearchRepository();
    search.rebuildIndex();

    const asAdmin = search.search('labrador', { allowedPrivacyLevels: ['public', 'family', 'private', 'restricted'] });
    expect(asAdmin.data.map((r) => r.title).sort()).toEqual(['Juno', 'Shadow']);
    const asViewer = search.search('labrador', { allowedPrivacyLevels: ['public', 'family'] });
    expect(asViewer.data.map((r) => r.title)).toEqual(['Juno']);
    expect(asViewer.data[0].object_type).toBe('animal');
  });

  /* Acceptance: animals change neither the tree nor the GEDCOM export. */
  it('leaves the tree and the GEDCOM export byte-identical', () => {
    const { sam, family } = carterFamily();
    const snapshot = () => ({
      tree: JSON.stringify(new TreeRepository().getFlatTree(sam.id, 5)),
      families: JSON.stringify(new TreeRepository().getAllTreeFamilies()),
      gedcom: generateGedcom551(gatherExportData(getPersonIdsInScope({ scope: 'full' })))
        .replace(/^1 DATE .*$/m, '').replace(/^2 TIME .*$/m, ''),
    });
    const before = snapshot();

    const juno = service().create({ title: 'Juno' });
    service().addKeeper(juno.id, { keeper_id: sam.id, from: '2011' });
    service().addKeeper(juno.id, { keeper_id: family.id });

    expect(snapshot()).toEqual(before);
  });
});
