import React, { FormEvent, useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import AppShell from '@/components/AppShell/AppShell';
import Navbar from '@/components/Navbar/Navbar';
import Button from '@/components/Button/Button';
import Input from '@/components/Form/Input';
import ArchiveObjectLayout from '@/components/archive-object/ArchiveObjectLayout';
import archiveStyles from '@/components/archive-object/ArchiveDetailPage.module.css';
import PersonPicker from '@/components/entity-pickers/PersonPicker';
import FamilyPicker from '@/components/entity-pickers/FamilyPicker';
import ObjectPicker, { type ArchiveObjectResult } from '@/components/entity-pickers/ObjectPicker';
import { PawIcon } from '@/components/companions/CompanionRow';
import { usePermissions } from '@/hooks/usePermissions';
import { objectPath } from '@/utils/objectPath';
import { DATE_INPUT_HINT } from '@/utils/dateInput';
import {
  animalsApi,
  describeAnimal,
  keeperPath,
  SEX_LABELS,
  SPECIES_SUGGESTIONS,
  stintDates,
  type AnimalDetail,
  type AnimalSex,
  type ConnectedObject,
  type PrivacyLevel,
} from '@/components/companions/companions';
import formStyles from './ArtifactsPage.module.css';
import styles from './AnimalsPage.module.css';

type Tab = 'overview' | 'media' | 'stories' | 'connections';

const SOURCE_LABELS = {
  record: (name: string) => `From ${name}'s record`,
  keeper_link: () => 'From the keeper link',
  photo: () => "From the photo's date",
  story: () => "From the story's date",
};

function formFrom(animal: AnimalDetail) {
  return {
    title: animal.title,
    species: animal.species ?? '',
    breed: animal.breed ?? '',
    sex: (animal.sex ?? '') as AnimalSex | '',
    birth_date: animal.birth_date_text ?? '',
    death_date: animal.death_date_text ?? '',
    description: animal.description ?? '',
    privacy_level: animal.privacy_level,
  };
}

/** Years between two date texts, when both carry a year: "13". */
function yearsLived(animal: AnimalDetail): number | null {
  const year = (text: string | null) => (text?.match(/\d{4}/) ? Number(text.match(/\d{4}/)![0]) : null);
  const born = year(animal.birth_date_text);
  const died = year(animal.death_date_text);
  return born !== null && died !== null && died >= born ? died - born : null;
}

const ConnectedList: React.FC<{ items: ConnectedObject[]; empty: string }> = ({ items, empty }) => (
  items.length === 0 ? <p className={archiveStyles.muted}>{empty}</p> : (
    <div className={archiveStyles.linkList}>
      {items.map((item) => (
        <Link key={`${item.relationship_id}-${item.object_id}`} className={archiveStyles.linkItem} to={objectPath(item.object_type, item.object_id)}>
          <strong>{item.title}</strong>
          <span>{item.artifact_type_name ?? item.object_type}</span>
        </Link>
      ))}
    </div>
  )
);

/**
 * A pet's profile (#50): who it lived with and when, a timeline assembled from
 * dates already in the archive, and the photos, stories and papers about it.
 */
const AnimalDetailPage: React.FC = () => {
  const { id } = useParams();
  const navigate = useNavigate();
  const { canEdit, canDelete } = usePermissions();
  const [animal, setAnimal] = useState<AnimalDetail | null>(null);
  const [form, setForm] = useState<ReturnType<typeof formFrom> | null>(null);
  const [activeTab, setActiveTab] = useState<Tab>('overview');
  const [editMode, setEditMode] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [keeperKind, setKeeperKind] = useState<'person' | 'household'>('person');
  const [keeperId, setKeeperId] = useState<string | null>(null);
  const [keeperFrom, setKeeperFrom] = useState('');
  const [keeperTo, setKeeperTo] = useState('');
  const [toConnect, setToConnect] = useState<ArchiveObjectResult | null>(null);

  const load = useCallback(async () => {
    if (!id) return;
    setIsLoading(true);
    setError(null);
    try {
      const detail = await animalsApi.get(id);
      setAnimal(detail);
      setForm(formFrom(detail));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Pet not found');
    } finally {
      setIsLoading(false);
    }
  }, [id]);

  useEffect(() => { void load(); }, [load]);

  /* Each tab connects its own kind: a photo appears_in, a story describes,
     a paper documents. Clearing the picker on a tab change keeps a story
     picked on one tab from being connected as a photo on the next. */
  useEffect(() => { setToConnect(null); setActionError(null); }, [activeTab]);

  const run = async (action: () => Promise<unknown>) => {
    setActionError(null);
    try {
      await action();
      await load();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Something went wrong');
    }
  };

  const handleSave = (event: FormEvent) => {
    event.preventDefault();
    if (!id || !form) return;
    void run(async () => {
      await animalsApi.update(id, {
        title: form.title.trim(),
        species: form.species.trim() || null,
        breed: form.breed.trim() || null,
        sex: form.sex || null,
        birth_date: form.birth_date.trim() || null,
        death_date: form.death_date.trim() || null,
        description: form.description.trim() || null,
        privacy_level: form.privacy_level,
      });
      setEditMode(false);
    });
  };

  const handleDelete = async () => {
    if (!id || !window.confirm('Delete this pet? Its links to people and households are hidden with it.')) return;
    try {
      await animalsApi.remove(id);
      navigate('/animals');
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to delete');
    }
  };

  const handleAddKeeper = () => {
    if (!id || !keeperId) return;
    void run(async () => {
      await animalsApi.addKeeper(id, { keeper_id: keeperId, from: keeperFrom.trim() || null, to: keeperTo.trim() || null });
      setKeeperId(null);
      setKeeperFrom('');
      setKeeperTo('');
    });
  };

  const handleConnect = (code: 'appears_in' | 'describes' | 'documents') => {
    if (!id || !toConnect) return;
    void run(async () => {
      await animalsApi.connect(code, id, toConnect.id);
      setToConnect(null);
    });
  };

  if (isLoading && !animal) {
    return <AppShell navbar={<Navbar />} context="pets"><div className={archiveStyles.centered}>Loading pet…</div></AppShell>;
  }
  if (error || !animal || !form) {
    return <AppShell navbar={<Navbar />} context="pets"><div className={archiveStyles.errorBanner} role="alert">{error ?? 'Pet not found'}</div></AppShell>;
  }

  const photos = animal.connected_objects.filter((c) => c.relationship_type_code === 'appears_in');
  const stories = animal.connected_objects.filter((c) => c.relationship_type_code === 'describes');
  const papers = animal.connected_objects.filter((c) => c.relationship_type_code === 'documents');
  const years = yearsLived(animal);
  const connectedIds = animal.connected_objects.map((c) => c.object_id);

  return (
    <AppShell navbar={<Navbar />} context="pets">
      <div className={archiveStyles.page}>
        <div className={archiveStyles.pageInner}>
          {actionError && <div className={archiveStyles.errorBanner} role="alert">{actionError}</div>}
          <ArchiveObjectLayout
            breadcrumb={<><Link to="/animals">Pets</Link> / {animal.title}</>}
            title={animal.title}
            subtitle={describeAnimal(animal) || undefined}
            summary={animal.summary}
            avatar={<PawIcon />}
            headerAction={(canEdit || canDelete) ? (
              <div className={formStyles.actions}>
                {canEdit && <Button variant="secondary" onClick={() => setEditMode((v) => !v)}>{editMode ? 'Cancel' : 'Edit pet'}</Button>}
                {canDelete && <Button variant="danger" onClick={handleDelete}>Delete</Button>}
              </div>
            ) : undefined}
            stats={[
              { label: 'Keepers', value: animal.keepers.length },
              { label: 'Photos', value: photos.length },
              { label: 'Stories', value: stories.length },
              { label: 'Years', value: years ?? '–' },
            ]}
            tabs={[
              { id: 'overview', label: 'Overview' },
              { id: 'media', label: 'Media', count: photos.length },
              { id: 'stories', label: 'Stories', count: stories.length },
              { id: 'connections', label: 'Connections', count: animal.connected_objects.length },
            ]}
            activeTab={activeTab}
            onTabChange={(tab) => setActiveTab(tab as Tab)}
          >
            {activeTab === 'overview' && (
              <div className={archiveStyles.tabStack}>
                {editMode && (
                  <form className={formStyles.formCard} onSubmit={handleSave} aria-label="Edit pet">
                    <div className={formStyles.formGrid}>
                      <label className={formStyles.field}><span>Name</span><Input value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} required /></label>
                      <label className={formStyles.field}><span>Species</span><Input list="pet-species" value={form.species} onChange={(e) => setForm({ ...form, species: e.target.value })} /></label>
                      <datalist id="pet-species">{SPECIES_SUGGESTIONS.map((s) => <option key={s} value={s} />)}</datalist>
                      <label className={formStyles.field}><span>Breed</span><Input value={form.breed} onChange={(e) => setForm({ ...form, breed: e.target.value })} /></label>
                      <label className={formStyles.field}><span>Sex</span>
                        <select value={form.sex} onChange={(e) => setForm({ ...form, sex: e.target.value as AnimalSex | '' })}>
                          <option value="">Not recorded</option><option value="female">Female</option><option value="male">Male</option><option value="unknown">Unknown</option>
                        </select>
                      </label>
                      <label className={formStyles.field}><span>Born</span><Input value={form.birth_date} placeholder={DATE_INPUT_HINT} onChange={(e) => setForm({ ...form, birth_date: e.target.value })} /></label>
                      <label className={formStyles.field}><span>Died</span><Input value={form.death_date} placeholder={DATE_INPUT_HINT} onChange={(e) => setForm({ ...form, death_date: e.target.value })} /></label>
                      <label className={formStyles.field}><span>Privacy</span>
                        <select value={form.privacy_level} onChange={(e) => setForm({ ...form, privacy_level: e.target.value as PrivacyLevel })}>
                          <option value="family">Family</option><option value="private">Private</option><option value="restricted">Restricted</option><option value="public">Public</option>
                        </select>
                      </label>
                    </div>
                    <label className={formStyles.field}><span>Description</span><textarea rows={4} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} /></label>
                    <div className={formStyles.actions}><Button type="submit">Save Pet</Button></div>
                  </form>
                )}

                {animal.description && !editMode && (
                  <section className={archiveStyles.section}><p>{animal.description}</p></section>
                )}

                <section className={archiveStyles.section} aria-labelledby="lived-with-heading">
                  <div className={archiveStyles.sectionHeader}>
                    <h2 className={archiveStyles.sectionTitle} id="lived-with-heading">Lived with ({animal.keepers.length})</h2>
                  </div>
                  {animal.keepers.length === 0 ? <p className={archiveStyles.muted}>No keepers recorded yet.</p> : (
                    <ul className={styles.keeperList}>
                      {animal.keepers.map((keeper) => (
                        <li key={keeper.link_id} className={styles.keeperRow}>
                          <div className={styles.keeperText}>
                            <Link to={keeperPath(keeper)}>{keeper.keeper_title}</Link>
                            <span className={styles.keeperMeta}>
                              {keeper.keeper_type === 'household' ? 'Household' : 'Person'}
                              {keeper.label && ` · “${keeper.label}”`}
                            </span>
                          </div>
                          <span className={styles.keeperDates}>{stintDates(keeper) ?? 'Dates not recorded'}</span>
                          {canEdit && (
                            <Button variant="ghost" size="sm" aria-label={`Remove ${keeper.keeper_title} as keeper`}
                              onClick={() => { if (window.confirm(`Remove ${keeper.keeper_title} as a keeper?`)) void run(() => animalsApi.removeKeeper(animal.id, keeper.link_id)); }}>
                              Remove
                            </Button>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                  {canEdit && (
                    <div className={styles.addKeeper}>
                      <div>
                        <div className={styles.keeperKind} role="radiogroup" aria-label="Keeper is">
                          <label><input type="radio" checked={keeperKind === 'person'} onChange={() => { setKeeperKind('person'); setKeeperId(null); }} /> Person</label>
                          <label><input type="radio" checked={keeperKind === 'household'} onChange={() => { setKeeperKind('household'); setKeeperId(null); }} /> Household</label>
                        </div>
                        {keeperKind === 'person'
                          ? <PersonPicker key="person" label="Keeper" value={keeperId} onSelect={(p) => setKeeperId(p.id)} onClear={() => setKeeperId(null)} />
                          : <FamilyPicker key="family" label="Household" value={keeperId} onSelect={(f) => setKeeperId(f.id)} onClear={() => setKeeperId(null)} />}
                      </div>
                      <label className={formStyles.field}><span>From</span><Input value={keeperFrom} placeholder={DATE_INPUT_HINT} onChange={(e) => setKeeperFrom(e.target.value)} /></label>
                      <label className={formStyles.field}><span>To</span><Input value={keeperTo} placeholder={DATE_INPUT_HINT} onChange={(e) => setKeeperTo(e.target.value)} /></label>
                      <Button onClick={handleAddKeeper} disabled={!keeperId}>Add a keeper</Button>
                    </div>
                  )}
                </section>

                <section className={archiveStyles.section} aria-labelledby="pet-timeline-heading">
                  <div className={archiveStyles.sectionHeader}>
                    <h2 className={archiveStyles.sectionTitle} id="pet-timeline-heading">Timeline</h2>
                  </div>
                  <p className={archiveStyles.muted}>Built from dates already in the archive. Edit the source to change an entry.</p>
                  {animal.timeline.length === 0 ? <p className={archiveStyles.muted}>No dates recorded yet.</p> : (
                    <ol className={styles.timeline}>
                      {animal.timeline.map((entry, index) => (
                        <li key={`${entry.kind}-${entry.object_id ?? ''}-${index}`} className={styles.timelineRow}>
                          <span className={styles.timelineDate}>{entry.date_text}</span>
                          <span>
                            {entry.object_id && (entry.kind === 'photo' || entry.kind === 'story')
                              ? <Link to={objectPath(entry.object_type ?? '', entry.object_id)}>{entry.label}</Link>
                              : entry.label}
                          </span>
                          <span className={styles.timelineSource}>{SOURCE_LABELS[entry.source](animal.title)}</span>
                        </li>
                      ))}
                    </ol>
                  )}
                </section>

                <section className={archiveStyles.section} aria-labelledby="pet-details-heading">
                  <div className={archiveStyles.sectionHeader}>
                    <h2 className={archiveStyles.sectionTitle} id="pet-details-heading">Details</h2>
                  </div>
                  <div className={archiveStyles.infoGrid}>
                    <div className={archiveStyles.infoRow}><span>Species</span><strong>{animal.species || '–'}</strong></div>
                    <div className={archiveStyles.infoRow}><span>Breed</span><strong>{animal.breed || '–'}</strong></div>
                    <div className={archiveStyles.infoRow}><span>Sex</span><strong>{animal.sex ? SEX_LABELS[animal.sex] : '–'}</strong></div>
                    <div className={archiveStyles.infoRow}><span>Privacy</span><strong>{animal.privacy_level.charAt(0).toUpperCase() + animal.privacy_level.slice(1)}</strong></div>
                  </div>
                </section>
              </div>
            )}

            {activeTab === 'media' && (
              <section className={archiveStyles.section} aria-labelledby="pet-media-heading">
                <div className={archiveStyles.sectionHeader}><h2 className={archiveStyles.sectionTitle} id="pet-media-heading">Photos</h2></div>
                <ConnectedList items={photos} empty="No photos of this pet yet." />
                {canEdit && (
                  <div className={archiveStyles.connectBox}>
                    <ObjectPicker label="Photo or artifact" objectTypes={['artifact']} excludeIds={connectedIds} value={toConnect} onSelect={setToConnect} onClear={() => setToConnect(null)} />
                    <Button onClick={() => handleConnect('appears_in')} disabled={!toConnect}>Add photo</Button>
                  </div>
                )}
              </section>
            )}

            {activeTab === 'stories' && (
              <section className={archiveStyles.section} aria-labelledby="pet-stories-heading">
                <div className={archiveStyles.sectionHeader}><h2 className={archiveStyles.sectionTitle} id="pet-stories-heading">Stories</h2></div>
                <ConnectedList items={stories} empty="No stories about this pet yet. Vet visits, show wins and the like go in a story." />
                {canEdit && (
                  <div className={archiveStyles.connectBox}>
                    <ObjectPicker label="Story" objectTypes={['story']} excludeIds={connectedIds} value={toConnect} onSelect={setToConnect} onClear={() => setToConnect(null)} />
                    <Button onClick={() => handleConnect('describes')} disabled={!toConnect}>Connect story</Button>
                  </div>
                )}
              </section>
            )}

            {activeTab === 'connections' && (
              <div className={archiveStyles.tabStack}>
                <section className={archiveStyles.section} aria-labelledby="pet-papers-heading">
                  <div className={archiveStyles.sectionHeader}><h2 className={archiveStyles.sectionTitle} id="pet-papers-heading">Papers</h2></div>
                  <ConnectedList items={papers} empty="No registration papers or vet records connected." />
                  {canEdit && (
                    <div className={archiveStyles.connectBox}>
                      <ObjectPicker label="Document" objectTypes={['artifact']} excludeIds={connectedIds} value={toConnect} onSelect={setToConnect} onClear={() => setToConnect(null)} />
                      <Button onClick={() => handleConnect('documents')} disabled={!toConnect}>Connect paper</Button>
                    </div>
                  )}
                </section>
                <section className={archiveStyles.section} aria-labelledby="pet-all-heading">
                  <div className={archiveStyles.sectionHeader}><h2 className={archiveStyles.sectionTitle} id="pet-all-heading">Everything connected</h2></div>
                  <ConnectedList items={animal.connected_objects} empty="Nothing connected yet." />
                </section>
              </div>
            )}
          </ArchiveObjectLayout>
        </div>
      </div>
    </AppShell>
  );
};

export default AnimalDetailPage;
