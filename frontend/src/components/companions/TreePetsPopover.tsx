import React, { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { PawIcon } from './CompanionRow';
import { animalsApi, describeAnimal, stintDates, type CompanionEntry } from './companions';
import type { PetBadgeTarget } from './treePetBadges';
import styles from './TreePetsPopover.module.css';

interface TreePetsPopoverProps {
  target: PetBadgeTarget;
  /** Anchor point, in the positioned parent's coordinates: the badge's centre
      and its bottom (or top, when `above`). */
  x: number;
  y: number;
  above: boolean;
  onClose: () => void;
}

/**
 * The pets behind a badge on the tree (#50). A person's badge lists only
 * their own pets -- household pets have their own badge on the couple -- and
 * says so, so a missing family dog is not taken for a gap in the records.
 */
const TreePetsPopover: React.FC<TreePetsPopoverProps> = ({ target, x, y, above, onClose }) => {
  const [entries, setEntries] = useState<CompanionEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let current = true;
    setEntries(null);
    setError(null);
    const load = target.kind === 'person'
      ? animalsApi.forPerson(target.id).then((r) => r.own)
      : animalsApi.forFamily(target.id);
    load
      .then((list) => { if (current) setEntries(list); })
      .catch((err) => { if (current) setError(err instanceof Error ? err.message : 'Could not load pets'); });
    return () => { current = false; };
  }, [target.kind, target.id]);

  useEffect(() => {
    ref.current?.focus();
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  const heading = target.kind === 'person' ? `${target.title}'s pets` : `Household pets of ${target.title}`;
  const profile = target.kind === 'person' ? `/people/${target.id}` : `/families/${target.id}`;

  return (
    <div
      ref={ref}
      role="dialog"
      aria-label={heading}
      tabIndex={-1}
      className={`${styles.popover} ${above ? styles.above : ''}`}
      style={{ left: x, top: y }}
      onPointerDown={(event) => event.stopPropagation()}
    >
      <div className={styles.header}>
        <strong>{heading}</strong>
        <button type="button" className={styles.close} onClick={onClose} aria-label="Close">×</button>
      </div>
      {error && <p className={styles.error} role="alert">{error}</p>}
      {!error && entries === null && <p className={styles.muted}>Loading…</p>}
      {entries && entries.length === 0 && <p className={styles.muted}>No pets recorded.</p>}
      {entries && entries.length > 0 && (
        <ul className={styles.list}>
          {entries.map((entry) => {
            const others = entry.also_with
              .map((k) => [k.keeper_title, stintDates(k)].filter(Boolean).join(', '))
              .join('; ');
            return (
              <li key={entry.link.link_id} className={styles.row}>
                <span className={`${styles.icon} ${target.kind === 'household' ? styles.iconHousehold : ''}`}><PawIcon /></span>
                <span className={styles.text}>
                  <Link to={`/animals/${entry.animal.id}`} className={styles.name}>{entry.animal.title}</Link>
                  {describeAnimal(entry.animal) && <span className={styles.facts}>{describeAnimal(entry.animal)}</span>}
                  {others && <span className={styles.facts}>Also with {others}</span>}
                </span>
              </li>
            );
          })}
        </ul>
      )}
      <div className={styles.footer}>
        <span>{target.kind === 'person' ? "Household pets are on the couple's link" : 'Shown on everyone in this family'}</span>
        <Link to={profile}>{target.kind === 'person' ? 'Open profile' : 'Open family page'}</Link>
      </div>
    </div>
  );
};

export default TreePetsPopover;
