import { describe, expect, it } from 'vitest';
import {
  describeConflict, groupByPerson, personNames, proposalSummary, relatedProposals, turnSummary, unresolvedCount,
  type IntakeConflict, type IntakeProposal,
} from './intakeReview';

function proposal(overrides: Partial<IntakeProposal> = {}): IntakeProposal {
  return {
    id: 'p1',
    intake_item_id: 'item1',
    proposal_type: 'fact',
    payload: { citations: [], statement: 'John Smith was a sailor.', subjectRef: 'ref1' },
    confidence: null,
    decision: null,
    edited_payload: null,
    committed_object_id: null,
    ...overrides,
  };
}

describe('unresolvedCount', () => {
  it('counts proposals with no decision yet', () => {
    const proposals = [proposal({ id: 'p1' }), proposal({ id: 'p2' }), proposal({ id: 'p3', decision: 'accept' })];
    expect(unresolvedCount(proposals)).toBe(2);
  });

  it('is zero once every proposal has a decision', () => {
    const proposals = [proposal({ id: 'p1', decision: 'accept' }), proposal({ id: 'p2', decision: 'reject' })];
    expect(unresolvedCount(proposals)).toBe(0);
  });
});

describe('proposalSummary', () => {
  it('summarizes a person proposal as its name', () => {
    expect(proposalSummary(proposal({ proposal_type: 'person', payload: { citations: [], givenName: 'John', surname: 'Smith' } }))).toBe('John Smith');
  });

  it('summarizes a fact proposal as its statement', () => {
    expect(proposalSummary(proposal())).toBe('John Smith was a sailor.');
  });

  it('prefers the edited payload over the original once one exists', () => {
    const withEdit = proposal({ edited_payload: { citations: [], statement: 'Edited statement.' } });
    expect(proposalSummary(withEdit)).toBe('Edited statement.');
  });
});

const card = (id: string, type: IntakeProposal['proposal_type'], payload: Record<string, unknown>, extra: Partial<IntakeProposal> = {}) =>
  proposal({ id, proposal_type: type, payload: { citations: [], ...payload }, ...extra });

const john = card('john', 'person', { ref: 'person_1', givenName: 'John', surname: 'Smith' });
const mary = card('mary', 'person', { ref: 'person_2', givenName: 'Mary', surname: 'Smith' });
const parent = card('rel', 'relationship', { personARef: 'person_1', personBRef: 'person_2', relType: 'parent_of' });
const born = card('born', 'event', { personRef: 'person_2', eventType: 'birth', date: '1920' });
const orphan = card('orphan', 'fact', { subjectRef: 'person_9', statement: 'Kept bees.' });
const batch = [john, mary, parent, born, orphan];

describe('readable review (#112)', () => {
  it('writes a relationship as a sentence with names', () => {
    expect(proposalSummary(parent, personNames(batch))).toBe('John Smith is a parent of Mary Smith');
  });

  it('uses an edited name, or the tree name once attached to a match', () => {
    const edited = { ...john, edited_payload: { ...john.payload, givenName: 'Jon' } };
    expect(personNames([edited]).get('person_1')).toBe('Jon Smith');
    const attached = {
      ...john,
      edited_payload: { ...john.payload, existingPersonId: 'x', matches: [{ personId: 'x', displayName: 'Jonathan Smith' }] },
    };
    expect(personNames([attached]).get('person_1')).toBe('Jonathan Smith');
  });

  it('never shows a ref for a person who was not extracted', () => {
    const rel = card('r2', 'relationship', { personARef: 'person_9', personBRef: 'person_1', relType: 'spouse_of' });
    expect(proposalSummary(rel, personNames(batch))).toBe('Unknown person is the spouse of John Smith');
  });

  it('counts what was found, leaving out kinds with none', () => {
    expect(turnSummary(batch)).toBe('Found 2 people, 1 relationship, 1 event, 1 fact.');
    expect(turnSummary([john])).toBe('Found 1 person.');
  });

  it('groups cards under their person, with unresolved ones last', () => {
    expect(groupByPerson(batch).map((group) => [group.title, group.proposals.map((p) => p.id)])).toEqual([
      ['John Smith', ['john', 'rel']],
      ['Mary Smith', ['mary', 'born']],
      ['Unknown person', ['orphan']],
    ]);
  });

  it('finds what depends on a person', () => {
    expect(relatedProposals(mary, batch).map((p) => p.id)).toEqual(['rel', 'born']);
  });

  it.each([
    [{ proposal_id: 'born', field_name: 'birthDate', existing_value: '1919', incoming_value: '1920' }, 'Mary Smith, birth date: “1920” was not saved; it conflicts with “1919”.'],
    [{ proposal_id: 'rel', field_name: 'personARef', existing_value: null, incoming_value: 'person_1' }, 'John Smith is a parent of Mary Smith: not saved, because a person it refers to was not added.'],
    [{ proposal_id: 'orphan', field_name: 'citations', existing_value: null, incoming_value: '[{"quote":"x"}]' }, 'Kept bees.: not saved, because its quote was not found in the source.'],
    [{ proposal_id: 'rel', field_name: 'relType', existing_value: null, incoming_value: 'Ambiguous which of 4f2a\'s families' }, 'John Smith is a parent of Mary Smith: not saved, because it is unclear which family the child belongs to.'],
    [{ proposal_id: 'john', field_name: 'existingPersonId', existing_value: null, incoming_value: '4f2a' }, 'John Smith: not saved, because the matched person is no longer in the tree.'],
  ])('describes a %o conflict in words', (conflict, expected) => {
    const full = { id: 'c', record_type: 'x', ...conflict } as IntakeConflict;
    expect(describeConflict(full, batch, personNames(batch))).toBe(expected);
  });
});
