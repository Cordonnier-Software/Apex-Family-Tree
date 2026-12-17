import { Html, html } from '../../utils/html.js';
import type { PublicEvent, PublicPerson, PublicPersonSummary, PublicTreeIndex } from './index.js';
import type { PublicSearchPage } from './query.js';

/**
 * The public pages as plain HTML (#95), for search engines, link previews and
 * browsers without JavaScript. The app draws the same facts over the top, from
 * the same index.
 */

export interface FilledPage {
  title: string;
  description: string;
  /** Path and query of this page's one true address. */
  path: string;
  body: Html;
}

interface Site {
  title: string;
  years: number;
}

export const personPath = (id: string) => `/public/people/${encodeURIComponent(id)}`;

const EVENT_VERBS: Record<PublicEvent['type'], string> = {
  birth: 'Born',
  christening: 'Christened',
  baptism: 'Baptised',
  marriage: 'Married',
  divorce: 'Divorced',
  death: 'Died',
  burial: 'Buried',
  cremation: 'Cremated',
};
const MAX_DESCRIPTION = 300;

const people = (count: number) => `${count.toLocaleString('en-US')} ${count === 1 ? 'person' : 'people'}`;

function personLink(person: PublicPersonSummary): Html {
  return html`<a href="${personPath(person.id)}">${person.name}</a>${person.lifespan && ` (${person.lifespan})`}`;
}

/** "Born 4 Feb 1890 in Reading, Pennsylvania" */
function sentence(event: PublicEvent): string {
  return [
    EVENT_VERBS[event.type],
    event.spouse?.name,
    event.date,
    event.place && `in ${event.place}`,
  ].filter(Boolean).join(' ');
}

function frame(site: Site, main: Html): Html {
  return html`<div data-prefilled><header><a href="/public">${site.title}</a></header><main>${main}</main>
<footer><p>This public tree only shows records over ${site.years} years old. Approved members can see more. <a href="/login">Sign in</a></p></footer></div>`;
}

export function fillPerson(site: Site, person: PublicPerson): FilledPage {
  const name = person.lifespan ? `${person.name} (${person.lifespan})` : person.name;

  let description = `${name}.`;
  for (const event of person.events) {
    const next = `${description} ${sentence(event)}.`;
    if (next.length > MAX_DESCRIPTION) break;
    description = next;
  }

  const list = (heading: string, members: PublicPersonSummary[]) => members.length > 0
    && html`<h3>${heading}</h3><ul>${members.map((member) => html`<li>${personLink(member)}</li>`)}</ul>`;
  const family = [
    ...person.parents.flatMap((group) => [list('Parents', group.people), list('Siblings', group.siblings)]),
    ...person.unions.flatMap((union) => [
      list('Spouse', union.spouse ? [union.spouse] : []),
      list('Children', union.children),
    ]),
  ];

  return {
    title: `${name} · ${site.title}`,
    description,
    path: personPath(person.id),
    body: frame(site, html`<h1>${name}</h1>
<h2>Vital records</h2>
${person.events.length > 0
    ? html`<ul>${person.events.map((event) => html`<li>${sentence(event)}</li>`)}</ul>`
    : html`<p>No dates are known for this person.</p>`}
${family.some(Boolean) && html`<h2>Family tree</h2>${family}`}`),
  };
}

export function fillSearch(site: Site, index: PublicTreeIndex, found: PublicSearchPage, query: URLSearchParams): FilledPage {
  const address = (page: number) => {
    const params = new URLSearchParams(query);
    params.delete('page');
    if (page > 1) params.set('page', String(page));
    const text = params.toString();
    return text ? `/public?${text}` : '/public';
  };

  return {
    title: found.page > 1 ? `${site.title} · Page ${found.page}` : site.title,
    description: `${site.title}: births, marriages and deaths for ${people(index.entries.size)}, with links between parents, spouses and children.`,
    path: address(found.page),
    body: frame(site, html`<h1>${site.title}</h1>
<p>Births, marriages and deaths for ${people(index.entries.size)}.</p>
<ul>${found.data.map((person) => html`<li>${personLink(person)}</li>`)}</ul>
<p>${found.page > 1 && html`<a href="${address(found.page - 1)}" rel="prev">Previous</a> `}
${found.page < found.total_pages && html`<a href="${address(found.page + 1)}" rel="next">Next</a>`}</p>
<h2>Surnames</h2>
<ul>${index.surnames.map(({ surname, count }) =>
    html`<li><a href="/public?${new URLSearchParams({ surname }).toString()}">${surname}</a> ${count}</li>`)}</ul>`),
  };
}

/** Allowed by hash in the Content-Security-Policy, so both read it from here. */
export const PREFILL_SCRIPT = "document.documentElement.classList.add('js')";

const TITLE = /<title>[^<]*<\/title>/;
const ROOT = '<div id="root"></div>';

/**
 * Puts a page into the app's index.html. `origin` is the address search engines
 * should list it under, when they may.
 */
export function fillTemplate(template: string, site: Site, page: FilledPage, origin: string | null): string {
  if (!TITLE.test(template) || !template.includes(ROOT)) throw new Error('index.html has no title or root to fill');
  const url = origin && origin + page.path;
  const head = html`<title>${page.title}</title>
    <meta name="description" content="${page.description}" />
    <meta property="og:type" content="website" />
    <meta property="og:site_name" content="${site.title}" />
    <meta property="og:title" content="${page.title}" />
    <meta property="og:description" content="${page.description}" />
    ${url && html`<meta property="og:url" content="${url}" />
    <link rel="canonical" href="${url}" />`}
    <!-- The app is about to draw this page itself; do not flash the plain one first. -->
    <script>${new Html(PREFILL_SCRIPT)}</script>
    <style>.js [data-prefilled] { display: none }</style>`;
  // Functions, because a "$&" in somebody's name means something to replace().
  return template
    .replace(TITLE, () => head.markup)
    .replace(ROOT, () => `<div id="root">${page.body.markup}</div>`);
}

/** A sitemap file may hold this many addresses; the rest are found by following links. */
const SITEMAP_LIMIT = 50_000;

export function sitemap(index: PublicTreeIndex, origin: string): string {
  const paths = ['/public', ...index.ordered.map((entry) => personPath(entry.person.id))].slice(0, SITEMAP_LIMIT);
  return `<?xml version="1.0" encoding="UTF-8"?>
${html`<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${paths.map((path) => html`<url><loc>${origin + path}</loc></url>
`)}</urlset>`.markup}
`;
}
