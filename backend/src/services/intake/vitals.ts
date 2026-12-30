/**
 * A birth or death can reach a commit twice: as a date on a person card and as
 * an event card of its own. This settles each into the one value to save (#112).
 */
import { datesAgree, isCoveredBy } from './dates.js';
import type { EventProposalPayload, IntakeProposal, PersonProposalPayload } from '../../types/intake.js';

export type VitalType = 'birth' | 'death';

export function vitalType(eventType: string): VitalType | null {
  const normalized = eventType.trim().toLowerCase();
  return normalized === 'birth' || normalized === 'death' ? normalized : null;
}

export interface VitalStatement {
  proposalId: string;
  source: 'person' | 'event';
  date: string | null;
  place: string | null;
  /** The reviewer changed this date by hand. */
  edited: boolean;
}

export interface ResolvedVital {
  date: string | null;
  place: string | null;
  /** Statements whose date disagrees with the one being saved. */
  disagreeing: VitalStatement[];
}

/** An edited date beats an unedited one, then an event card beats a person
 *  card, since only the event card carries a place. */
function rank(statement: VitalStatement): number {
  return (statement.edited ? 2 : 0) + (statement.source === 'event' ? 1 : 0);
}

export function resolveVital(statements: VitalStatement[]): ResolvedVital {
  const ranked = [...statements].sort((a, b) => rank(b) - rank(a));
  const winner = ranked.find((statement) => statement.date);
  let date = winner?.date ?? null;
  const disagreeing: VitalStatement[] = [];

  for (const statement of ranked) {
    if (!statement.date || !date) continue;
    if (!datesAgree(statement.date, date)) disagreeing.push(statement);
    // Take the fuller of two agreeing dates, unless the reviewer typed the
    // shorter one deliberately.
    else if (!winner!.edited && isCoveredBy(date, statement.date)) date = statement.date;
  }

  return { date, place: ranked.find((statement) => statement.place)?.place ?? null, disagreeing };
}

/** The births and deaths a person card states, leaving out any the reviewer
 *  rejected on the matching event card. */
export function personStatements(
  proposals: IntakeProposal[], proposal: IntakeProposal, payload: PersonProposalPayload,
): [VitalType, VitalStatement][] {
  const original = proposal.payload as PersonProposalPayload;
  return (['birth', 'death'] as const).flatMap((type): [VitalType, VitalStatement][] => {
    const field = type === 'birth' ? 'birthDate' : 'deathDate';
    const date = payload[field] || null;
    if (!date) return [];
    const rejected = proposals.some((other) => {
      if (other.decision !== 'reject' || other.payload.type !== 'event') return false;
      const event = other.payload;
      return event.personRef === payload.ref && vitalType(event.eventType) === type
        && !!event.date && datesAgree(event.date, date);
    });
    return rejected ? [] : [[type, {
      proposalId: proposal.id, source: 'person', date, place: null,
      edited: (original[field] || null) !== date,
    }]];
  });
}

export function eventStatement(proposal: IntakeProposal, payload: EventProposalPayload): VitalStatement {
  return {
    proposalId: proposal.id, source: 'event', date: payload.date || null, place: payload.place || null,
    edited: (payload.date || null) !== ((proposal.payload as EventProposalPayload).date || null),
  };
}
