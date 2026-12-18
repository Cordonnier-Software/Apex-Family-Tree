import type { ArchivePrivacyLevel } from './archive.js';
import type { ConnectedObjectRecord } from './relationship.js';

/** Checked in the service, not the database: see migration 178. */
export const ANIMAL_SEXES = ['male', 'female', 'unknown'] as const;
export type AnimalSex = (typeof ANIMAL_SEXES)[number];

export interface AnimalRecord {
  id: string;
  object_type: 'animal';
  /** The animal's name. */
  title: string;
  summary: string | null;
  privacy_level: ArchivePrivacyLevel;
  is_deleted: number;
  created_at: string;
  updated_at: string;
  created_by: string | null;
  updated_by: string | null;
  species: string | null;
  breed: string | null;
  sex: AnimalSex | null;
  description: string | null;
  cover_artifact_id: string | null;
  birth_date_text: string | null;
  birth_date_start: string | null;
  birth_date_end: string | null;
  birth_date_precision: string | null;
  birth_date_qualifier: string | null;
  birth_date_sort_key: number | null;
  death_date_text: string | null;
  death_date_start: string | null;
  death_date_end: string | null;
  death_date_precision: string | null;
  death_date_qualifier: string | null;
  death_date_sort_key: number | null;
  /** Live companion links, people and households together. */
  keeper_count: number;
}

/** One stint: an animal with one keeper, over one span of time. */
export interface AnimalKeeper {
  /** The companion_of relationship's id. */
  link_id: string;
  animal_id: string;
  keeper_id: string;
  keeper_type: 'person' | 'household';
  /** The person's name, or the household's partners' names. */
  keeper_title: string;
  from_text: string | null;
  to_text: string | null;
  date_start: string | null;
  date_end: string | null;
  label: string | null;
  notes: string | null;
}

/**
 * One line of an animal's timeline. Read-only: every entry is derived from a
 * date stored somewhere else, and editing that record is how it changes.
 */
export interface AnimalTimelineEntry {
  kind: 'birth' | 'death' | 'keeper_start' | 'keeper_end' | 'photo' | 'story';
  /** ISO partial date (YYYY, YYYY-MM, YYYY-MM-DD), for ordering. */
  date: string;
  /** The date as written where it is stored. */
  date_text: string;
  label: string;
  /** Where the date comes from, so a reader knows what to edit. */
  source: 'record' | 'keeper_link' | 'photo' | 'story';
  object_id: string | null;
  object_type: string | null;
}

export interface AnimalDetail extends AnimalRecord {
  keepers: AnimalKeeper[];
  /** Photos, stories, papers: every other live link, companion links excluded. */
  connected_objects: ConnectedObjectRecord[];
  timeline: AnimalTimelineEntry[];
}

/** An animal as listed on a keeper's profile. */
export interface CompanionEntry {
  animal: AnimalRecord;
  /** The stint that puts it on this profile. */
  link: AnimalKeeper;
  /** The animal's other keepers, for "also with ...". */
  also_with: AnimalKeeper[];
}

export interface HouseholdCompanions {
  family_id: string;
  family_title: string;
  /** How the person belongs to this household. */
  member_role: 'partner' | 'child';
  animals: CompanionEntry[];
  /** Household animals that died before the person was born. */
  hidden_before_birth: CompanionEntry[];
}

export interface PersonCompanions {
  own: CompanionEntry[];
  households: HouseholdCompanions[];
}

export interface CreateAnimalInput {
  title: string;
  summary?: string | null;
  privacy_level?: ArchivePrivacyLevel;
  species?: string | null;
  breed?: string | null;
  sex?: AnimalSex | null;
  description?: string | null;
  cover_artifact_id?: string | null;
  birth_date?: string | null;
  death_date?: string | null;
  created_by?: string | null;
}

export type UpdateAnimalInput = Partial<Omit<CreateAnimalInput, 'created_by'>> & {
  updated_by?: string | null;
};

export interface KeeperInput {
  /** A person id, or a family id for the household. */
  keeper_id: string;
  from?: string | null;
  to?: string | null;
  label?: string | null;
  notes?: string | null;
  created_by?: string | null;
}

export type UpdateKeeperInput = Partial<Omit<KeeperInput, 'keeper_id' | 'created_by'>> & {
  updated_by?: string | null;
};
