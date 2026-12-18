import React, { useId, useState } from 'react';
import Button from '@/components/Button/Button';
import { Label, Input } from '@/components/Form';
import FormGroup from '@/components/Form/FormGroup';
import ObjectPicker, { type ArchiveObjectResult } from '@/components/entity-pickers/ObjectPicker';
import type { ModalEditorProps, ModalResult } from '@/components/modals/modalTypes';
import { DATE_INPUT_HINT } from '@/utils/dateInput';
import editorStyles from '@/components/entity-editors/FamilyEditor.module.css';
import { animalsApi, SPECIES_SUGGESTIONS, type AnimalSex, type HouseholdOption } from './companions';
import styles from './AnimalEditor.module.css';

interface AnimalEditorProps extends ModalEditorProps {
  /** The person whose page the dialog was opened from, if any. */
  person?: { id: string; name: string };
  /** Households the pet could belong to: the person's, or the one family. */
  households: HouseholdOption[];
}

type Keeper = { kind: 'person'; id: string } | { kind: 'household'; id: string };

/**
 * Add a pet (#50): create one, or link an existing one, and say whose it was.
 *
 * "Whose pet was this?" is the one question the data model turns on. A pet
 * linked to the person shows on their profile only; a pet linked to a
 * household shows on everyone in that family. Linking to the person is the
 * default because it is the safe answer: a person link can be swapped for a
 * household link later without losing anything. The dialog never creates a
 * one-person family to hold a pet -- the tree would draw it as a union with
 * an unknown spouse, and GEDCOM would export it.
 */
const AnimalEditor: React.FC<AnimalEditorProps> = ({ person, households, onClose }) => {
  const idBase = useId();
  const [tab, setTab] = useState<'create' | 'link'>('create');
  const [name, setName] = useState('');
  const [species, setSpecies] = useState('');
  const [breed, setBreed] = useState('');
  const [sex, setSex] = useState<AnimalSex | ''>('');
  const [born, setBorn] = useState('');
  const [died, setDied] = useState('');
  const [existing, setExisting] = useState<ArchiveObjectResult | null>(null);
  const [keeper, setKeeper] = useState<Keeper>(
    person ? { kind: 'person', id: person.id } : { kind: 'household', id: households[0]?.family_id ?? '' },
  );
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  /* Set once the pet itself is saved, so a failed link can be retried
     without creating the pet a second time. */
  const [createdId, setCreatedId] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState('');

  const household = keeper.kind === 'household' ? households.find((h) => h.family_id === keeper.id) : undefined;
  const hasOwnHousehold = households.some((h) => h.member_role === 'partner');
  const datesWith = keeper.kind === 'person' ? person?.name : 'the household';
  const appearsOn = keeper.kind === 'person'
    ? `${person?.name}. Linking a second person later adds their own dates.`
    : `everyone in ${household?.family_title ?? 'that family'}, and on the family page.`;

  const canSubmit = keeper.id !== '' && (tab === 'create' ? name.trim() !== '' : existing !== null);

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!canSubmit) return;
    setError('');
    setIsSaving(true);
    let petExists = tab === 'link' || createdId !== null;
    try {
      let animalId = tab === 'link' ? existing!.id : createdId;
      if (!animalId) {
        const created = await animalsApi.create({
          title: name.trim(),
          species: species.trim() || null,
          breed: breed.trim() || null,
          sex: sex || null,
          birth_date: born.trim() || null,
          death_date: died.trim() || null,
        });
        animalId = created.id;
        setCreatedId(created.id);
        petExists = true;
      }
      const link = await animalsApi.addKeeper(animalId, {
        keeper_id: keeper.id,
        from: from.trim() || null,
        to: to.trim() || null,
      });
      const result: ModalResult<typeof link> = { action: 'created', entityType: 'animal', entity: link };
      onClose(result as ModalResult<unknown>);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to save';
      setError(tab === 'create' && petExists ? `The pet was saved, but linking it failed: ${message}` : message);
    } finally {
      setIsSaving(false);
    }
  };

  const id = (field: string) => `${idBase}-${field}`;

  return (
    <div role="dialog" aria-modal="true" aria-labelledby={id('title')} className={`${editorStyles.overlay} ${styles.dialog}`}>
      <div className={editorStyles.header}>
        <div>
          <h2 id={id('title')} className={editorStyles.title}>Add a pet</h2>
          <p className={styles.from}>
            {person ? `From ${person.name}'s profile` : `For ${households[0]?.family_title ?? 'this household'}`}
          </p>
        </div>
        <button type="button" className={editorStyles.closeBtn} aria-label="Close" onClick={() => onClose({ action: 'cancelled' })}>×</button>
      </div>

      <div className={styles.tabs} role="tablist" aria-label="Add a pet">
        {(['create', 'link'] as const).map((value) => (
          <button
            key={value}
            type="button"
            role="tab"
            aria-selected={tab === value}
            className={`${styles.tab} ${tab === value ? styles.tabActive : ''}`}
            onClick={() => { setTab(value); setError(''); }}
            disabled={createdId !== null}
          >
            {value === 'create' ? 'Create new' : 'Link an existing pet'}
          </button>
        ))}
      </div>

      <form className={editorStyles.form} onSubmit={handleSubmit}>
        {tab === 'create' ? (
          <>
            <div className={editorStyles.row}>
              <FormGroup>
                <Label htmlFor={id('name')}>Name</Label>
                <Input id={id('name')} value={name} onChange={(e) => setName(e.target.value)} required disabled={createdId !== null} />
              </FormGroup>
              <FormGroup>
                <Label htmlFor={id('species')}>Species</Label>
                <Input id={id('species')} list={id('species-list')} value={species} onChange={(e) => setSpecies(e.target.value)} disabled={createdId !== null} />
                <datalist id={id('species-list')}>{SPECIES_SUGGESTIONS.map((s) => <option key={s} value={s} />)}</datalist>
              </FormGroup>
            </div>
            <div className={editorStyles.row}>
              <FormGroup>
                <Label htmlFor={id('breed')}>Breed</Label>
                <Input id={id('breed')} value={breed} onChange={(e) => setBreed(e.target.value)} disabled={createdId !== null} />
              </FormGroup>
              <FormGroup>
                <Label htmlFor={id('sex')}>Sex</Label>
                <select id={id('sex')} className={styles.select} value={sex} onChange={(e) => setSex(e.target.value as AnimalSex | '')} disabled={createdId !== null}>
                  <option value="">Not recorded</option>
                  <option value="female">Female</option>
                  <option value="male">Male</option>
                  <option value="unknown">Unknown</option>
                </select>
              </FormGroup>
            </div>
            <div className={editorStyles.row}>
              <FormGroup>
                <Label htmlFor={id('born')}>Born</Label>
                <Input id={id('born')} value={born} onChange={(e) => setBorn(e.target.value)} placeholder={DATE_INPUT_HINT} disabled={createdId !== null} />
              </FormGroup>
              <FormGroup>
                <Label htmlFor={id('died')}>Died</Label>
                <Input id={id('died')} value={died} onChange={(e) => setDied(e.target.value)} placeholder={DATE_INPUT_HINT} disabled={createdId !== null} />
              </FormGroup>
            </div>
          </>
        ) : (
          <ObjectPicker label="Pet" objectTypes={['animal']} value={existing} onSelect={setExisting} onClear={() => setExisting(null)} />
        )}

        <fieldset className={styles.whose}>
          <legend className={styles.legend}>Whose pet was this?</legend>
          {person && (
            <label className={`${styles.choice} ${keeper.kind === 'person' ? styles.choiceActive : ''}`}>
              <input type="radio" name={id('keeper')} checked={keeper.kind === 'person'} onChange={() => setKeeper({ kind: 'person', id: person.id })} />
              <span>
                <strong>Just {person.name}</strong>
                <span className={styles.choiceHint}>{person.name}&rsquo;s own pet. Shows on their profile only.</span>
              </span>
            </label>
          )}
          {households.map((h) => (
            <label key={h.family_id} className={`${styles.choice} ${keeper.kind === 'household' && keeper.id === h.family_id ? styles.choiceActive : ''}`}>
              <input type="radio" name={id('keeper')} checked={keeper.kind === 'household' && keeper.id === h.family_id} onChange={() => setKeeper({ kind: 'household', id: h.family_id })} />
              <span>
                <strong>{person && h.member_role === 'child' ? "Parents' household" : 'Household'}</strong>
                <span className={styles.choiceHint}>{h.family_title}. Shows on everyone in that family, and on the family page.</span>
              </span>
            </label>
          ))}
          {person && !hasOwnHousehold && (
            <p className={styles.note}>
              {person.name} isn&rsquo;t a partner in any family, so there&rsquo;s no household of their own to pick. If a marriage is added later, it will show up here.
            </p>
          )}
        </fieldset>

        <p className={editorStyles.sectionTitle}>Dates with {datesWith} <span className={styles.optional}>optional</span></p>
        <div className={editorStyles.row}>
          <FormGroup>
            <Label htmlFor={id('from')}>From</Label>
            <Input id={id('from')} value={from} onChange={(e) => setFrom(e.target.value)} placeholder={DATE_INPUT_HINT} />
          </FormGroup>
          <FormGroup>
            <Label htmlFor={id('to')}>To</Label>
            <Input id={id('to')} value={to} onChange={(e) => setTo(e.target.value)} placeholder={DATE_INPUT_HINT} />
          </FormGroup>
        </div>

        <p className={styles.appears}><strong>Will appear on:</strong> {appearsOn}</p>

        {error && <p role="alert" className={editorStyles.error}>{error}</p>}

        <div className={editorStyles.actions}>
          <Button type="button" variant="ghost" onClick={() => onClose(createdId ? { action: 'created', entityType: 'animal', entity: { id: createdId } } : { action: 'cancelled' })}>
            Cancel
          </Button>
          <Button type="submit" loading={isSaving} disabled={!canSubmit}>{createdId ? 'Retry link' : 'Add pet'}</Button>
        </div>
      </form>
    </div>
  );
};

export default AnimalEditor;
