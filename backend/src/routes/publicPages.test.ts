import Database from 'better-sqlite3';
import cookieParser from 'cookie-parser';
import express from 'express';
import fs from 'fs';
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
const { updatePublicTreeSettings } = await import('../services/publicTree/settings.js');
const { SettingsRepository } = await import('../repositories/SettingsRepository.js');
const { parseGedcomDate } = await import('../utils/gedcom-date.js');
const { createPublicPagesRouter } = await import('./publicPages.js');

const logger: Logger = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} };

// The real one, so that a change to it that breaks filling it in fails here.
const template = fs.readFileSync(path.resolve(process.cwd(), '../frontend/index.html'), 'utf8');

const app = express();
app.use(cookieParser());
app.use(createPublicPagesRouter(() => template));
app.use((_req, res) => { res.status(418).send('fell through'); });

const SITE = 'https://tree.example.test';
let address = 0;
const get = (url: string) =>
  request(app).get(url).set('cf-connecting-ip', `198.51.100.${(address += 1) % 250}`);
const setSite = (value: string | null) => new SettingsRepository().setSetting('site_url', value, 'string');
const openToSearchEngines = () => {
  setSite(SITE);
  updatePublicTreeSettings({ search_engines: true });
};
const canonical = (text: string) => /<link rel="canonical" href="([^"]*)"/.exec(text)?.[1];

function person(id: string, given: string, surname: string, flags: { living?: 1; private?: 1 } = {}) {
  db.prepare("INSERT INTO persons (id, sex, is_living, is_private, notes) VALUES (?, 'U', ?, ?, 'NOTE-SECRET')")
    .run(id, flags.living ?? 0, flags.private ?? 0);
  db.prepare("INSERT INTO names (id, person_id, name_type, given_name, surname, is_primary) VALUES (?, ?, 'birth', ?, ?, 1)")
    .run(`n-${id}`, id, given, surname);
}

function event(subject: { person?: string; family?: string }, type: string, date: string, place: string | null = null) {
  const parsed = parseGedcomDate(date);
  db.prepare(`
    INSERT INTO events (person_id, family_id, event_type, event_date, event_date_qualifier, event_date_sort_key, event_place)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(subject.person ?? null, subject.family ?? null, type, date, parsed?.qualifier ?? null, parsed?.sortKey || null, place);
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-16T12:00:00Z') });
  db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  registerCustomFunctions(db);
  runMigrations(db, path.resolve(process.cwd(), 'src/migrations'), logger);

  person('eliza', 'Eliza', 'Hollis');
  event({ person: 'eliza' }, 'birth', '14 MAR 1852', 'Lancaster, Pennsylvania');
  event({ person: 'eliza' }, 'death', '9 JAN 1921');
  person('thomas', 'Thomas', 'Brandt');
  event({ person: 'thomas' }, 'birth', '1848');
  person('henry', 'Henry', 'Hollis');
  event({ person: 'henry' }, 'birth', '1890');
  event({ person: 'henry' }, 'death', '1950', 'DEATHPLACE-SECRET');
  person('grace', 'Gracesecret', 'Hollis', { living: 1 });
  event({ person: 'grace' }, 'birth', '1915');
  person('ruth', 'Ruthsecret', 'Hollis', { private: 1 });
  event({ person: 'ruth' }, 'birth', '1850');
  db.prepare("INSERT INTO families (id, spouse1_id, spouse2_id) VALUES ('f1', 'thomas', 'eliza')").run();
  event({ family: 'f1' }, 'marriage', '1874', 'Reading, Pennsylvania');
  for (const child of ['henry', 'grace', 'ruth']) {
    db.prepare("INSERT INTO family_members (family_id, person_id) VALUES ('f1', ?)").run(child);
  }
  updatePublicTreeSettings({ enabled: true, title: 'The Hollis Family' });
});

describe('a filled-in person page', () => {
  it('has their title, records and family links, and still starts the app', async () => {
    const res = await get('/public/people/eliza');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/html/);
    expect(res.headers['cache-control']).toContain('no-store');
    expect(res.text).toContain('<title>Eliza Hollis (1852–1921) · The Hollis Family</title>');
    expect(res.text).toMatch(/name="description" content="Eliza Hollis \(1852–1921\)\. Born .*1852 in Lancaster, Pennsylvania\. Married Thomas Brandt 1874 in Reading, Pennsylvania\. Died .*1921\."/);
    expect(res.text).toContain('<a href="/public/people/thomas">Thomas Brandt</a> (b. 1848)');
    expect(res.text).toContain('<a href="/public/people/henry">Henry Hollis</a> (b. 1890)');
    expect(res.text).toContain('<div id="root"><div data-prefilled>');
    expect(res.text).toContain('src="/src/main.tsx"');
    expect(res.text.match(/<title>/g)).toHaveLength(1);
  });

  it('says nothing about hidden people and records', async () => {
    openToSearchEngines();
    for (const url of ['/public', '/public/people/eliza', '/public/people/henry', '/public/people/thomas', '/sitemap.xml']) {
      expect((await get(url)).text).not.toMatch(/secret|grace|ruth|1950|1915/i);
    }
  });

  it('gives a hidden person, a wrong link and a tree that is off the same answer', async () => {
    const answer = async (url: string) => {
      const res = await get(url);
      return [res.status, res.headers['x-robots-tag'], res.text];
    };
    const missing = [404, 'noindex', template];
    for (const id of ['grace', 'ruth', 'nobody']) expect(await answer(`/public/people/${id}`)).toEqual(missing);
    updatePublicTreeSettings({ enabled: false });
    for (const url of ['/public', '/public/people/eliza']) expect(await answer(url)).toEqual(missing);
  });

  it('opens an unfilled preview for an admin while it is off', async () => {
    updatePublicTreeSettings({ enabled: false });
    const token = generateAccessToken({ userId: 'u1', email: 'u@example.test', role: 'admin' });
    const res = await get('/public/people/eliza').set('Cookie', `access_token=${token}`);
    expect([res.status, res.headers['x-robots-tag'], res.text]).toEqual([200, 'noindex', template]);
  });

  it('escapes what people typed', async () => {
    const nasty = `</title><script>alert("1")</script> $& $\` '"`;
    db.prepare("UPDATE names SET given_name = ? WHERE person_id = 'eliza'").run(nasty);
    db.prepare("UPDATE events SET event_place = ? WHERE person_id = 'eliza'").run(nasty);
    updatePublicTreeSettings({ title: nasty });
    for (const url of ['/public', '/public/people/eliza', '/public/people/thomas']) {
      const { text } = await get(url);
      expect(text).not.toContain('<script>alert');
      expect(text).toContain('&lt;script&gt;alert(&quot;1&quot;)');
      expect(text).toContain('$&amp; $`');
      expect(text.match(/<title>/g)).toHaveLength(1);
      expect(text.match(/<\/title>/g)).toHaveLength(1);
    }
  });
});

describe('the filled-in search page', () => {
  it('lists people and surnames', async () => {
    const { text } = await get('/public');
    expect(text).toContain('<title>The Hollis Family</title>');
    expect(text).toContain('<a href="/public/people/eliza">Eliza Hollis</a> (1852–1921)');
    expect(text).toContain('<a href="/public?surname=Hollis">Hollis</a> 2');
    expect(text).toContain('for 3 people');
  });

  it('follows the search and its pages', async () => {
    for (let i = 0; i < 30; i += 1) {
      person(`v${i}`, 'Anna', 'Vogel');
      event({ person: `v${i}` }, 'birth', '1800');
    }
    openToSearchEngines();
    const first = await get('/public?surname=Vogel');
    expect(first.text).toContain('<a href="/public?surname=Vogel&amp;page=2" rel="next">');
    expect(first.text).not.toContain('>Eliza Hollis</a>');
    expect((await get('/public?surname=Vogel&page=2')).text).toContain('<a href="/public?surname=Vogel" rel="prev">');
    // The plain list is crawlable page by page, under its own address.
    const second = await get('/public?page=2&utm_source=mail');
    expect(second.headers['x-robots-tag']).toBeUndefined();
    expect(canonical(second.text)).toBe(`${SITE}/public?page=2`);
    expect((await get('/public?page=99')).headers['x-robots-tag']).toBe('noindex');
    expect(first.headers['x-robots-tag']).toBe('noindex');
    expect(canonical(first.text)).toBeUndefined();
  });
});

describe('search engines', () => {
  it('are kept out until an admin lets them in', async () => {
    setSite(SITE);
    const res = await get('/public/people/eliza');
    expect(res.headers['x-robots-tag']).toBe('noindex');
    expect(canonical(res.text)).toBeUndefined();
    expect((await get('/sitemap.xml')).status).toBe(404);
    const robots = await get('/robots.txt');
    expect(robots.headers['content-type']).toMatch(/text\/plain/);
    // Blocking the fetch would hide the noindex from them.
    expect(robots.text).toMatch(/^Disallow:$/m);
    expect(robots.text).not.toContain('Sitemap');
  });

  it('get a sitemap and one address per page once they are', async () => {
    openToSearchEngines();
    const res = await get('/public/people/eliza').set('Host', 'attacker.example');
    expect(res.headers['x-robots-tag']).toBeUndefined();
    expect(canonical(res.text)).toBe(`${SITE}/public/people/eliza`);
    expect((await get('/robots.txt')).text).toContain(`Sitemap: ${SITE}/sitemap.xml`);
    const map = await get('/sitemap.xml');
    expect(map.headers['content-type']).toMatch(/xml/);
    expect([...map.text.matchAll(/<loc>(.*?)<\/loc>/g)].map((match) => match[1])).toEqual([
      `${SITE}/public`, `${SITE}/public/people/thomas`, `${SITE}/public/people/eliza`, `${SITE}/public/people/henry`,
    ]);
  });

  it('are kept out again when the tree is off or the site address is gone', async () => {
    openToSearchEngines();
    updatePublicTreeSettings({ enabled: false });
    expect((await get('/sitemap.xml')).status).toBe(404);
    expect((await get('/robots.txt')).text).not.toContain('Sitemap');
    updatePublicTreeSettings({ enabled: true });
    expect((await get('/sitemap.xml')).status).toBe(200);
    setSite(null);
    expect((await get('/sitemap.xml')).status).toBe(404);
    expect((await get('/public/people/eliza')).headers['x-robots-tag']).toBe('noindex');
    // And the other settings can still be saved.
    expect(updatePublicTreeSettings({ search_engines: true, years: 120 }).years).toBe(120);
  });

  it('need a site address to be let in', () => {
    expect(() => updatePublicTreeSettings({ search_engines: true })).toThrow(/site address/);
    expect(() => updatePublicTreeSettings({ search_engines: false })).not.toThrow();
  });
});

it('leaves every other address alone', async () => {
  for (const url of ['/', '/login', '/people/eliza', '/public/other']) expect((await get(url)).status).toBe(418);
});
