import React, { FormEvent, useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import AppShell from '@/components/AppShell/AppShell';
import Navbar from '@/components/Navbar/Navbar';
import Button from '@/components/Button/Button';
import Input from '@/components/Form/Input';
import { usePermissions } from '@/hooks/usePermissions';
import { useSearchStore } from '@/stores/searchStore';
import { DATE_INPUT_HINT } from '@/utils/dateInput';
import { PawIcon } from '@/components/companions/CompanionRow';
import { animalsApi, describeAnimal, SPECIES_SUGGESTIONS, type AnimalRecord, type AnimalSex } from '@/components/companions/companions';
import styles from './ArtifactsPage.module.css';
import petStyles from './AnimalsPage.module.css';

const EMPTY_FORM = { title: '', species: '', breed: '', sex: '' as AnimalSex | '', birth_date: '', death_date: '' };

/**
 * Every pet in the archive (#50). A pet is usually added from a person's or a
 * family's page, where the dialog also asks whose it was; this page is for
 * finding one, and for recording a pet before its people are known.
 */
const AnimalsPage: React.FC = () => {
  const navigate = useNavigate();
  const { canCreate } = usePermissions();
  const globalQuery = useSearchStore((state) => state.globalQuery);
  const [animals, setAnimals] = useState<AnimalRecord[]>([]);
  const [form, setForm] = useState(EMPTY_FORM);
  const [showCreate, setShowCreate] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    try {
      setAnimals((await animalsApi.list(globalQuery)).data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load pets');
    } finally {
      setIsLoading(false);
    }
  }, [globalQuery]);

  useEffect(() => { void load(); }, [load]);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setIsSaving(true);
    setError(null);
    try {
      const created = await animalsApi.create({
        title: form.title.trim(),
        species: form.species.trim() || null,
        breed: form.breed.trim() || null,
        sex: form.sex || null,
        birth_date: form.birth_date.trim() || null,
        death_date: form.death_date.trim() || null,
      });
      setForm(EMPTY_FORM);
      navigate(`/animals/${created.id}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create pet');
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <AppShell navbar={<Navbar />} context="pets">
      <div className={styles.page}>
        <header className={styles.header}>
          <div>
            <p className={styles.eyebrow}>Apex Family Legacy</p>
            <h1>Pets</h1>
            <p className={styles.subtitle}>The animals the family lived with. Add one from a person&rsquo;s or family&rsquo;s page to say whose it was.</p>
          </div>
          {canCreate && <Button onClick={() => setShowCreate((value) => !value)}>{showCreate ? 'Cancel' : 'New Pet'}</Button>}
        </header>

        {showCreate && (
          <form className={styles.formCard} onSubmit={handleSubmit}>
            <div className={styles.formGrid}>
              <label className={styles.field}><span>Name</span><Input value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} required /></label>
              <label className={styles.field}><span>Species</span><Input list="pets-species" value={form.species} onChange={(e) => setForm({ ...form, species: e.target.value })} /></label>
              <datalist id="pets-species">{SPECIES_SUGGESTIONS.map((s) => <option key={s} value={s} />)}</datalist>
              <label className={styles.field}><span>Breed</span><Input value={form.breed} onChange={(e) => setForm({ ...form, breed: e.target.value })} /></label>
              <label className={styles.field}><span>Sex</span>
                <select value={form.sex} onChange={(e) => setForm({ ...form, sex: e.target.value as AnimalSex | '' })}>
                  <option value="">Not recorded</option><option value="female">Female</option><option value="male">Male</option><option value="unknown">Unknown</option>
                </select>
              </label>
              <label className={styles.field}><span>Born</span><Input value={form.birth_date} placeholder={DATE_INPUT_HINT} onChange={(e) => setForm({ ...form, birth_date: e.target.value })} /></label>
              <label className={styles.field}><span>Died</span><Input value={form.death_date} placeholder={DATE_INPUT_HINT} onChange={(e) => setForm({ ...form, death_date: e.target.value })} /></label>
            </div>
            <div className={styles.actions}><Button type="submit" loading={isSaving}>Create Pet</Button></div>
          </form>
        )}

        {error && <div className={styles.error} role="alert">{error}</div>}
        {isLoading ? <div className={styles.empty}>Loading pets...</div> : animals.length === 0 ? (
          <div className={styles.empty}>No pets yet. Open a person or a family and choose Add pet.</div>
        ) : (
          <div className={styles.grid}>
            {animals.map((animal) => (
              <Link key={animal.id} to={`/animals/${animal.id}`} className={styles.card}>
                <div className={`${styles.cardType} ${petStyles.cardType}`}><PawIcon className={petStyles.paw} />{animal.species || 'Pet'}</div>
                <h2>{animal.title}</h2>
                {describeAnimal(animal) && <p>{describeAnimal(animal)}</p>}
                <div className={styles.meta}>
                  <span>{animal.keeper_count === 0 ? 'No keepers yet' : `${animal.keeper_count} keeper${animal.keeper_count === 1 ? '' : 's'}`}</span>
                </div>
              </Link>
            ))}
          </div>
        )}
      </div>
    </AppShell>
  );
};

export default AnimalsPage;
