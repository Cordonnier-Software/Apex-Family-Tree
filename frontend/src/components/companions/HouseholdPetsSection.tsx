import React, { useCallback, useEffect, useState } from 'react';
import Button from '@/components/Button/Button';
import { usePermissions } from '@/hooks/usePermissions';
import { useModal } from '@/components/modals/useModal';
import archiveStyles from '@/components/archive-object/ArchiveDetailPage.module.css';
import CompanionRow, { AlsoWith } from './CompanionRow';
import { animalsApi, stintDates, type CompanionEntry } from './companions';
import styles from './Companions.module.css';

interface HouseholdPetsSectionProps {
  familyId: string;
  familyTitle: string;
}

/**
 * A household's pets, on the family page (#50). Linked once to the family
 * union, they show on every member's profile; nothing is hidden here, since
 * the household outlives any one member's birth date.
 */
const HouseholdPetsSection: React.FC<HouseholdPetsSectionProps> = ({ familyId, familyTitle }) => {
  const { canCreate } = usePermissions();
  const { openModal } = useModal();
  const [entries, setEntries] = useState<CompanionEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setError(null);
      setEntries(await animalsApi.forFamily(familyId));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load pets');
    }
  }, [familyId]);

  useEffect(() => { void load(); }, [load]);

  const handleAdd = async () => {
    const result = await openModal('AnimalEditor', {
      households: [{ family_id: familyId, family_title: familyTitle, member_role: 'partner' }],
    });
    if (result.action !== 'cancelled') await load();
  };

  return (
    <section className={archiveStyles.section} aria-labelledby={`household-pets-heading-${familyId}`}>
      <div className={archiveStyles.sectionHeader}>
        <h2 className={archiveStyles.sectionTitle} id={`household-pets-heading-${familyId}`}>
          Household pets{entries ? ` (${entries.length})` : ''}
        </h2>
        {canCreate && <Button size="sm" onClick={handleAdd}>Add pet</Button>}
      </div>
      {error && <p className={styles.error} role="alert">{error}</p>}
      {!entries && !error && <p className={styles.empty}>Loading pets…</p>}
      {entries && entries.length === 0 && (
        <p className={styles.empty}>No household pets recorded. A pet added here shows on every member&rsquo;s profile.</p>
      )}
      {entries && entries.length > 0 && (
        <ul className={styles.list}>
          {entries.map((entry) => (
            <CompanionRow
              key={entry.link.link_id}
              entry={entry}
              variant="household"
              badge="Household"
              context={<>
                {stintDates(entry.link) ? `With the household ${stintDates(entry.link)}` : 'Household pet'}
                <AlsoWith entry={entry} />
              </>}
            />
          ))}
        </ul>
      )}
    </section>
  );
};

export default HouseholdPetsSection;
