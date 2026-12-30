export type ProposalType = 'person' | 'relationship' | 'event' | 'fact';
export type ProposalDecisionKind = 'accept' | 'edit' | 'reject';

export interface Citation {
  quote: string;
  locator?: string | null;
  /** 'unconfirmed_image' (#73 Phase 2): the source was an uploaded image/PDF,
   *  so the quote was never substring-checked against anything -- it still
   *  counts as a citation, just one the reviewer has to confirm by eye. */
  citationStatus: 'verified' | 'unverified' | 'unconfirmed_image';
}

export interface IntakeProposal {
  id: string;
  intake_item_id: string;
  proposal_type: ProposalType;
  payload: Record<string, unknown> & { citations: Citation[] };
  confidence: number | null;
  decision: ProposalDecisionKind | null;
  edited_payload: (Record<string, unknown> & { citations: Citation[] }) | null;
  committed_object_id: string | null;
}

export interface IntakeConflict {
  id: string;
  proposal_id: string;
  record_type: string;
  field_name: string;
  existing_value: string | null;
  incoming_value: string | null;
  resolution: 'accept_incoming' | 'keep_existing' | 'edit' | null;
}

export interface IntakeItem {
  id: string;
  /** '' for a file-only submission. */
  source_text: string;
  status: 'pending' | 'extracting' | 'awaiting_review' | 'committed' | 'cancelled' | 'failed';
  created_at: string;
  source_file_path: string | null;
  source_file_mime_type: string | null;
  source_file_original_name: string | null;
  source_artifact_id: string | null;
  /** The file the turn was read from, if the server still has it. */
  source_preview?: { name: string; mime_type: string } | null;
  /** 'suggested' (#73 Phase 3): an admin-triggered scan over an existing
   *  artifact, not something the user pasted or attached this session. */
  trigger: 'manual' | 'suggested';
}

/** How many proposals in this turn still have no decision -- the commit
 *  button stays disabled until this is 0, since #73 forbids a partial
 *  silent commit. Each decision posts to the server immediately (see
 *  ProposalCard/AiAssistantPanel), so `proposal.decision` itself -- not a
 *  separate local draft state -- is the source of truth here. */
export function unresolvedCount(proposals: IntakeProposal[]): number {
  return proposals.filter((proposal) => !proposal.decision).length;
}

export interface PersonMatch {
  personId: string;
  score: number;
  reasons: string[];
  displayName: string;
  birthYear: number | null;
}

const UNKNOWN_PERSON = 'Unknown person';

export function effectivePayload(proposal: IntakeProposal): Record<string, unknown> {
  return proposal.edited_payload ?? proposal.payload;
}

function personName(proposal: IntakeProposal): string {
  const payload = effectivePayload(proposal);
  // Attached to someone in the tree, their name there is what stands: commit
  // ignores the card's own.
  const matches = (payload.matches ?? []) as PersonMatch[];
  const attached = matches.find((match) => match.personId === payload.existingPersonId);
  if (attached) return attached.displayName;
  return [payload.givenName, payload.surname].filter(Boolean).join(' ') || 'Unnamed person';
}

/** The model's refs ("person_1") to names, from the person cards of a turn. */
export function personNames(proposals: IntakeProposal[]): Map<string, string> {
  const names = new Map<string, string>();
  for (const proposal of proposals) {
    const ref = proposal.payload.ref as string | undefined;
    if (proposal.proposal_type === 'person' && ref && !names.has(ref)) names.set(ref, personName(proposal));
  }
  return names;
}

const RELATION_PHRASES: Record<string, string> = {
  spouse_of: 'is the spouse of',
  parent_of: 'is a parent of',
  child_of: 'is a child of',
};

export function proposalSummary(proposal: IntakeProposal, names: Map<string, string> = new Map()): string {
  const payload = effectivePayload(proposal);
  const nameOf = (ref: unknown) => names.get(String(ref)) ?? UNKNOWN_PERSON;
  switch (proposal.proposal_type) {
    case 'person':
      return personName(proposal);
    case 'relationship': {
      const relType = String(payload.relType ?? '');
      return `${nameOf(payload.personARef)} ${RELATION_PHRASES[relType] ?? relType} ${nameOf(payload.personBRef)}`;
    }
    case 'event':
      return `${String(payload.eventType ?? 'event')}${payload.date ? ` (${String(payload.date)})` : ''}`;
    case 'fact':
      return String(payload.statement ?? '');
    default:
      return 'Proposal';
  }
}

const KINDS: [ProposalType, string, string][] = [
  ['person', 'person', 'people'],
  ['relationship', 'relationship', 'relationships'],
  ['event', 'event', 'events'],
  ['fact', 'fact', 'facts'],
];

export function turnSummary(proposals: IntakeProposal[]): string {
  const counts = KINDS.flatMap(([type, one, many]) => {
    const n = proposals.filter((proposal) => proposal.proposal_type === type).length;
    return n ? [`${n} ${n === 1 ? one : many}`] : [];
  });
  return `Found ${counts.join(', ')}.`;
}

/** The person a card is filed under. A relationship goes under its first. */
function subjectRef(proposal: IntakeProposal): string {
  const payload = proposal.payload;
  return String(payload.ref ?? payload.personARef ?? payload.personRef ?? payload.subjectRef ?? '');
}

export interface PersonGroup {
  key: string;
  title: string;
  proposals: IntakeProposal[];
}

export function groupByPerson(proposals: IntakeProposal[]): PersonGroup[] {
  const groups: PersonGroup[] = [...personNames(proposals)].map(([ref, name]) => ({ key: ref, title: name, proposals: [] }));
  const unknown: PersonGroup = { key: '', title: UNKNOWN_PERSON, proposals: [] };
  const byRef = new Map(groups.map((group) => [group.key, group]));

  // Person cards first, so each heads its own group.
  const ordered = [...proposals].sort((a, b) => Number(b.proposal_type === 'person') - Number(a.proposal_type === 'person'));
  for (const proposal of ordered) (byRef.get(subjectRef(proposal)) ?? unknown).proposals.push(proposal);

  return [...groups, unknown].filter((group) => group.proposals.length > 0);
}

/** The relationships, events and facts that cannot be committed without this
 *  person. */
export function relatedProposals(person: IntakeProposal, proposals: IntakeProposal[]): IntakeProposal[] {
  const ref = person.payload.ref;
  return proposals.filter((proposal) => {
    const payload = proposal.payload;
    return proposal.proposal_type !== 'person'
      && [payload.personARef, payload.personBRef, payload.personRef, payload.subjectRef].includes(ref);
  });
}

const FIELD_LABELS: Record<string, string> = {
  birthDate: 'birth date', deathDate: 'death date', birthPlace: 'birth place', deathPlace: 'death place',
};

export function fieldLabel(field: string): string {
  return FIELD_LABELS[field] ?? field;
}

const NOT_SAVED: Record<string, string> = {
  citations: 'its quote was not found in the source',
  personARef: 'a person it refers to was not added',
  personBRef: 'a person it refers to was not added',
  personRef: 'a person it refers to was not added',
  subjectRef: 'a person it refers to was not added',
  existingPersonId: 'the matched person is no longer in the tree',
  relType: 'it is unclear which family the child belongs to',
};

/** A commit conflict in words. The stored values can be refs, ids or raw JSON,
 *  so only dates and places are quoted. */
export function describeConflict(conflict: IntakeConflict, proposals: IntakeProposal[], names: Map<string, string>): string {
  const proposal = proposals.find((p) => p.id === conflict.proposal_id);
  const subject = proposal ? proposalSummary(proposal, names) : 'A proposal';
  const reason = NOT_SAVED[conflict.field_name];
  if (reason) return `${subject}: not saved, because ${reason}.`;

  const person = (proposal && names.get(subjectRef(proposal))) || subject;
  const field = FIELD_LABELS[conflict.field_name] ?? conflict.field_name;
  if (conflict.resolution === 'accept_incoming') {
    return `${person}, ${field}: “${conflict.existing_value}” was replaced with “${conflict.incoming_value}”, as chosen.`;
  }
  if (conflict.resolution === 'keep_existing') {
    return `${person}, ${field}: kept “${conflict.existing_value}”, as chosen; this source says “${conflict.incoming_value}”.`;
  }
  return `${person}, ${field}: “${conflict.incoming_value ?? '—'}” was not saved; it conflicts with “${conflict.existing_value ?? '—'}”.`;
}
