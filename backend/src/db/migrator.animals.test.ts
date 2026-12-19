import Database from 'better-sqlite3';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { registerCustomFunctions } from './connection.js';
import { runMigrations } from './migrator.js';
import type { Logger } from '../services/logger.js';

const migrationsDir = path.resolve(process.cwd(), 'src/migrations');
const logger: Logger = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} };

/** Every table whose foreign keys point at archive_objects -- twelve today. */
const DEPENDENTS = [
  'artifact_identification_history', 'artifacts', 'claim_evidence', 'claim_subjects', 'claims',
  'collection_items', 'collections', 'object_tags', 'places', 'relationship_members', 'relationships', 'stories',
];

const scratch: string[] = [];
afterEach(() => {
  for (const dir of scratch.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function open(): Database.Database {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  registerCustomFunctions(db);
  return db;
}

/** A migrations folder holding everything before 178, so a test can stand a
    database at 177, fill it, and then let 178 run against real rows. */
function migrationsBefore178(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aft-pre178-'));
  scratch.push(dir);
  for (const file of fs.readdirSync(migrationsDir)) {
    if (file.endsWith('.sql') && file < '178') fs.copyFileSync(path.join(migrationsDir, file), path.join(dir, file));
  }
  return dir;
}

function referencesToArchiveObjects(db: Database.Database): string[] {
  return (db.prepare(
    `SELECT DISTINCT m.name AS t FROM sqlite_master m, pragma_foreign_key_list(m.name) p
     WHERE m.type = 'table' AND p."table" = 'archive_objects' ORDER BY t`,
  ).all() as { t: string }[]).map((r) => r.t);
}

function counts(db: Database.Database): Record<string, number> {
  return Object.fromEntries(
    ['archive_objects', 'relationship_type_roles', ...DEPENDENTS].map((t) => [
      t, (db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as { n: number }).n,
    ]),
  );
}

/** A few rows in the tables 178 rebuilds or that point at them. */
function populate(db: Database.Database): void {
  db.exec(`
    INSERT INTO persons (id, sex) VALUES ('p1', 'M'), ('p2', 'F');
    INSERT INTO archive_objects (id, object_type, title) VALUES
      ('p1', 'person', 'One'), ('p2', 'person', 'Two'),
      ('s1', 'story', 'A story'), ('pl1', 'place', 'A place'), ('c1', 'collection', 'A collection'),
      ('r1', 'relationship', 'Link');
    INSERT INTO stories (id, body_markdown) VALUES ('s1', 'Once.');
    INSERT INTO places (id, normalized_name) VALUES ('pl1', 'worcester');
    INSERT INTO collections (id) VALUES ('c1');
    INSERT INTO collection_items (id, collection_id, item_object_id) VALUES ('ci1', 'c1', 's1');
    INSERT INTO relationships (id, relationship_type_id) VALUES ('r1', 'rel_type_describes');
    INSERT INTO relationship_members (id, relationship_id, object_id, role) VALUES
      ('rm1', 'r1', 's1', 'story'), ('rm2', 'r1', 'p1', 'subject');
  `);
}

describe('178: animals', () => {
  it('upgrades a populated database without losing a row or a reference', () => {
    const db = open();
    runMigrations(db, migrationsBefore178(), logger);
    populate(db);
    const before = counts(db);
    const refsBefore = referencesToArchiveObjects(db);
    expect(refsBefore).toEqual([...DEPENDENTS].sort());

    runMigrations(db, migrationsDir, logger);

    const after = counts(db);
    // 7 new role rows: 3 for companion_of, 4 on the reused link types.
    expect(after).toEqual({ ...before, relationship_type_roles: before.relationship_type_roles + 7 });
    // animals is a thirteenth dependent now; the twelve are unchanged.
    expect(referencesToArchiveObjects(db)).toEqual([...DEPENDENTS, 'animals'].sort());
    // The migrator does not run this itself.
    expect(db.pragma('foreign_key_check')).toEqual([]);
    expect(db.pragma('integrity_check', { simple: true })).toBe('ok');
  });

  it('leaves no schema referring to a scratch table', () => {
    const db = open();
    runMigrations(db, migrationsDir, logger);
    const strays = db.prepare(
      `SELECT type, name FROM sqlite_master
       WHERE instr(sql, 'archive_objects_new') > 0 OR instr(sql, 'relationship_type_roles_new') > 0
          OR name IN ('archive_objects_new', 'relationship_type_roles_new')`,
    ).all();
    expect(strays).toEqual([]);
  });

  it('accepts animal in both CHECKs and keeps every index', () => {
    const db = open();
    runMigrations(db, migrationsDir, logger);
    db.prepare("INSERT INTO archive_objects (id, object_type, title) VALUES ('a1', 'animal', 'Juno')").run();
    expect(() => db.prepare("INSERT INTO archive_objects (id, object_type, title) VALUES ('x', 'herd', 'No')").run())
      .toThrow(/CHECK constraint/);
    const indexes = (db.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name IN ('archive_objects', 'relationship_type_roles') AND sql IS NOT NULL ORDER BY name",
    ).all() as { name: string }[]).map((r) => r.name);
    expect(indexes).toEqual([
      'idx_archive_objects_deleted', 'idx_archive_objects_privacy', 'idx_archive_objects_type',
      'idx_archive_objects_updated', 'idx_relationship_type_roles_type',
    ]);
  });

  /* The two triggers that live on other tables but name archive_objects. The
     rebuild has to drop and recreate them, and a rebuild that forgot the
     recreate would leave deleted people's archive objects behind. */
  it('keeps deleting a person or an event cleaning up its archive object', () => {
    const db = open();
    runMigrations(db, migrationsDir, logger);
    const triggers = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' ORDER BY name").all() as { name: string }[])
      .map((r) => r.name);
    expect(triggers).toEqual(expect.arrayContaining([
      'events_archive_object_delete', 'persons_archive_object_delete', 'trg_companion_keeper_removed',
    ]));

    populate(db);
    db.prepare("DELETE FROM persons WHERE id = 'p1'").run();
    expect(db.prepare("SELECT 1 FROM archive_objects WHERE id = 'p1'").get()).toBeUndefined();
    expect(db.prepare("SELECT 1 FROM relationship_members WHERE object_id = 'p1'").get()).toBeUndefined();

    db.prepare("INSERT INTO events (id, person_id, event_type) VALUES ('e1', 'p2', 'birth')").run();
    db.prepare("INSERT INTO archive_objects (id, object_type, title) VALUES ('e1', 'event', 'Birth')").run();
    db.prepare("DELETE FROM events WHERE id = 'e1'").run();
    expect(db.prepare("SELECT 1 FROM archive_objects WHERE id = 'e1'").get()).toBeUndefined();
    expect(db.pragma('foreign_key_check')).toEqual([]);
  });

  it('rolls back: animals go, the people in their photos stay', () => {
    const db = open();
    runMigrations(db, migrationsDir, logger);
    populate(db);
    const before = counts(db);

    db.exec(`
      INSERT INTO archive_objects (id, object_type, title) VALUES
        ('a1', 'animal', 'Juno'), ('art1', 'artifact', 'Photo'),
        ('comp1', 'relationship', 'Companion'), ('photo1', 'relationship', 'Appears In'),
        ('desc1', 'relationship', 'Describes');
      INSERT INTO animals (id, species) VALUES ('a1', 'Dog');
      INSERT INTO relationships (id, relationship_type_id) VALUES
        ('comp1', 'rel_type_companion_of'), ('photo1', 'rel_type_appears_in'), ('desc1', 'rel_type_describes');
      INSERT INTO relationship_members (id, relationship_id, object_id, role) VALUES
        ('m1', 'comp1', 'a1', 'animal'), ('m2', 'comp1', 'p1', 'keeper'),
        ('m3', 'photo1', 'art1', 'artifact'), ('m4', 'photo1', 'p2', 'subject'), ('m5', 'photo1', 'a1', 'subject'),
        ('m6', 'desc1', 's1', 'story'), ('m7', 'desc1', 'a1', 'subject');
      INSERT INTO collection_items (id, collection_id, item_object_id) VALUES ('ci2', 'c1', 'a1');
    `);

    db.pragma('foreign_keys = OFF');
    db.exec(fs.readFileSync(path.join(migrationsDir, '178-animals-down.sql'), 'utf-8'));
    db.pragma('foreign_keys = ON');

    // The companion edge and the story that described only the dog are gone;
    // the photo keeps its artifact and its person.
    expect(db.prepare("SELECT id FROM relationships WHERE id IN ('comp1', 'desc1', 'photo1')").all()).toEqual([{ id: 'photo1' }]);
    expect(db.prepare("SELECT object_id FROM relationship_members WHERE relationship_id = 'photo1' ORDER BY object_id").all())
      .toEqual([{ object_id: 'art1' }, { object_id: 'p2' }]);
    expect(db.prepare("SELECT name FROM sqlite_master WHERE name IN ('animals', 'trg_companion_keeper_removed')").all()).toEqual([]);
    expect(() => db.prepare("INSERT INTO archive_objects (id, object_type, title) VALUES ('a2', 'animal', 'No')").run())
      .toThrow(/CHECK constraint/);
    expect(db.prepare("SELECT COUNT(*) AS n FROM relationship_types WHERE id = 'rel_type_companion_of'").get()).toEqual({ n: 0 });

    // Back to where it started, apart from the artifact and photo edge the test added.
    const after = counts(db);
    expect(after).toEqual({
      ...before,
      archive_objects: before.archive_objects + 2,
      relationships: before.relationships + 1,
      relationship_members: before.relationship_members + 2,
      relationship_type_roles: before.relationship_type_roles - 7,
    });
    expect(referencesToArchiveObjects(db)).toEqual([...DEPENDENTS].sort());
    expect(db.pragma('foreign_key_check')).toEqual([]);

    // And the person trigger still works after the reverse rebuild.
    db.prepare("DELETE FROM persons WHERE id = 'p2'").run();
    expect(db.prepare("SELECT 1 FROM archive_objects WHERE id = 'p2'").get()).toBeUndefined();
  });
});
