import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import Button from '@/components/Button/Button';
import { HelperText, Input, Label } from '@/components/Form';
import FormGroup from '@/components/Form/FormGroup';
import type { PublicTreeSettings as Settings, PublicTreeStats } from '@/types/publicTree';
import page from '@/pages/AdminSettingsPage.module.css';
import styles from './PublicTreeSettings.module.css';

interface Answer {
  settings: Settings;
  /** The configured site address, which search engines need. */
  site_url: string | null;
  stats: PublicTreeStats;
  error?: string;
}

const ENDPOINT = '/api/v1/admin/public-tree';

async function request(url: string, init?: RequestInit): Promise<Answer> {
  const res = await fetch(url, { credentials: 'include', ...init });
  const body = await res.json().catch(() => ({})) as Answer;
  if (!res.ok) throw new Error(body.error ?? 'The public tree settings could not be reached.');
  return body;
}

interface Props {
  /** Whether the instance takes account requests at all (Settings → Instance). */
  accountRequestsOpen: boolean;
  onError: (message: string) => void;
  onSuccess: (message: string) => void;
}

/** Settings → Public Tree (#95): the switch, the age limit, and who they publish. */
export default function PublicTreeSettings({ accountRequestsOpen, onError, onSuccess }: Props) {
  const [saved, setSaved] = useState<Settings | null>(null);
  const [form, setForm] = useState<Settings | null>(null);
  const [years, setYears] = useState('');
  const [stats, setStats] = useState<PublicTreeStats | null>(null);
  const [siteUrl, setSiteUrl] = useState<string | null>(null);
  const [yearsError, setYearsError] = useState('');
  const [saving, setSaving] = useState(false);

  const show = useCallback((answer: Answer) => {
    setSaved(answer.settings);
    setForm(answer.settings);
    setYears(String(answer.settings.years));
    setStats(answer.stats);
    setSiteUrl(answer.site_url);
    setYearsError('');
  }, []);

  useEffect(() => {
    request(ENDPOINT).then(show).catch((error: Error) => onError(error.message));
    // Once, on opening the tab: onError is a new function on every render of the page.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [show]);

  // Counts for a limit that is typed but not saved, once the typing pauses.
  const shownYears = stats ? String(stats.years) : '';
  useEffect(() => {
    if (!shownYears || years.trim() === shownYears) return;
    let current = true;
    const timer = window.setTimeout(() => {
      request(`${ENDPOINT}?years=${encodeURIComponent(years.trim())}`)
        .then((answer) => { if (current) { setStats(answer.stats); setYearsError(''); } })
        .catch((error: Error) => { if (current) setYearsError(error.message); });
    }, 400);
    return () => { current = false; window.clearTimeout(timer); };
  }, [years, shownYears]);

  if (!form || !saved || !stats) return <div className={page.loading}>Loading public tree settings…</div>;

  const save = async () => {
    setSaving(true);
    try {
      const answer = await request(ENDPOINT, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        // An empty or half-typed number is sent as it stands, so the server's own check answers it.
        body: JSON.stringify({ ...form, years: years.trim() || null }),
      });
      show(answer);
      onSuccess(answer.settings.enabled
        ? `Saved. The public tree is on, showing ${answer.stats.public.toLocaleString()} people.`
        : 'Saved. The public tree is off.');
    } catch (error) {
      onError(error instanceof Error ? error.message : 'Failed to save the public tree settings');
    } finally {
      setSaving(false);
    }
  };

  const toggle = (key: 'enabled' | 'login_link' | 'invite_requests' | 'search_engines', label: string, hint: string) => (
    <label className={styles.check}>
      <input type="checkbox" checked={form[key]} onChange={(e) => setForm({ ...form, [key]: e.target.checked })} />
      <span>
        <strong>{label}</strong>
        <span className={styles.hint}>{hint}</span>
      </span>
    </label>
  );

  const research = stats.no_dates + stats.no_death_record;
  const hidden: [string, number][] = [
    ['Living', stats.living],
    ['Private', stats.private],
    ['Only recent dates', stats.recent],
    ['No usable dates', stats.no_dates],
    ['No death on record', stats.no_death_record],
  ];

  return (
    <div className={page.section}>
      <h2 className={page.sectionTitle}>Public Tree</h2>
      <p className={page.sectionHint}>
        A read-only copy of the tree for people who are not signed in: names, and births, marriages,
        divorces, deaths and burials once they are old enough. Never living or private people, notes,
        sources, photos or stories.
      </p>

      <div className={page.fieldGroup}>
        {toggle('enabled', 'Public tree is on', 'Anyone who can reach this site can read it, without an account.')}

        <FormGroup>
          <Label htmlFor="public-tree-years">Show records more than this many years old</Label>
          <Input
            id="public-tree-years"
            className={styles.years}
            inputMode="numeric"
            value={years}
            error={!!yearsError}
            aria-describedby="public-tree-years-hint"
            onChange={(e) => setYears(e.target.value)}
          />
          <span id="public-tree-years-hint">
            <HelperText variant={yearsError ? 'error' : 'info'}>
              {yearsError || 'From 75 to 300. Each record is judged by itself: a birth in 1890 can show while a death in 1950 does not.'}
            </HelperText>
          </span>
        </FormGroup>

        <div className={styles.stats} role="status">
          <p>
            <strong>{stats.public.toLocaleString()}</strong> of {stats.total.toLocaleString()} people
            {' '}{form.enabled && saved.enabled && stats.years === saved.years ? 'are on the public tree' : 'would be on the public tree'}
          </p>
          <dl>
            {hidden.map(([label, count]) => (
              <div key={label}><dt>Hidden · {label}</dt><dd>{count.toLocaleString()}</dd></div>
            ))}
          </dl>
          {research > 0 && (
            <p className={styles.hint}>
              {research.toLocaleString()} {research === 1 ? 'person is' : 'people are'} hidden only because
              a date or a death record is missing. Run a scan in{' '}
              <Link to="/tools/tree-issues?type=public_tree_no_dates">Tree Issues</Link> to list them. If
              nothing can be found, set <em>Public tree</em> to <em>Show</em> when editing the person.
            </p>
          )}
        </div>

        <FormGroup>
          <Label htmlFor="public-tree-title">Title</Label>
          <Input
            id="public-tree-title"
            value={form.title}
            maxLength={100}
            placeholder="Uses the instance name"
            onChange={(e) => setForm({ ...form, title: e.target.value })}
          />
        </FormGroup>

        {toggle('login_link', 'Link to it from the sign-in page', 'Shown only while the public tree is on.')}
        {toggle('invite_requests', 'Invite visitors to request an account', accountRequestsOpen
          ? 'Requests wait in Admin → Users for your approval.'
          : 'Has no effect yet: account requests are closed. Open them on the Instance tab.')}
        {toggle('search_engines', 'Let search engines list it', siteUrl
          ? `Names on the public tree can then turn up in web searches, under ${siteUrl}. If you turn this off later, listings can take weeks to disappear.`
          : 'Needs the site address. Set it on the Email (SMTP) tab first.')}
      </div>

      <div className={page.saveRow}>
        <a className={styles.preview} href="/public" target="_blank" rel="noreferrer">
          {saved.enabled ? 'Open the public tree' : 'Preview as saved'}
        </a>
        <Button variant="primary" size="sm" onClick={() => void save()} loading={saving}>
          Save Public Tree Settings
        </Button>
      </div>
    </div>
  );
}
