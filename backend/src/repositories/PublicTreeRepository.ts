import { BaseRepository } from './base.js';
import { PUBLIC_EVENT_TYPES, type EventDateFields } from '../services/publicTree/rules.js';
import type { Name } from '../types/db.js';

/* Every query here names its columns. Notes, descriptions, plots, source URLs
   and GEDCOM ids are not among them, so nothing downstream can publish what it
   was never handed (#95). */

export interface PublicPersonRow {
  id: string;
  display_name: string | null;
  is_living: number;
  is_private: number;
  public_override: number;
}

export interface PublicEventRow extends EventDateFields {
  person_id: string | null;
  family_id: string | null;
  event_type: string;
  event_place: string | null;
}

export interface PublicFamilyRow {
  id: string;
  spouse1_id: string | null;
  spouse2_id: string | null;
}

export interface PublicMemberRow {
  family_id: string;
  person_id: string;
  role: string;
  sort_order: number;
}

/* A person or event can also be marked private on its archive object. The
   editor keeps the two in step for people, but either one is enough to hide. */
const HIDDEN_LEVELS = "('private', 'restricted')";

export class PublicTreeRepository extends BaseRepository {
  /**
   * A value that changes whenever the database does: total_changes() counts
   * this connection's writes, data_version those of any other.
   */
  changeToken(): string {
    const { n } = this.db.prepare('SELECT total_changes() AS n').get() as { n: number };
    return `${n}:${this.db.pragma('data_version', { simple: true })}`;
  }

  persons(): PublicPersonRow[] {
    return this.db.prepare(`
      SELECT p.id, p.display_name, p.is_living, p.public_override,
        CASE WHEN p.is_private <> 0 OR a.privacy_level IN ${HIDDEN_LEVELS} THEN 1 ELSE 0 END AS is_private
      FROM persons p
      LEFT JOIN archive_objects a ON a.id = p.id
    `).all() as PublicPersonRow[];
  }

  /** Primary name first for each person. */
  names(): Name[] {
    return this.db.prepare(`
      SELECT id, person_id, name_type, prefix, given_name, middle_name, surname, suffix, nickname, is_primary
      FROM names ORDER BY person_id, is_primary DESC, sort_order ASC
    `).all() as Name[];
  }

  events(): PublicEventRow[] {
    return this.db.prepare(`
      SELECT e.person_id, e.family_id, e.event_type, e.event_place, e.event_date, e.event_date_end,
        e.event_date_qualifier, e.event_date_sort_key, e.event_date_end_sort_key
      FROM events e
      LEFT JOIN archive_objects a ON a.id = e.id
      WHERE e.event_type IN (${PUBLIC_EVENT_TYPES.map(() => '?').join(', ')})
        AND COALESCE(a.privacy_level, 'family') NOT IN ${HIDDEN_LEVELS}
      ORDER BY e.event_date_sort_key, e.id
    `).all(...PUBLIC_EVENT_TYPES) as PublicEventRow[];
  }

  families(): PublicFamilyRow[] {
    return this.db.prepare(
      'SELECT id, spouse1_id, spouse2_id FROM families ORDER BY marriage_date_sort_key IS NULL, marriage_date_sort_key, id',
    ).all() as PublicFamilyRow[];
  }

  members(): PublicMemberRow[] {
    return this.db.prepare(
      'SELECT family_id, person_id, role, sort_order FROM family_members ORDER BY family_id, sort_order, id',
    ).all() as PublicMemberRow[];
  }
}
