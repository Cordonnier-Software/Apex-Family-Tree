-- Roll back 178: remove animals and narrow both object-type CHECKs again.
--
-- Run with foreign keys OFF (as the tests do), so nothing below cascades on
-- its own: every row that points at an animal is deleted by hand, children
-- first, before the rebuild. The rebuild copies rows into tables whose CHECK
-- no longer allows 'animal', so a single animal row left behind would fail
-- the copy.

DROP TRIGGER IF EXISTS trg_companion_keeper_removed;

-- 1. Companion edges go entirely.
CREATE TEMP TABLE IF NOT EXISTS _178_edges AS
  SELECT id FROM relationships WHERE relationship_type_id = 'rel_type_companion_of';

-- 2. Other edges lose their animal members. Remember which ones, so an edge
-- left without anyone on the far side (a story that described only the dog)
-- can go too, while a photo of the dog and two people keeps the people.
CREATE TEMP TABLE IF NOT EXISTS _178_touched AS
  SELECT DISTINCT rm.relationship_id AS id
  FROM relationship_members rm
  INNER JOIN archive_objects ao ON ao.id = rm.object_id
  WHERE ao.object_type = 'animal'
    AND rm.relationship_id NOT IN (SELECT id FROM _178_edges);

DELETE FROM relationship_members
WHERE object_id IN (SELECT id FROM archive_objects WHERE object_type = 'animal');

INSERT INTO _178_edges
  SELECT t.id FROM _178_touched t
  WHERE (SELECT COUNT(*) FROM relationship_members rm WHERE rm.relationship_id = t.id) < 2;

DELETE FROM relationship_members WHERE relationship_id IN (SELECT id FROM _178_edges);
DELETE FROM relationships WHERE id IN (SELECT id FROM _178_edges);
DELETE FROM archive_objects WHERE id IN (SELECT id FROM _178_edges);

-- 3. Everything else that can point at an animal archive object.
DELETE FROM object_tags WHERE object_id IN (SELECT id FROM archive_objects WHERE object_type = 'animal');
DELETE FROM collection_items WHERE item_object_id IN (SELECT id FROM archive_objects WHERE object_type = 'animal');
DELETE FROM claim_subjects WHERE subject_object_id IN (SELECT id FROM archive_objects WHERE object_type = 'animal');
DELETE FROM claim_evidence WHERE evidence_object_id IN (SELECT id FROM archive_objects WHERE object_type = 'animal');
-- The one reference with no ON DELETE action. The claim itself is about
-- something the user wrote, so it stays, without a subject.
UPDATE claims SET subject_object_id = NULL
WHERE subject_object_id IN (SELECT id FROM archive_objects WHERE object_type = 'animal');
DELETE FROM archive_search WHERE object_type = 'animal';

DROP TABLE IF EXISTS animals;
DELETE FROM archive_objects WHERE object_type = 'animal';

DROP TABLE IF EXISTS _178_edges;
DROP TABLE IF EXISTS _178_touched;

-- 4. The seeded types and roles.
DELETE FROM relationship_type_roles WHERE allowed_object_type = 'animal';
DELETE FROM relationship_type_roles WHERE relationship_type_id = 'rel_type_companion_of';
DELETE FROM relationship_types WHERE id = 'rel_type_companion_of';

-- 5. Narrow the CHECKs: the same rebuild as 178, in reverse, including the
-- two triggers on other tables that would otherwise block the RENAME.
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
    'relationship'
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

CREATE TRIGGER persons_archive_object_delete AFTER DELETE ON persons
BEGIN
  DELETE FROM relationship_members WHERE object_id = OLD.id;
  DELETE FROM archive_objects WHERE id = OLD.id AND object_type = 'person';
END;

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
    'relationship'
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
