/**
 * Differences between a batch under review and the tree (#113). Before commit,
 * an item's intake_conflicts rows are exactly the dates that disagree with a
 * matched person, each waiting for, or holding, the reviewer's answer.
 */
import { getDatabase } from '../../db/connection.js';
import { EventRepository } from '../../repositories/EventRepository.js';
import { IntakeRepository } from '../../repositories/IntakeRepository.js';
import { PersonRepository } from '../../repositories/PersonRepository.js';
import { isCoveredBy } from './dates.js';
import { eventStatement, personStatements, resolveVital, vitalType, type VitalStatement, type VitalType } from './vitals.js';
import type { EventProposalPayload, IntakeConflict, IntakeProposal, PersonProposalPayload } from '../../types/intake.js';

interface Difference {
  proposalId: string;
  field: string;
  existing: string;
  incoming: string;
}

function findDifferences(proposals: IntakeProposal[]): Difference[] {
  const people = new PersonRepository();
  const events = new EventRepository();
  const refs = new Map<string, string>();
  const vitals = new Map<string, {
    personId: string; type: VitalType; cardId: string; statements: VitalStatement[];
  }>();
  const cardOf = new Map<string, string>();
  const add = (personId: string, type: VitalType, statement: VitalStatement) => {
    const key = `${personId}:${type}`;
    const entry = vitals.get(key) ?? { personId, type, cardId: cardOf.get(personId)!, statements: [] };
    entry.statements.push(statement);
    vitals.set(key, entry);
  };
  const live = proposals.filter((proposal) => proposal.decision !== 'reject');

  for (const proposal of live) {
    const payload = (proposal.edited_payload ?? proposal.payload) as PersonProposalPayload;
    if (payload.type !== 'person' || !payload.existingPersonId || !people.findById(payload.existingPersonId)) continue;
    refs.set(payload.ref, payload.existingPersonId);
    if (!cardOf.has(payload.existingPersonId)) cardOf.set(payload.existingPersonId, proposal.id);
    for (const [type, statement] of personStatements(proposals, proposal, payload)) add(payload.existingPersonId, type, statement);
  }
  for (const proposal of live) {
    const payload = (proposal.edited_payload ?? proposal.payload) as EventProposalPayload;
    if (payload.type !== 'event') continue;
    const type = vitalType(payload.eventType);
    const personId = refs.get(payload.personRef);
    if (type && personId) add(personId, type, eventStatement(proposal, payload));
  }

  return [...vitals.values()].flatMap(({ personId, type, cardId, statements }) => {
    const incoming = resolveVital(statements).date;
    const existing = events.findByPerson(personId).find((event) => vitalType(event.event_type) === type)?.event_date;
    return incoming && existing && !isCoveredBy(incoming, existing)
      ? [{ proposalId: cardId, field: `${type}Date`, existing, incoming }]
      : [];
  });
}

/** Brings an item's rows up to date with its cards and the tree. An answer
 *  stands only while both values it chose between are unchanged. Items no
 *  longer under review keep the record commit left. */
export function syncConflicts(intakeItemId: string): IntakeConflict[] {
  const repo = new IntakeRepository();
  return getDatabase().transaction(() => {
    if (repo.findItemById(intakeItemId)?.status === 'awaiting_review') {
      const rows = new Map(repo.findConflictsByItem(intakeItemId).map((row) => [`${row.proposal_id}:${row.field_name}`, row]));
      for (const difference of findDifferences(repo.findProposalsByItem(intakeItemId))) {
        const key = `${difference.proposalId}:${difference.field}`;
        const row = rows.get(key);
        rows.delete(key);
        if (!row) {
          repo.createConflict({
            intake_item_id: intakeItemId, proposal_id: difference.proposalId, record_type: 'person',
            field_name: difference.field, existing_value: difference.existing, incoming_value: difference.incoming,
          });
        } else if (row.existing_value !== difference.existing || row.incoming_value !== difference.incoming) {
          repo.updateConflictValues(row.id, difference.existing, difference.incoming);
        }
      }
      for (const stale of rows.values()) repo.deleteConflict(stale.id);
    }
    return repo.findConflictsByItem(intakeItemId);
  })();
}
