-- Companion animals (#50): a new archive object type, 'animal'.
--
-- An animal is its own archive object, like a story or a place, and never a
-- person: it has no row in persons, no family membership, and so no way into
-- the tree layout, kinship, the public tree or GEDCOM, all of which read
-- persons/families only. "Pet" is a relationship, not a species, so the object
-- is named for the broadest record shape that still fits (a draft horse or a
-- service dog fits it too) and the pet meaning lives on companion_of. The UI
-- still calls them pets.
--
-- 1. Widen the two object-type CHECKs from 042 to accept 'animal'.
--
-- SQLite cannot alter a CHECK in place, so both tables are rebuilt with the
-- 075 discipline: build *_new, copy with an explicit column list, drop the
-- original, rename only the new table. Never rename the original -- that
-- rewrites other tables' foreign keys to point at the renamed table (031 and
-- 041 broke the database that way). Twelve tables reference archive_objects;
-- their REFERENCES archive_objects(id) text is untouched and points at the
-- rebuilt table once the rename lands. runMigrations has foreign keys off, so
-- the DROP does not cascade into them.
--
-- archive_objects needs one step 075 did not. Two triggers on OTHER tables,
-- persons_archive_object_delete (063) and events_archive_object_delete (075),
-- name archive_objects in their bodies. DROP TABLE leaves them in place, and
-- the RENAME then refuses to run: with legacy_alter_table off it re-parses
-- every trigger, and those two refer to a table that no longer exists ("error
-- in trigger persons_archive_object_delete: no such table:
-- main.archive_objects"). So they are dropped first and recreated, verbatim,
-- after the rename.

DROP TRIGGER IF EXISTS persons_archive_object_delete;
DROP TRIGGER IF EXISTS events_archive_object_delete;

CREATE TABLE archive_objects_new (
  id TEXT PRIMARY KEY,
  object_type TEXT NOT NULL CHECK (object_type IN (
    'person',
    'artifact',
    'event',
    'place',
    'story',
    'collection',
    'claim',
    'relationship',
    'animal'
  )),
  title TEXT NOT NULL,
  summary TEXT,
  privacy_level TEXT NOT NULL DEFAULT 'family' CHECK (privacy_level IN (
    'public',
    'family',
    'private',
    'restricted'
  )),
  is_deleted INTEGER NOT NULL DEFAULT 0 CHECK (is_deleted IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  created_by TEXT,
  updated_by TEXT
);

INSERT INTO archive_objects_new (
  id, object_type, title, summary, privacy_level, is_deleted,
  created_at, updated_at, created_by, updated_by
)
SELECT
  id, object_type, title, summary, privacy_level, is_deleted,
  created_at, updated_at, created_by, updated_by
FROM archive_objects;

DROP TABLE archive_objects;

ALTER TABLE archive_objects_new RENAME TO archive_objects;

CREATE INDEX IF NOT EXISTS idx_archive_objects_type ON archive_objects(object_type);
CREATE INDEX IF NOT EXISTS idx_archive_objects_updated ON archive_objects(updated_at);
CREATE INDEX IF NOT EXISTS idx_archive_objects_privacy ON archive_objects(privacy_level);
CREATE INDEX IF NOT EXISTS idx_archive_objects_deleted ON archive_objects(is_deleted);

-- Verbatim from 063.
CREATE TRIGGER persons_archive_object_delete AFTER DELETE ON persons
BEGIN
  DELETE FROM relationship_members WHERE object_id = OLD.id;
  DELETE FROM archive_objects WHERE id = OLD.id AND object_type = 'person';
END;

-- Verbatim from 075.
CREATE TRIGGER events_archive_object_delete AFTER DELETE ON events
BEGIN
  DELETE FROM archive_objects
  WHERE id IN (
    SELECT rm.relationship_id FROM relationship_members rm WHERE rm.object_id = OLD.id
  );

  DELETE FROM archive_objects WHERE id = OLD.id AND object_type = 'event';
END;

CREATE TABLE relationship_type_roles_new (
  id TEXT PRIMARY KEY,
  relationship_type_id TEXT NOT NULL REFERENCES relationship_types(id) ON DELETE CASCADE,
  role TEXT NOT NULL,
  allowed_object_type TEXT NOT NULL CHECK (allowed_object_type IN (
    'person',
    'artifact',
    'event',
    'place',
    'story',
    'collection',
    'claim',
    'relationship',
    'animal'
  )),
  min_count INTEGER NOT NULL DEFAULT 0 CHECK (min_count >= 0),
  max_count INTEGER CHECK (max_count IS NULL OR max_count >= min_count),
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_required INTEGER NOT NULL DEFAULT 0 CHECK (is_required IN (0, 1)),
  UNIQUE (relationship_type_id, role, allowed_object_type)
);

INSERT INTO relationship_type_roles_new (
  id, relationship_type_id, role, allowed_object_type, min_count, max_count, sort_order, is_required
)
SELECT
  id, relationship_type_id, role, allowed_object_type, min_count, max_count, sort_order, is_required
FROM relationship_type_roles;

DROP TABLE relationship_type_roles;

ALTER TABLE relationship_type_roles_new RENAME TO relationship_type_roles;

CREATE INDEX IF NOT EXISTS idx_relationship_type_roles_type ON relationship_type_roles(relationship_type_id);

-- 2. The animal detail table, keyed by its archive object.
--
-- The name is archive_objects.title; there is no names table in v1.
--
-- No CHECK enums. A CHECK list is the reason this feature needed two table
-- rebuilds at all, so species and sex are free text here and validated in
-- the service, where adding a value is a code change rather than a rebuild.
--
-- Birth and death follow the archive's five-column date shape plus a sort key
-- (legacy tables carry one; archive tables have not needed one until now):
-- *_text is what the user typed ("abt 2011", "Oct 2024"), *_start/*_end are
-- ISO partial dates (YYYY, YYYY-MM or YYYY-MM-DD), *_precision is year, month
-- or day, *_qualifier is about/before/after/between/... or NULL for exact, and
-- *_sort_key orders them. All six are derived from *_text by the service.
CREATE TABLE IF NOT EXISTS animals (
  id TEXT PRIMARY KEY REFERENCES archive_objects(id) ON DELETE CASCADE,
  species TEXT,
  breed TEXT,
  sex TEXT,
  description TEXT,
  -- Same shape as collections.cover_artifact_id (060).
  cover_artifact_id TEXT REFERENCES artifacts(id) ON DELETE SET NULL,
  birth_date_text TEXT,
  birth_date_start TEXT,
  birth_date_end TEXT,
  birth_date_precision TEXT,
  birth_date_qualifier TEXT,
  birth_date_sort_key INTEGER,
  death_date_text TEXT,
  death_date_start TEXT,
  death_date_end TEXT,
  death_date_precision TEXT,
  death_date_qualifier TEXT,
  death_date_sort_key INTEGER
);

-- 3. companion_of: an animal lived with a keeper.
--
-- One edge per animal-keeper stint. The dates belong to the stint, and
-- relationship_members has no date columns, so "with Mom 2004-2010, then with
-- Sam 2010-2015" is two edges. Several keepers at once is several edges, and
-- overlapping dates are fine.
--
-- The keeper is either a person or a household. A household is the family
-- union, which the tree writes as an archive object of type 'relationship'
-- whose id is the family id -- the same two-type trick event_subject uses
-- (165). The service checks that a 'relationship' keeper really is a family
-- union, and that each edge has exactly one keeper.
--
-- A household link is its own edge pointing AT the family union, never a
-- member stored inside it: syncFamilyUnionFromLegacyFamily deletes every
-- member of the union and writes back only partners and children, so an
-- animal stored there would vanish on the next family edit.
--
-- category 'companion' keeps it out of the generic Connections picker (see
-- RelationshipRepository.findConnectableTypes): those links go through
-- /api/v1/animals, which enforces the one-keeper rule the role contract alone
-- cannot (it allows one person AND one household). is_tree_relevant = 0.
INSERT OR IGNORE INTO relationship_types (
  id, code, name, inverse_name, category, description,
  is_system, is_directional, is_tree_relevant, default_confidence_id, sort_order
) VALUES (
  'rel_type_companion_of',
  'companion_of',
  'Companion Of',
  'Keeper Of',
  'companion',
  'An animal lived with a person or a household. Dates on the relationship are the time they were together.',
  1, 1, 0, 'confidence_unknown', 160
);

INSERT OR IGNORE INTO relationship_type_roles (
  id, relationship_type_id, role, allowed_object_type, min_count, max_count, sort_order, is_required
) VALUES
  ('rel_role_companion_of_animal', 'rel_type_companion_of', 'animal', 'animal', 1, 1, 10, 1),
  ('rel_role_companion_of_keeper_person', 'rel_type_companion_of', 'keeper', 'person', 1, 1, 20, 1),
  ('rel_role_companion_of_keeper_family', 'rel_type_companion_of', 'keeper', 'relationship', 1, 1, 21, 1);

-- 4. An animal can be the subject of the same links a person can.
--
-- RelationshipService totals required counts per role name across object
-- types, so a photo whose only subject is the dog still satisfies appears_in's
-- required subject, and the existing person rows need no change.
INSERT OR IGNORE INTO relationship_type_roles (
  id, relationship_type_id, role, allowed_object_type, min_count, max_count, sort_order, is_required
) VALUES
  ('rel_role_appears_in_subject_animal', 'rel_type_appears_in', 'subject', 'animal', 1, NULL, 11, 1),
  ('rel_role_describes_subject_animal', 'rel_type_describes', 'subject', 'animal', 0, NULL, 26, 0),
  ('rel_role_documents_subject_animal', 'rel_type_documents', 'subject', 'animal', 1, NULL, 27, 1),
  ('rel_role_associated_with_animal', 'rel_type_associated_with', 'item', 'animal', 0, NULL, 17, 0);

-- 5. Deleting a keeper removes the stint, not the animal.
--
-- PersonRepository.delete and deleteFamilyUnion both delete the keeper's
-- archive object. The cascade (or persons_archive_object_delete) removes the
-- keeper's member row but not the relationship, which would leave an edge
-- holding only the animal. This removes the edge with it; the animal stays.
--
-- Safe alongside person merge: moveArchiveMemberships moves members with an
-- UPDATE, which does not fire this.
CREATE TRIGGER IF NOT EXISTS trg_companion_keeper_removed AFTER DELETE ON relationship_members
WHEN OLD.role = 'keeper' AND EXISTS (
  SELECT 1 FROM relationships r
  WHERE r.id = OLD.relationship_id AND r.relationship_type_id = 'rel_type_companion_of'
)
BEGIN
  DELETE FROM archive_objects WHERE id = OLD.relationship_id;
END;
