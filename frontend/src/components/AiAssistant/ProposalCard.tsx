import React, { useState } from 'react';
import { fieldLabel, type IntakeConflict, type IntakeProposal, type PersonMatch } from './intakeReview';
import ProposalEditForm from './ProposalEditForm';
import styles from './AiAssistantPanel.module.css';

interface ProposalCardProps {
  proposal: IntakeProposal;
  summary: string;
  disabled: boolean;
  /** Dates on this card's person that differ from the tree. */
  conflicts?: IntakeConflict[];
  onResolve?: (conflictId: string, resolution: 'accept_incoming' | 'keep_existing') => void;
  /** Resolves to the server's reason when it refuses the decision. */
  onDecide: (decision: 'accept' | 'edit' | 'reject', editedPayload?: Record<string, unknown>) => Promise<string | null>;
}

/** One extracted fact, rendered as the assistant's "reply": the citation
 *  quote(s) backing it, any existing-person matches for a person proposal,
 *  and accept/edit/reject controls. */
const ProposalCard: React.FC<ProposalCardProps> = ({ proposal, summary, disabled, conflicts = [], onResolve, onDecide }) => {
  const payload = proposal.edited_payload ?? proposal.payload;
  const citations = (payload.citations ?? []) as { quote: string; citationStatus: string }[];
  const matches = (payload.matches ?? []) as PersonMatch[];
  const decided = proposal.decision;
  const isPerson = proposal.proposal_type === 'person';
  const attached = isPerson && !!payload.existingPersonId;
  const [editing, setEditing] = useState(false);

  // What the headline leaves out, so a correction to it can be seen.
  const details = [
    isPerson && payload.birthDate ? `born ${String(payload.birthDate)}` : '',
    isPerson && payload.deathDate ? `died ${String(payload.deathDate)}` : '',
    proposal.proposal_type === 'event' ? String(payload.place ?? '') : '',
  ].filter(Boolean);

  const badgeClass = decided === 'accept' ? styles.badgeAccepted : decided === 'reject' ? styles.badgeRejected : decided === 'edit' ? styles.badgeEdited : '';

  return (
    <div className={styles.proposalCard}>
      <div className={styles.proposalHeader}>
        <span className={styles.proposalType}>{proposal.proposal_type}</span>
        {decided && <span className={badgeClass}>{decided}</span>}
      </div>
      <p className={styles.proposalSummary}>{summary}</p>

      {details.length > 0 && <p className={styles.proposalDetails}>{details.join(' · ')}</p>}

      {matches.length > 0 && !disabled && (
        <div className={styles.matchList}>
          <span className={styles.matchLabel}>Already in the tree — use instead of creating a new person?</span>
          {matches.map((match) => (
            <button
              key={match.personId}
              type="button"
              className={styles.matchChip}
              aria-pressed={match.personId === payload.existingPersonId}
              title={match.reasons.join('; ')}
              onClick={() => void onDecide('edit', { ...payload, existingPersonId: match.personId })}
            >
              {match.displayName}{match.birthYear ? ` (b. ${match.birthYear})` : ''} — {match.score}% match
            </button>
          ))}
        </div>
      )}
      {attached && (
        <p className={styles.muted}>
          Will attach to {matches.find((match) => match.personId === payload.existingPersonId)?.displayName ?? 'the selected person'}, already in the tree.
        </p>
      )}
      {attached && !disabled && (
        <button type="button" className={styles.linkButton} onClick={() => void onDecide('edit', { ...payload, existingPersonId: null })}>
          Create a new person instead
        </button>
      )}

      {!disabled && conflicts.map((conflict) => (
        <div key={conflict.id} className={styles.conflictBanner} role="group" aria-label={`Choose the ${fieldLabel(conflict.field_name)}`}>
          The tree has {fieldLabel(conflict.field_name)} {conflict.existing_value}; this source says {conflict.incoming_value}.
          <div className={styles.decisionRow}>
            <button
              type="button"
              className={styles.matchChip}
              aria-pressed={conflict.resolution === 'keep_existing'}
              onClick={() => onResolve?.(conflict.id, 'keep_existing')}
            >
              Keep {conflict.existing_value}
            </button>
            <button
              type="button"
              className={styles.matchChip}
              aria-pressed={conflict.resolution === 'accept_incoming'}
              onClick={() => onResolve?.(conflict.id, 'accept_incoming')}
            >
              Use {conflict.incoming_value}
            </button>
          </div>
        </div>
      ))}

      <ul className={styles.citationList}>
        {citations.map((citation, i) => (
          <li
            key={i}
            className={
              citation.citationStatus === 'verified' ? styles.citationVerified
                : citation.citationStatus === 'unconfirmed_image' ? styles.citationUnconfirmed
                  : styles.citationUnverified
            }
          >
            “{citation.quote}”
            {citation.citationStatus === 'unconfirmed_image' && (
              <span className={styles.citationUnconfirmedLabel}> — from image, verify against the source</span>
            )}
          </li>
        ))}
      </ul>

      {editing && !disabled ? (
        <ProposalEditForm
          type={proposal.proposal_type}
          payload={payload}
          attached={attached}
          saveLabel={!decided && matches.length > 0 ? 'Save as new person' : 'Save'}
          onSave={(edited) => onDecide('edit', edited)}
          onClose={() => setEditing(false)}
        />
      ) : (
        <div className={styles.decisionRow}>
          <button type="button" disabled={disabled} className={styles.smallButton} onClick={() => void onDecide('accept')}>
            {matches.length > 0 && !attached ? 'Create as new person' : 'Accept'}
          </button>
          <button type="button" disabled={disabled} className={styles.smallButton} onClick={() => setEditing(true)}>
            Edit
          </button>
          <button type="button" disabled={disabled} className={styles.smallButtonDanger} onClick={() => void onDecide('reject')}>
            Reject
          </button>
        </div>
      )}
    </div>
  );
};

export default ProposalCard;
