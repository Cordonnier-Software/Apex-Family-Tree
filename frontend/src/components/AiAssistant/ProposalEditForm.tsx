import React, { useId, useState } from 'react';
import type { ProposalType } from './intakeReview';
import styles from './AiAssistantPanel.module.css';

interface Field {
  key: string;
  label: string;
  kind?: 'statement' | 'relationship';
}

const FIELDS: Record<ProposalType, Field[]> = {
  person: [
    { key: 'givenName', label: 'Given name' },
    { key: 'surname', label: 'Surname' },
    { key: 'birthDate', label: 'Birth date' },
    { key: 'deathDate', label: 'Death date' },
  ],
  relationship: [{ key: 'relType', label: 'Relationship', kind: 'relationship' }],
  event: [
    { key: 'eventType', label: 'Event type' },
    { key: 'date', label: 'Date' },
    { key: 'place', label: 'Place' },
  ],
  fact: [{ key: 'statement', label: 'Statement', kind: 'statement' }],
};

interface Props {
  type: ProposalType;
  payload: Record<string, unknown>;
  /** A person attached to someone in the tree keeps the tree's name. */
  attached: boolean;
  saveLabel: string;
  /** Resolves to the server's reason when it refuses the edit. */
  onSave: (editedPayload: Record<string, unknown>) => Promise<string | null>;
  onClose: () => void;
}

const ProposalEditForm: React.FC<Props> = ({ type, payload, attached, saveLabel, onSave, onClose }) => {
  const id = useId();
  const [draft, setDraft] = useState(() => Object.fromEntries(
    FIELDS[type].map((field) => [field.key, String(payload[field.key] ?? '')]),
  ));
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // The server's message starts with the field's key.
  const failed = FIELDS[type].find((field) => error?.startsWith(`${field.key} `));
  const message = failed ? failed.label + error!.slice(failed.key.length) : error;

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setSaving(true);
    const refusal = await onSave({ ...payload, ...draft });
    setSaving(false);
    if (refusal) setError(refusal);
    else onClose();
  };

  return (
    <form className={styles.editForm} onSubmit={(event) => void submit(event)}>
      {attached && (
        <p className={styles.muted}>
          The name in the tree is kept. A date that differs from the tree is recorded as a conflict, not overwritten.
        </p>
      )}
      {FIELDS[type].map((field) => {
        const control = {
          id: `${id}-${field.key}`,
          value: draft[field.key],
          disabled: attached && (field.key === 'givenName' || field.key === 'surname'),
          'aria-describedby': failed === field ? `${id}-error` : undefined,
          onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) =>
            setDraft({ ...draft, [field.key]: e.target.value }),
        };
        return (
          <div key={field.key} className={styles.editField}>
            <label htmlFor={control.id}>{field.label}</label>
            {field.kind === 'statement' ? <textarea {...control} rows={2} />
              : field.kind === 'relationship' ? (
                <select {...control}>
                  <option value="spouse_of">is the spouse of</option>
                  <option value="parent_of">is a parent of</option>
                  <option value="child_of">is a child of</option>
                </select>
              ) : <input type="text" {...control} />}
            {failed === field && <span id={`${id}-error`} className={styles.error}>{message}</span>}
          </div>
        );
      })}
      {error && !failed && <p className={styles.error}>{message}</p>}
      <div className={styles.editRow}>
        <button type="submit" className={styles.smallButton} disabled={saving}>{saveLabel}</button>
        <button type="button" className={styles.smallButton} onClick={onClose}>Cancel</button>
      </div>
    </form>
  );
};

export default ProposalEditForm;
