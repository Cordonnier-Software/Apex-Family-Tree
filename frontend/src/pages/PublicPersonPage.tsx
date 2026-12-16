import { Link, useParams } from 'react-router-dom';
import PublicLayout from '@/components/PublicLayout/PublicLayout';
import { usePublicTree } from '@/hooks/usePublicTree';
import type { PublicPerson, PublicPersonSummary } from '@/types/publicTree';
import styles from './PublicTree.module.css';

const EVENT_LABELS: Record<string, string> = {
  birth: 'Birth',
  christening: 'Christening',
  baptism: 'Baptism',
  marriage: 'Marriage',
  divorce: 'Divorce',
  death: 'Death',
  burial: 'Burial',
  cremation: 'Cremation',
};

function PersonLink({ person }: { person: PublicPersonSummary }) {
  return (
    <>
      <Link to={`/public/people/${person.id}`}>{person.name}</Link>
      {person.lifespan && <span className={styles.lifespan}> {person.lifespan}</span>}
    </>
  );
}

function Couple({ people }: { people: PublicPersonSummary[] }) {
  return people.map((person, index) => (
    <span key={person.id}>{index > 0 && ' & '}<PersonLink person={person} /></span>
  ));
}

/** Parents, then this person with each spouse and their children, then siblings. */
function FamilyList({ person }: { person: PublicPerson }) {
  const [first, ...others] = person.parents;

  const self = (
    <li>
      <strong>{person.name}</strong>
      {person.lifespan && <span className={styles.lifespan}> {person.lifespan}</span>}
      {person.unions.length > 0 && (
        <ul>
          {person.unions.map((union, index) => (
            <li key={union.spouse?.id ?? `union-${index}`}>
              {union.spouse ? <>with <PersonLink person={union.spouse} /></> : 'Children'}
              {union.children.length > 0 && (
                <ul>
                  {union.children.map((child) => <li key={child.id}><PersonLink person={child} /></li>)}
                </ul>
              )}
            </li>
          ))}
        </ul>
      )}
    </li>
  );

  return (
    <div className={`${styles.card} ${styles.family}`}>
      {first && first.people.length > 0 && (
        <p><span className={styles.relation}>Parents</span><Couple people={first.people} /></p>
      )}
      <ul className={first?.people.length ? undefined : styles.rootList}>
        {self}
        {first?.siblings.map((sibling) => (
          <li key={sibling.id}><PersonLink person={sibling} /> <span className={styles.lifespan}>(sibling)</span></li>
        ))}
      </ul>
      {others.map((group, index) => (
        <div key={index}>
          {group.people.length > 0 && (
            <p><span className={styles.relation}>Also a child of</span><Couple people={group.people} /></p>
          )}
          {group.siblings.length > 0 && (
            <ul className={group.people.length ? undefined : styles.rootList}>
              {group.siblings.map((sibling) => (
                <li key={sibling.id}><PersonLink person={sibling} /> <span className={styles.lifespan}>(sibling)</span></li>
              ))}
            </ul>
          )}
        </div>
      ))}
    </div>
  );
}

function PersonBody({ person }: { person: PublicPerson }) {
  const hasFamily = person.parents.length > 0 || person.unions.length > 0;
  return (
    <>
      <nav className={styles.breadcrumb} aria-label="Breadcrumb">
        <Link to="/public">Search</Link>
        {person.surname && (
          <>
            {' › '}
            <Link to={`/public?${new URLSearchParams({ surname: person.surname })}`}>{person.surname}</Link>
          </>
        )}
        {' › '}
        <span aria-current="page">{person.name}</span>
      </nav>

      <h1 className={styles.title}>{person.name}</h1>
      {person.lifespan && <p className={styles.lead}>{person.lifespan}</p>}

      <h2 className={styles.sectionTitle}>Vital records</h2>
      {person.events.length === 0 ? (
        <p className={styles.message}>No dates are known for this person.</p>
      ) : (
        <table className={styles.table}>
          <thead><tr><th>Event</th><th>Date</th><th>Place</th></tr></thead>
          <tbody>
            {person.events.map((event, index) => (
              <tr key={index}>
                <th scope="row">{EVENT_LABELS[event.type] ?? event.type}</th>
                <td data-label="Date">{event.date ?? '—'}</td>
                <td data-label="Place" className={event.place || event.spouse ? undefined : styles.emptyCell}>
                  {event.spouse && (
                    <span>
                      {event.type === 'divorce' ? 'from ' : 'to '}
                      <Link to={`/public/people/${event.spouse.id}`}>{event.spouse.name}</Link>
                    </span>
                  )}
                  {event.place ? <span>{event.place}</span> : !event.spouse && '—'}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {hasFamily && (
        <>
          <h2 className={styles.sectionTitle}>Family tree</h2>
          <FamilyList person={person} />
        </>
      )}
    </>
  );
}

/** One person on the public tree: what is on record, and links to their family (#95). */
export default function PublicPersonPage() {
  const { id = '' } = useParams<{ id: string }>();
  const result = usePublicTree<PublicPerson>(`/people/${encodeURIComponent(id)}`);
  // The last person stays up while the next loads, but never under the wrong heading for long.
  const person = result.data;

  return (
    <PublicLayout pageTitle={person ? [person.name, person.lifespan && `(${person.lifespan})`].filter(Boolean).join(' ') : undefined}>
      {() => {
        if (person) return <div aria-busy={result.status === 'loading'}><PersonBody person={person} /></div>;
        if (result.status === 'missing') {
          return (
            <>
              <h1 className={styles.title}>Nobody here by that link</h1>
              <p className={styles.message}>
                This person is not on the public tree. <Link to="/public">Search the public tree</Link>
              </p>
            </>
          );
        }
        if (result.status === 'error') return <p className={styles.message} role="alert">{result.message}</p>;
        return <p className={styles.message}>Loading…</p>;
      }}
    </PublicLayout>
  );
}
