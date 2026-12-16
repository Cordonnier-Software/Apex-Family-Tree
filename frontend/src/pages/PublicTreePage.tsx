import { useEffect, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import PublicLayout from '@/components/PublicLayout/PublicLayout';
import { usePublicTree } from '@/hooks/usePublicTree';
import type { PublicFact, PublicSearchPage } from '@/types/publicTree';
import styles from './PublicTree.module.css';

const FILTERS = ['surname', 'given', 'born_from', 'born_to', 'place'] as const;
type Filter = (typeof FILTERS)[number];
type Filters = Record<Filter, string>;

const SURNAMES_SHOWN = 24;

function readFilters(params: URLSearchParams): Filters {
  return Object.fromEntries(FILTERS.map((key) => [key, params.get(key) ?? ''])) as Filters;
}

function FactCell({ label, fact }: { label: string; fact: PublicFact | null }) {
  return (
    <td data-label={label} className={fact ? undefined : styles.emptyCell}>
      {fact ? (
        <>
          <span>{fact.date ?? '—'}</span>
          {fact.place && <span className={styles.place}>{fact.place}</span>}
        </>
      ) : '—'}
    </td>
  );
}

function SurnameList() {
  const surnames = usePublicTree<{ data: { surname: string; count: number }[] }>('/surnames');
  const [all, setAll] = useState(false);
  const list = surnames.data?.data ?? [];
  if (list.length === 0) return null;
  return (
    <section className={styles.card}>
      <h2 className={styles.cardTitle}>Browse surnames</h2>
      <ul className={styles.surnames}>
        {(all ? list : list.slice(0, SURNAMES_SHOWN)).map(({ surname, count }) => (
          <li key={surname}>
            <Link to={`/public?${new URLSearchParams({ surname })}`}>{surname}</Link> {count}
          </li>
        ))}
      </ul>
      {!all && list.length > SURNAMES_SHOWN && (
        <button type="button" className={styles.textButton} onClick={() => setAll(true)}>
          Show all {list.length.toLocaleString()} surnames
        </button>
      )}
    </section>
  );
}

/** The public tree's front page: a search, and everyone it can show (#95). */
export default function PublicTreePage() {
  const [params, setParams] = useSearchParams();
  // The address holds the search, so a result page can be linked to and reloaded.
  const query = params.toString();
  const [form, setForm] = useState<Filters>(() => readFilters(params));
  useEffect(() => setForm(readFilters(new URLSearchParams(query))), [query]);

  const results = usePublicTree<PublicSearchPage>(`/people${query ? `?${query}` : ''}`);
  const searching = FILTERS.some((key) => params.get(key));

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const next = new URLSearchParams();
    for (const key of FILTERS) if (form[key].trim()) next.set(key, form[key].trim());
    setParams(next);
  };

  const pageLink = (page: number) => {
    const next = new URLSearchParams(params);
    if (page > 1) next.set('page', String(page));
    else next.delete('page');
    const text = next.toString();
    return text ? `/public?${text}` : '/public';
  };

  const field = (key: Filter, label: string, props: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
    <label className={styles.field}>
      {label}
      <input value={form[key]} onChange={(e) => setForm({ ...form, [key]: e.target.value })} {...props} />
    </label>
  );
  const year = { inputMode: 'numeric', pattern: '\\d{1,4}', maxLength: 4, title: 'A year, such as 1850' } as const;

  return (
    <PublicLayout aside={<SurnameList />}>
      {(info) => {
        const found = results.data;
        return (
          <>
            <h1 className={styles.title}>{info.title}</h1>
            <p className={styles.lead}>
              Births, marriages and deaths for {info.people.toLocaleString()}{' '}
              {info.people === 1 ? 'person' : 'people'}.
            </p>

            <form className={styles.search} onSubmit={submit} role="search" aria-label="Search the public tree">
              {field('surname', 'Surname')}
              {field('given', 'Given names')}
              {field('born_from', 'Born from', year)}
              {field('born_to', 'Born to', year)}
              {field('place', 'Place', { placeholder: 'Town, county or state' })}
              <button type="submit" className={styles.button}>Search</button>
            </form>

            {results.status === 'error' && <p className={styles.message} role="alert">{results.message}</p>}

            {found && (
              <section aria-busy={results.status === 'loading'}>
                <div className={styles.resultsHeader}>
                  <h2 role="status">
                    {found.total_count.toLocaleString()} {found.total_count === 1 ? 'person' : 'people'}
                    {searching ? ' found' : ''}
                  </h2>
                  {searching && <Link to="/public">Clear search</Link>}
                </div>

                {found.data.length === 0 ? (
                  <p className={styles.message}>
                    Nobody on the public tree matches that. Try fewer details, or another spelling.
                  </p>
                ) : (
                  <table className={styles.table}>
                    <thead>
                      <tr><th>Name</th><th>Born</th><th>Died</th><th>Spouse</th></tr>
                    </thead>
                    <tbody>
                      {found.data.map((person) => (
                        <tr key={person.id}>
                          <th scope="row"><Link to={`/public/people/${person.id}`}>{person.name}</Link></th>
                          <FactCell label="Born" fact={person.birth} />
                          <FactCell label="Died" fact={person.death} />
                          <td data-label="Spouse" className={person.spouses.length ? undefined : styles.emptyCell}>
                            {person.spouses.length === 0 ? '—' : person.spouses.map((spouse) => (
                              <span key={spouse.id}>{spouse.name}</span>
                            ))}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}

                {found.total_pages > 1 && (
                  <nav className={styles.pages} aria-label="Result pages">
                    {found.page > 1 && <Link to={pageLink(found.page - 1)} rel="prev">Previous</Link>}
                    <span>Page {found.page.toLocaleString()} of {found.total_pages.toLocaleString()}</span>
                    {found.page < found.total_pages && <Link to={pageLink(found.page + 1)} rel="next">Next</Link>}
                  </nav>
                )}
              </section>
            )}
          </>
        );
      }}
    </PublicLayout>
  );
}
