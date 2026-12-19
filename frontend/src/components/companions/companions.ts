/**
 * Companion animals (#50): shared types, API calls and display helpers.
 *
 * The archive object type is 'animal' and the API lives at /api/v1/animals,
 * so a working horse fits the same record; everything a reader sees says
 * "pet".
 */

export type AnimalSex = 'male' | 'female' | 'unknown';
export type PrivacyLevel = 'public' | 'family' | 'private' | 'restricted';

export interface AnimalRecord {
  id: string;
  title: string;
  summary: string | null;
  privacy_level: PrivacyLevel;
  species: string | null;
  breed: string | null;
  sex: AnimalSex | null;
  description: string | null;
  cover_artifact_id: string | null;
  birth_date_text: string | null;
  death_date_text: string | null;
  keeper_count: number;
  updated_at: string;
}

export interface AnimalKeeper {
  link_id: string;
  animal_id: string;
  keeper_id: string;
  keeper_type: 'person' | 'household';
  keeper_title: string;
  from_text: string | null;
  to_text: string | null;
  date_start: string | null;
  date_end: string | null;
  label: string | null;
  notes: string | null;
}

export interface ConnectedObject {
  relationship_id: string;
  relationship_type_code: string;
  role: string;
  object_id: string;
  object_type: string;
  title: string;
  summary: string | null;
  artifact_type_name: string | null;
}

export interface AnimalTimelineEntry {
  kind: 'birth' | 'death' | 'keeper_start' | 'keeper_end' | 'photo' | 'story';
  date: string;
  date_text: string;
  label: string;
  source: 'record' | 'keeper_link' | 'photo' | 'story';
  object_id: string | null;
  object_type: string | null;
}

export interface AnimalDetail extends AnimalRecord {
  keepers: AnimalKeeper[];
  connected_objects: ConnectedObject[];
  timeline: AnimalTimelineEntry[];
}

export interface CompanionEntry {
  animal: AnimalRecord;
  link: AnimalKeeper;
  also_with: AnimalKeeper[];
}

export interface HouseholdCompanions {
  family_id: string;
  family_title: string;
  member_role: 'partner' | 'child';
  animals: CompanionEntry[];
  hidden_before_birth: CompanionEntry[];
}

export interface PersonCompanions {
  own: CompanionEntry[];
  households: HouseholdCompanions[];
}

/** A household the pet can belong to, as the Add pet dialog offers it. */
export interface HouseholdOption {
  family_id: string;
  family_title: string;
  member_role: 'partner' | 'child';
}

/** Offered as suggestions, never enforced: species is free text. */
export const SPECIES_SUGGESTIONS = ['Dog', 'Cat', 'Horse', 'Bird', 'Rabbit', 'Fish', 'Guinea pig', 'Hamster', 'Reptile'];

export const SEX_LABELS: Record<AnimalSex, string> = { male: 'Male', female: 'Female', unknown: 'Unknown' };

export class ApiError extends Error {}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    credentials: 'include',
    ...init,
    headers: init?.body ? { 'Content-Type': 'application/json', ...(init.headers ?? {}) } : init?.headers,
  });
  if (!res.ok) {
    let message = `HTTP ${res.status}`;
    try {
      const body = await res.json() as { error?: string; details?: string[] };
      message = body.details?.join(', ') || body.error || message;
    } catch { /* non-JSON body */ }
    throw new ApiError(message);
  }
  return (res.status === 204 ? undefined : await res.json()) as T;
}

export interface AnimalInput {
  title?: string;
  species?: string | null;
  breed?: string | null;
  sex?: AnimalSex | '' | null;
  birth_date?: string | null;
  death_date?: string | null;
  description?: string | null;
  summary?: string | null;
  privacy_level?: PrivacyLevel;
}

export interface KeeperInput {
  keeper_id: string;
  from?: string | null;
  to?: string | null;
  label?: string | null;
}

export const animalsApi = {
  list: (q?: string) =>
    request<{ data: AnimalRecord[]; total_count: number }>(`/api/v1/animals?limit=200${q?.trim() ? `&q=${encodeURIComponent(q.trim())}` : ''}`),
  get: (id: string) => request<AnimalDetail>(`/api/v1/animals/${id}`),
  create: (input: AnimalInput) => request<AnimalRecord>('/api/v1/animals', { method: 'POST', body: JSON.stringify(input) }),
  update: (id: string, input: AnimalInput) => request<AnimalRecord>(`/api/v1/animals/${id}`, { method: 'PUT', body: JSON.stringify(input) }),
  remove: (id: string) => request<void>(`/api/v1/animals/${id}`, { method: 'DELETE' }),
  addKeeper: (id: string, input: KeeperInput) =>
    request<AnimalKeeper>(`/api/v1/animals/${id}/keepers`, { method: 'POST', body: JSON.stringify(input) }),
  removeKeeper: (id: string, linkId: string) => request<void>(`/api/v1/animals/${id}/keepers/${linkId}`, { method: 'DELETE' }),
  /* These two feed sections embedded in long pages; a response of the wrong
     shape must fail the section, never throw while the whole page renders. */
  forPerson: async (personId: string) => {
    const body = await request<PersonCompanions>(`/api/v1/people/${personId}/companions`);
    if (!Array.isArray(body?.own) || !Array.isArray(body?.households)) throw new ApiError('Unexpected response');
    return body;
  },
  forFamily: async (familyId: string) => {
    const body = await request<CompanionEntry[]>(`/api/v1/families/${familyId}/companions`);
    if (!Array.isArray(body)) throw new ApiError('Unexpected response');
    return body;
  },
  /** Photos, stories and papers use the general relationship route. */
  connect: (relationshipTypeCode: 'appears_in' | 'describes' | 'documents', animalId: string, otherId: string) => {
    const otherRole = { appears_in: 'artifact', describes: 'story', documents: 'document' }[relationshipTypeCode];
    return request<{ id: string }>('/api/v1/relationships', {
      method: 'POST',
      body: JSON.stringify({
        relationship_type_code: relationshipTypeCode,
        members: [{ object_id: otherId, role: otherRole }, { object_id: animalId, role: 'subject' }],
      }),
    });
  },
};

/** "abt 2011 – Oct 2024", "b. 1985", "d. 1998", or null when neither is known. */
export function lifespan(animal: Pick<AnimalRecord, 'birth_date_text' | 'death_date_text'>): string | null {
  const born = animal.birth_date_text;
  const died = animal.death_date_text;
  if (born && died) return `${born} – ${died}`;
  if (born) return `b. ${born}`;
  if (died) return `d. ${died}`;
  return null;
}

/** "Jun 2011 – Aug 2022", "from 2011", "until 2015", or null. */
export function stintDates(keeper: Pick<AnimalKeeper, 'from_text' | 'to_text'>): string | null {
  if (keeper.from_text && keeper.to_text) return `${keeper.from_text} – ${keeper.to_text}`;
  if (keeper.from_text) return `from ${keeper.from_text}`;
  if (keeper.to_text) return `until ${keeper.to_text}`;
  return null;
}

/** "Labrador Retriever · Female · abt 2011 – Oct 2024", dropping what is unknown. */
export function describeAnimal(animal: AnimalRecord): string {
  return [
    animal.breed || animal.species,
    animal.sex && animal.sex !== 'unknown' ? SEX_LABELS[animal.sex] : null,
    lifespan(animal),
  ].filter(Boolean).join(' · ');
}

/** Link target for a keeper: a person's page or the household's family page. */
export function keeperPath(keeper: Pick<AnimalKeeper, 'keeper_type' | 'keeper_id'>): string {
  return keeper.keeper_type === 'household' ? `/families/${keeper.keeper_id}` : `/people/${keeper.keeper_id}`;
}
