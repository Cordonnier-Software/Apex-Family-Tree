import Database from 'better-sqlite3';
import cookieParser from 'cookie-parser';
import express from 'express';
import path from 'path';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Logger } from '../services/logger.js';

let db: Database.Database;
vi.mock('../db/connection.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../db/connection.js')>()),
  getDatabase: () => db,
}));

const { registerCustomFunctions } = await import('../db/connection.js');
const { runMigrations } = await import('../db/migrator.js');
const { generateAccessToken } = await import('../services/auth.js');
const { apiRouter } = await import('./api.js');
const { authRouter } = await import('./auth.js');
const { PersonRepository } = await import('../repositories/PersonRepository.js');
const { parseGedcomDate } = await import('../utils/gedcom-date.js');

const logger: Logger = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} };

/* Through the whole API router, because where this one is mounted is half of
   what makes it safe. */
const app = express();
app.use(express.json());
app.use(cookieParser());
app.use('/api/auth', authRouter);
app.use('/api', apiRouter);

const cookie = (role: 'admin' | 'editor' | 'viewer') =>
  `access_token=${generateAccessToken({ userId: 'u1', email: 'u@example.test', role })}`;

let address = 0;
const get = (url: string, as?: 'admin' | 'editor' | 'viewer') => {
  const req = request(app).get(`/api/v1${url}`).set('cf-connecting-ip', `198.51.100.${(address += 1) % 250}`);
  return as ? req.set('Cookie', cookie(as)) : req;
};
const put = (url: string, body: object, as: 'admin' | 'editor' = 'admin') =>
  request(app).put(`/api/v1${url}`).set('Cookie', cookie(as)).send(body);

interface PersonInput { surname?: string; living?: 0 | 1; private?: 0 | 1; override?: 0 | 1 }

function person(id: string, given: string, options: PersonInput = {}) {
  db.prepare(`
    INSERT INTO persons (id, sex, is_living, is_private, public_override, gedcom_id, notes)
    VALUES (?, 'U', ?, ?, ?, '@GEDCOM-SECRET@', 'NOTE-SECRET')
  `).run(id, options.living ?? 0, options.private ?? 0, options.override ?? 0);
  db.prepare("INSERT INTO names (id, person_id, name_type, given_name, surname, nickname, is_primary) VALUES (?, ?, 'birth', ?, ?, 'NICKNAME-SECRET', 1)")
    .run(`n-${id}`, id, given, options.surname ?? 'Hollis');
}

function event(subject: { person?: string; family?: string }, type: string, date: string | null, place: string | null = null) {
  const parsed = date ? parseGedcomDate(date) : null;
  db.prepare(`
    INSERT INTO events (person_id, family_id, event_type, event_date, event_date_qualifier, event_date_sort_key,
      event_place, plot, description, source_url)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'PLOT-SECRET', 'DESCRIPTION-SECRET', 'https://url-secret.example')
  `).run(subject.person ?? null, subject.family ?? null, type, date, parsed?.qualifier ?? null, parsed?.sortKey || null, place);
}

function family(id: string, spouse1: string | null, spouse2: string | null, children: string[] = []) {
  db.prepare('INSERT INTO families (id, spouse1_id, spouse2_id) VALUES (?, ?, ?)').run(id, spouse1, spouse2);
  children.forEach((child, index) =>
    db.prepare('INSERT INTO family_members (family_id, person_id, sort_order) VALUES (?, ?, ?)').run(id, child, index));
}

/**
 * Samuel & Anna -> Eliza (m. Thomas), Henry (1890-1950).
 * Henry m.1 Ruth, who is private; m.2 nobody recorded.
 * Henry & Ruth -> Grace, who is living.
 */
function seed() {
  person('samuel', 'Samuel');
  event({ person: 'samuel' }, 'birth', '1820', 'Chester, Pennsylvania');
  event({ person: 'samuel' }, 'death', '1889', 'Lancaster, Pennsylvania');
  person('anna', 'Anna', { surname: 'Vogel' });
  event({ person: 'anna' }, 'birth', '1826');
  event({ person: 'anna' }, 'death', '1901');
  person('eliza', 'Eliza Margaret');
  event({ person: 'eliza' }, 'birth', '14 MAR 1852', '12 Oak St, Lancaster, Pennsylvania');
  event({ person: 'eliza' }, 'death', '9 JAN 1921', 'Reading, Pennsylvania');
  event({ person: 'eliza' }, 'residence', '1880', 'RESIDENCE-SECRET');
  event({ person: 'eliza' }, 'medical', '1900', 'MEDICAL-SECRET');
  person('thomas', 'Thomas', { surname: 'Brandt' });
  event({ person: 'thomas' }, 'birth', '1848');
  event({ person: 'thomas' }, 'death', '1915');
  person('henry', 'Henry');
  event({ person: 'henry' }, 'birth', '4 FEB 1890', 'Reading, Pennsylvania');
  event({ person: 'henry' }, 'death', '2 MAY 1950', 'DEATHPLACE-SECRET');
  person('ruth', 'Ruth', { surname: 'Mercersecret', private: 1 });
  event({ person: 'ruth' }, 'birth', '1892');
  event({ person: 'ruth' }, 'death', '1919');
  person('grace', 'Gracesecret', { living: 1 });
  event({ person: 'grace' }, 'birth', '1915');

  family('f-parents', 'samuel', 'anna', ['henry', 'eliza']);
  event({ family: 'f-parents' }, 'marriage', '1850', 'Chester, Pennsylvania');
  family('f-eliza', 'thomas', 'eliza');
  event({ family: 'f-eliza' }, 'marriage', '18 OCT 1874', 'Reading, Pennsylvania');
  event({ family: 'f-eliza' }, 'divorce', '1930', 'DIVORCE-SECRET');
  family('f-ruth', 'henry', 'ruth', ['grace']);
  event({ family: 'f-ruth' }, 'marriage', '1914', 'WEDDING-SECRET');
  family('f-unnamed', 'henry', null);
  event({ family: 'f-unnamed' }, 'marriage', '1920', 'Omaha, Nebraska');
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-16T12:00:00Z') });
  db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  registerCustomFunctions(db);
  runMigrations(db, path.resolve(process.cwd(), 'src/migrations'), logger);
  db.prepare("INSERT INTO users (id, email, display_name, password_hash, role) VALUES ('u1', 'u@example.test', 'U', 'x', 'admin')").run();
  seed();
  await put('/admin/public-tree', { enabled: true });
});

describe('switching the public tree on', () => {
  const paths = ['/public', '/public/surnames', '/public/people', '/public/people/eliza'];

  it('is off on a new database', async () => {
    db.exec("DELETE FROM app_settings WHERE key LIKE 'public_tree_%'");
    for (const url of paths) {
      const res = await get(url);
      expect([url, res.status, res.body]).toEqual([url, 404, { error: 'Not found' }]);
    }
  });

  it('answers visitors only while it is on, but admins always', async () => {
    for (const url of paths) expect((await get(url)).status).toBe(200);
    await put('/admin/public-tree', { enabled: false });
    for (const url of paths) {
      expect((await get(url)).status).toBe(404);
      expect((await get(url, 'viewer')).status).toBe(404);
      expect((await get(url, 'admin')).status).toBe(200);
    }
  });

  it('opens nothing else in the API', async () => {
    for (const url of ['/people', '/people/eliza', '/public/../people', '/admin/public-tree', '/instance']) {
      expect([url, (await get(url)).status]).toEqual([url, 401]);
    }
    expect((await get('/public/events')).status).toBe(404);
  });

  it('is an admin setting, checked and audited', async () => {
    expect((await put('/admin/public-tree', { enabled: true }, 'editor')).status).toBe(403);
    for (const bad of [{ years: 0 }, { years: 74 }, { years: 99.5 }, { years: 'many' }, { enabled: 'true' }, { years: null },
      { login_link: 1 }, { invite_requests: 'no' }, { search_engines: 'yes' }, { title: 5 }, { title: 'x'.repeat(101) }]) {
      expect([bad, (await put('/admin/public-tree', bad)).status]).toEqual([bad, 400]);
    }
    // Nothing is written when any part is wrong.
    await put('/admin/public-tree', { enabled: false, years: 1 });
    expect((await get('/public')).status).toBe(200);

    expect((await put('/admin/settings', { settings: { public_tree_years: 1 } })).status).toBe(400);

    const audit = db.prepare("SELECT new_values FROM audit_log WHERE entity_type = 'setting'").all() as { new_values: string }[];
    expect(audit.some((row) => JSON.parse(row.new_values).enabled === true)).toBe(true);
  });

  it('falls back to 100 years if the stored number is unusable', async () => {
    for (const bad of ['1', '-5', '', 'abc', null]) {
      db.prepare("INSERT OR REPLACE INTO app_settings (key, value) VALUES ('public_tree_years', ?)").run(bad);
      expect((await get('/public')).body.years).toBe(100);
    }
  });
});

describe('a public person', () => {
  it('has exactly these fields', async () => {
    const res = await get('/public/people/eliza');
    const thomas = { id: 'thomas', name: 'Thomas Brandt', lifespan: '1848–1915' };
    expect(res.body).toEqual({
      id: 'eliza',
      name: 'Eliza Margaret Hollis',
      lifespan: '1852–1921',
      surname: 'Hollis',
      events: [
        { type: 'birth', date: '14 Mar 1852', place: 'Lancaster, Pennsylvania' },
        { type: 'marriage', date: '18 Oct 1874', place: 'Reading, Pennsylvania', spouse: thomas },
        { type: 'death', date: '9 Jan 1921', place: 'Reading, Pennsylvania' },
      ],
      parents: [{
        people: [
          { id: 'samuel', name: 'Samuel Hollis', lifespan: '1820–1889' },
          { id: 'anna', name: 'Anna Vogel', lifespan: '1826–1901' },
        ],
        siblings: [{ id: 'henry', name: 'Henry Hollis', lifespan: 'b. 1890' }],
      }],
      unions: [{ spouse: thomas, children: [] }],
    });
  });

  it('leaves out later events without saying so', async () => {
    const { body } = await get('/public/people/henry');
    expect(body.lifespan).toBe('b. 1890');
    expect(body.events).toEqual([
      { type: 'birth', date: '4 Feb 1890', place: 'Reading, Pennsylvania' },
      // To nobody recorded, which is not the same as to somebody hidden.
      { type: 'marriage', date: '1920', place: 'Omaha, Nebraska', spouse: null },
    ]);
  });

  it('shows no trace of a hidden spouse or child', async () => {
    const { body } = await get('/public/people/henry');
    expect(body.unions).toEqual([]);
  });

  it('drops a marriage recorded on the person alone if a spouse is hidden', async () => {
    event({ person: 'henry' }, 'marriage', '1914');
    event({ person: 'eliza' }, 'marriage', '1870');
    const marriages = async (id: string) =>
      (await get(`/public/people/${id}`)).body.events.filter((e: { type: string }) => e.type === 'marriage').length;
    expect(await marriages('henry')).toBe(1);
    expect(await marriages('eliza')).toBe(2);
  });

  it('gives hidden people and strangers the same answer', async () => {
    const stranger = await get('/public/people/nobody');
    for (const id of ['ruth', 'grace', '__proto__', 'constructor']) {
      const res = await get(`/public/people/${id}`);
      expect([id, res.status, res.body]).toEqual([id, stranger.status, stranger.body]);
    }
  });

  it('keeps every private word out of every response', async () => {
    const urls = ['/public', '/public/surnames', '/public/people?limit=100',
      ...['samuel', 'anna', 'eliza', 'thomas', 'henry'].map((id) => `/public/people/${id}`)];
    for (const url of urls) {
      const res = await get(url);
      expect(res.status).toBe(200);
      expect(JSON.stringify(res.body)).not.toMatch(/secret|ruth|grace|1950|1930|Oak St/i);
    }
  });

  it('hides a person or event marked private on its archive object', async () => {
    db.prepare("INSERT INTO archive_objects (id, object_type, title, privacy_level) VALUES ('samuel', 'person', 'x', 'restricted')").run();
    expect((await get('/public/people/samuel')).status).toBe(404);
    const { id } = db.prepare("SELECT id FROM events WHERE person_id = 'eliza' AND event_type = 'birth'").get() as { id: string };
    db.prepare("INSERT INTO archive_objects (id, object_type, title, privacy_level) VALUES (?, 'event', 'x', 'private')").run(id);
    expect((await get('/public/people/eliza')).body.lifespan).toBe('d. 1921');
  });
});

describe('searching', () => {
  const ids = async (query: string) =>
    (await get(`/public/people?${query}`)).body.data.map((row: { id: string }) => row.id);

  it('finds people by name, birth year and place, oldest first', async () => {
    expect(await ids('')).toEqual(['samuel', 'anna', 'thomas', 'eliza', 'henry']);
    expect(await ids('surname=hollis')).toEqual(['samuel', 'eliza', 'henry']);
    expect(await ids('given=marg')).toEqual(['eliza']);
    expect(await ids('surname=hollis&born_from=1850&born_to=1860')).toEqual(['eliza']);
    expect(await ids('place=chester')).toEqual(['samuel', 'anna']);
  });

  it('does not match on anything hidden', async () => {
    for (const query of ['given=ruth', 'given=grace', 'surname=mercersecret', 'surname=note-secret', 'given=nickname',
      'place=secret', 'place=oak', 'place=residence', 'given=%25', 'surname=*']) {
      expect([query, await ids(query)]).toEqual([query, []]);
    }
  });

  it('counts only public people', async () => {
    expect((await get('/public')).body).toEqual({
      title: 'Apex Family Tree', years: 100, people: 5, enabled: true, account_requests: false,
    });
    expect((await get('/public/surnames')).body.data).toEqual([
      { surname: 'Hollis', count: 3 }, { surname: 'Brandt', count: 1 }, { surname: 'Vogel', count: 1 },
    ]);
  });

  it('pages', async () => {
    const res = await get('/public/people?limit=2&page=2');
    expect(res.body).toMatchObject({ page: 2, total_pages: 3, total_count: 5 });
    expect(res.body.data.map((row: { id: string }) => row.id)).toEqual(['thomas', 'eliza']);
  });
});

describe('changes take effect at once', () => {
  it('when somebody is marked private or living', async () => {
    const people = new PersonRepository();
    expect((await get('/public/people/eliza')).status).toBe(200);
    people.update('eliza', { is_private: 1 });
    expect((await get('/public/people/eliza')).status).toBe(404);
    people.update('eliza', { is_private: 0, is_living: 1 });
    expect((await get('/public/people/eliza')).status).toBe(404);
  });

  it('when a date passes the limit', async () => {
    event({ person: 'samuel' }, 'burial', '20 DEC 1926');
    const burials = async () => (await get('/public/people/samuel')).body.events
      .filter((e: { type: string }) => e.type === 'burial').length;
    expect(await burials()).toBe(0);
    vi.setSystemTime(new Date('2026-12-21T12:00:00Z'));
    expect(await burials()).toBe(1);
  });
});

describe('the "Show on public tree" flag', () => {
  beforeEach(() => person('undated', 'Una'));

  it('publishes a person without dates, by name alone', async () => {
    expect((await get('/public/people/undated')).status).toBe(404);
    expect((await put('/people/undated', { public_override: true })).status).toBe(200);
    expect((await get('/public/people/undated')).body).toEqual({
      id: 'undated', name: 'Una Hollis', lifespan: null, surname: 'Hollis', events: [], parents: [], unions: [],
    });
    const audit = db.prepare("SELECT new_values FROM audit_log WHERE entity_id = 'undated'").get() as { new_values: string };
    expect(JSON.parse(audit.new_values)).toMatchObject({ public_override: 1 });
  });

  it('is an admin decision, though an editor may save the form around it', async () => {
    expect((await put('/people/undated', { public_override: true }, 'editor')).status).toBe(403);
    expect((await put('/people/undated', { public_override: 0, sex: 'F' }, 'editor')).status).toBe(200);
    expect((await get('/public/people/undated')).status).toBe(404);
  });
});

describe('what the pages are told', () => {
  const signIn = async () => (await request(app).get('/api/auth/registration')).body;

  it('links the sign-in page only while the tree is on and the link is wanted', async () => {
    expect(await signIn()).toEqual({ selfRegistration: false, publicTree: true });
    await put('/admin/public-tree', { login_link: false });
    expect((await signIn()).publicTree).toBe(false);
    await put('/admin/public-tree', { login_link: true, enabled: false });
    expect((await signIn()).publicTree).toBe(false);
  });

  it('invites account requests only when they are open', async () => {
    const invited = async () => (await get('/public')).body.account_requests;
    await put('/admin/settings', { settings: { allow_registration: true } });
    expect(await invited()).toBe(true);
    await put('/admin/public-tree', { invite_requests: false });
    expect(await invited()).toBe(false);
  });

  it('is headed by its own title, or the instance name', async () => {
    const title = async () => (await get('/public')).body.title;
    await put('/admin/public-tree', { title: '  The Hollis Family  ' });
    expect(await title()).toBe('The Hollis Family');
    await put('/admin/public-tree', { title: '' });
    expect(await title()).toBe('Apex Family Tree');
  });

  it('tells an admin looking early that it is off', async () => {
    await put('/admin/public-tree', { enabled: false });
    expect((await get('/public', 'admin')).body.enabled).toBe(false);
  });
});

describe('the admin summary', () => {
  it('says how many are hidden and why, and previews another limit without saving it', async () => {
    const now = await get('/admin/public-tree', 'admin');
    expect(now.body).toEqual({
      settings: { enabled: true, years: 100, title: '', login_link: true, invite_requests: true, search_engines: false },
      site_url: null,
      stats: { years: 100, total: 7, public: 5, living: 1, private: 1, recent: 0, no_dates: 0, no_death_record: 0 },
    });
    const preview = await get('/admin/public-tree?years=150', 'admin');
    expect(preview.body.stats).toMatchObject({ years: 150, public: 4, recent: 1 });
    expect((await get('/public')).body.years).toBe(100);
    expect((await get('/admin/public-tree?years=5', 'admin')).status).toBe(400);
  });
});
