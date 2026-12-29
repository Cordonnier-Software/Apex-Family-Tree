/**
 * Checks a reviewer's `edit` decision (#112). Only the fields a reviewer may
 * change are taken from the request; refs, citations and matches stay as
 * extracted.
 */
import { isIntakeDate } from './dates.js';
import type { ProposalPayload, ProposalType } from '../../types/intake.js';

type FieldKind = 'required' | 'text' | 'date' | 'relType';

const EDITABLE: Record<ProposalType, Record<string, FieldKind>> = {
  person: { givenName: 'required', surname: 'text', birthDate: 'date', deathDate: 'date', existingPersonId: 'text' },
  relationship: { relType: 'relType' },
  event: { eventType: 'required', date: 'date', place: 'text' },
  fact: { statement: 'required' },
};

const REL_TYPES = new Set(['spouse_of', 'parent_of', 'child_of']);

function fieldError(field: string, kind: FieldKind, value: unknown): string | null {
  if (value !== null && typeof value !== 'string') return `${field} must be text`;
  const text = value?.trim() ?? '';
  if (kind === 'required' && !text) return `${field} cannot be empty`;
  if (kind === 'relType' && !REL_TYPES.has(text)) return `${field} must be spouse_of, parent_of or child_of`;
  if (kind === 'date' && text && !isIntakeDate(text)) {
    return `${field} must be a year, YYYY-MM-DD, or ABT/BEF/AFT/CAL/EST with one of those, or BET x AND y`;
  }
  return null;
}

/** The fields an edit may name, other than the choice of existing person. */
export function isEditableField(type: ProposalType, field: string): boolean {
  return field !== 'existingPersonId' && Object.hasOwn(EDITABLE[type], field);
}

/** The payload to store for an edit, or why it cannot be stored. A value the
 *  reviewer left as extracted is not judged: the model's own output must not
 *  block picking a match. */
export function applyEdit(
  original: ProposalPayload,
  edited: Record<string, unknown>,
): { payload: ProposalPayload } | { error: string } {
  const payload = { ...original } as unknown as Record<string, unknown>;

  for (const [field, kind] of Object.entries(EDITABLE[original.type])) {
    const value = edited[field];
    if (value === undefined || value === payload[field]) continue;
    const error = fieldError(field, kind, value);
    if (error) return { error };
    payload[field] = typeof value === 'string' ? value.trim() || null : value;
  }

  return { payload: payload as unknown as ProposalPayload };
}

/** Whether an edit changed what a proposal says, as opposed to only choosing
 *  which existing person it belongs to. */
export function isCorrection(original: ProposalPayload, edited: ProposalPayload | null): boolean {
  if (!edited) return false;
  const before = original as unknown as Record<string, unknown>;
  const after = edited as unknown as Record<string, unknown>;
  return Object.keys(EDITABLE[original.type])
    .filter((field) => field !== 'existingPersonId')
    .some((field) => (before[field] ?? null) !== (after[field] ?? null));
}
