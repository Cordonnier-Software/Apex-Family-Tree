import React from 'react';
import { Link } from 'react-router-dom';
import { describeAnimal, keeperPath, stintDates, type CompanionEntry } from './companions';
import styles from './Companions.module.css';

/** A paw print: the one icon that says "pet" without depending on species. */
export const PawIcon: React.FC<{ className?: string }> = ({ className }) => (
  <svg className={className} viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false">
    <ellipse cx="6" cy="9" rx="2.2" ry="2.8" fill="currentColor" />
    <ellipse cx="10" cy="5.5" rx="2.2" ry="2.8" fill="currentColor" />
    <ellipse cx="14" cy="5.5" rx="2.2" ry="2.8" fill="currentColor" />
    <ellipse cx="18" cy="9" rx="2.2" ry="2.8" fill="currentColor" />
    <path d="M12 11c-3.2 0-6 3.6-6 6.3 0 1.8 1.4 2.7 3 2.7 1.2 0 2-.6 3-.6s1.8.6 3 .6c1.6 0 3-.9 3-2.7C18 14.6 15.2 11 12 11z" fill="currentColor" />
  </svg>
);

interface CompanionRowProps {
  entry: CompanionEntry;
  /** 'own' for the person's own pet, 'household' for a family's. Colour and
      the badge's words both carry it, so it never depends on colour alone. */
  variant: 'own' | 'household';
  /** Text for the line under the name, e.g. "With Sam Jun 2011 – Aug 2022". */
  context: React.ReactNode;
  badge: string;
}

const CompanionRow: React.FC<CompanionRowProps> = ({ entry, variant, context, badge }) => (
  <li className={styles.row}>
    <span className={`${styles.icon} ${variant === 'own' ? styles.iconOwn : styles.iconHousehold}`}>
      <PawIcon />
    </span>
    <div className={styles.rowText}>
      <Link to={`/animals/${entry.animal.id}`} className={styles.name}>{entry.animal.title}</Link>
      {describeAnimal(entry.animal) && <span className={styles.facts}>{describeAnimal(entry.animal)}</span>}
      <span className={styles.context}>{context}</span>
    </div>
    <span className={`${styles.badge} ${variant === 'own' ? styles.badgeOwn : styles.badgeHousehold}`}>{badge}</span>
  </li>
);

/** "then with Emma Carter 2022 – 2024; also the Carter household", for a pet with other keepers. */
export function AlsoWith({ entry }: { entry: CompanionEntry }) {
  if (entry.also_with.length === 0) return null;
  return (
    <>
      {' · also with '}
      {entry.also_with.map((keeper, index) => (
        <React.Fragment key={keeper.link_id}>
          {index > 0 && ', '}
          <Link to={keeperPath(keeper)}>{keeper.keeper_title}</Link>
          {stintDates(keeper) && ` ${stintDates(keeper)}`}
        </React.Fragment>
      ))}
    </>
  );
}

export default CompanionRow;
