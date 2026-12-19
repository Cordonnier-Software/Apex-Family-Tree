import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import Button from '@/components/Button/Button';
import { usePermissions } from '@/hooks/usePermissions';
import { useModal } from '@/components/modals/useModal';
import archiveStyles from '@/components/archive-object/ArchiveDetailPage.module.css';
import CompanionRow, { AlsoWith } from './CompanionRow';
import { animalsApi, lifespan, stintDates, type CompanionEntry, type PersonCompanions } from './companions';
import styles from './Companions.module.css';

interface CompanionsSectionProps {
  personId: string;
  personName: string;
  /** Reports how many pets the section lists, for the page's stat row. */
  onCount?: (count: number) => void;
}

/**
 * A person's pets, on their profile (#50).
 *
 * Two groups, kept apart so a pet the parents got after the person moved out
 * never reads as the person's own: pets linked to the person directly, and
 * pets of each household they belong to. A household pet that died before
 * the person was born is set aside behind a "Show" link -- the family's dog
 * of the 1960s was never theirs.
 */
const CompanionsSection: React.FC<CompanionsSectionProps> = ({ personId, personName, onCount }) => {
  const { canCreate } = usePermissions();
  const { openModal } = useModal();
  const [data, setData] = useState<PersonCompanions | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showHidden, setShowHidden] = useState(false);

  const load = useCallback(async () => {
    try {
      setError(null);
      setData(await animalsApi.forPerson(personId));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load pets');
    }
  }, [personId]);

  useEffect(() => { void load(); }, [load]);

  const count = data
    ? data.own.length + data.households.reduce((n, h) => n + h.animals.length, 0)
    : 0;
  useEffect(() => { onCount?.(count); }, [count, onCount]);

  const handleAdd = async () => {
    const households = (data?.households ?? []).map(({ family_id, family_title, member_role }) => ({ family_id, family_title, member_role }));
    const result = await openModal('AnimalEditor', { person: { id: personId, name: personName }, households });
    if (result.action !== 'cancelled') await load();
  };

  const hidden = data?.households.flatMap((h) => h.hidden_before_birth) ?? [];

  const householdRow = (entry: CompanionEntry, familyTitle: string) => (
    <CompanionRow
      key={entry.link.link_id}
      entry={entry}
      variant="household"
      badge="Household"
      context={<>
        Household pet of {familyTitle}
        {stintDates(entry.link) && ` ${stintDates(entry.link)}`}
        <AlsoWith entry={entry} />
      </>}
    />
  );

  return (
    <section className={archiveStyles.section} aria-labelledby={`companions-heading-${personId}`}>
      <div className={archiveStyles.sectionHeader}>
        <h2 className={archiveStyles.sectionTitle} id={`companions-heading-${personId}`}>
          Pets{data ? ` (${count})` : ''}
        </h2>
        {canCreate && <Button size="sm" onClick={handleAdd}>Add pet</Button>}
      </div>

      {error && <p className={styles.error} role="alert">{error}</p>}
      {!data && !error && <p className={styles.empty}>Loading pets…</p>}

      {data && count === 0 && hidden.length === 0 && (
        <p className={styles.empty}>No pets recorded for {personName}.</p>
      )}

      {data && data.own.length > 0 && (
        <div className={styles.group}>
          <h3 className={`${styles.groupLabel} ${styles.groupLabelOwn}`}>
            Own pets<span className={styles.groupHint}>Linked directly to {personName}</span>
          </h3>
          <ul className={styles.list}>
            {data.own.map((entry) => (
              <CompanionRow
                key={entry.link.link_id}
                entry={entry}
                variant="own"
                badge="Own pet"
                context={<>
                  {stintDates(entry.link) ? `With ${personName} ${stintDates(entry.link)}` : `With ${personName}`}
                  <AlsoWith entry={entry} />
                </>}
              />
            ))}
          </ul>
        </div>
      )}

      {data?.households.map((household) => {
        const shown = showHidden ? [...household.animals, ...household.hidden_before_birth] : household.animals;
        if (shown.length === 0) return null;
        return (
          <div className={styles.group} key={household.family_id}>
            <h3 className={`${styles.groupLabel} ${styles.groupLabelHousehold}`}>
              {household.member_role === 'child' ? "Parents' household" : 'Household'}
              <Link to={`/families/${household.family_id}`}>{household.family_title}</Link>
            </h3>
            <ul className={styles.list}>{shown.map((entry) => householdRow(entry, household.family_title))}</ul>
          </div>
        );
      })}

      {hidden.length > 0 && (
        <p className={styles.hiddenNote}>
          <span>
            {showHidden
              ? `Including ${hidden.length} household pet${hidden.length === 1 ? '' : 's'} that died before ${personName} was born.`
              : `${hidden.length} earlier household pet${hidden.length === 1 ? '' : 's'} hidden: ${hidden
                .map((e) => `${e.animal.title}${lifespan(e.animal) ? ` (${lifespan(e.animal)})` : ''}`)
                .join(', ')} died before ${personName} was born.`}
          </span>
          <button type="button" className={styles.linkButton} onClick={() => setShowHidden((v) => !v)}>
            {showHidden ? 'Hide' : 'Show'}
          </button>
        </p>
      )}
    </section>
  );
};

export default CompanionsSection;
