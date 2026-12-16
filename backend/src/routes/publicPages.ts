import { Router, type Request, type Response } from 'express';
import { rateLimit } from '../middleware/rateLimit.js';
import { createLogger } from '../services/logger.js';
import { getPublicTree } from '../services/publicTree/index.js';
import { fillPerson, fillSearch, fillTemplate, sitemap, type FilledPage } from '../services/publicTree/pages.js';
import { readPublicSearch } from '../services/publicTree/query.js';
import { getPublicTreeSettings, indexableOrigin, publicTreeTitle } from '../services/publicTree/settings.js';
import { isAdmin } from './public.js';

const logger = createLogger();

/**
 * The public tree's own pages (#95): the app's index.html with the title,
 * description and text already in it, so that search engines and link previews
 * have something to read. Also robots.txt and the sitemap.
 *
 * Mounted ahead of the static files. Pages go out marked `noindex` unless an
 * admin has let search engines in. robots.txt never blocks them: a search
 * engine that may not fetch a page cannot see that it is marked.
 */
export function createPublicPagesRouter(readTemplate: () => string): Router {
  const router = Router();
  let template: string | null = null;

  const send = (res: Response, status: number, body: string, index = false) => {
    res.status(status).setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    if (!index) res.setHeader('X-Robots-Tag', 'noindex');
    res.type('html').send(body);
  };

  /** `find` gives the page, and whether it is one worth listing; null when there is none. */
  const page = (find: (req: Request, site: { title: string; years: number }) => { page: FilledPage; list: boolean } | null) =>
    (req: Request, res: Response) => {
      template ??= readTemplate();
      try {
        const settings = getPublicTreeSettings();
        if (!settings.enabled) {
          // An admin looking early gets the app, which draws the preview itself.
          send(res, isAdmin(req) ? 200 : 404, template);
          return;
        }
        const site = { title: publicTreeTitle(settings), years: settings.years };
        const found = find(req, site);
        if (!found) {
          // Hidden or never there: the app says the same for both.
          send(res, 404, template);
          return;
        }
        const origin = found.list ? indexableOrigin(settings) : null;
        send(res, 200, fillTemplate(template, site, found.page, origin), origin !== null);
      } catch (error) {
        // The app can still draw the page, or say what is wrong.
        logger.error('Failed to fill in a public page', error);
        send(res, 500, template);
      }
    };

  router.get('/robots.txt', (_req, res) => {
    const origin = indexableOrigin(getPublicTreeSettings());
    res.type('text/plain').send([
      '# Nothing is blocked here. Pages that should not be listed say so themselves,',
      '# with an X-Robots-Tag header, which only works if they can be fetched.',
      'User-agent: *',
      'Disallow:',
      ...(origin ? ['', `Sitemap: ${origin}/sitemap.xml`] : []),
      '',
    ].join('\n'));
  });

  const limit = rateLimit({
    limit: 120,
    windowMs: 60 * 1000,
    message: 'Too many requests. Please wait a minute and try again.',
  });

  router.get('/sitemap.xml', limit, (_req, res) => {
    const settings = getPublicTreeSettings();
    const origin = indexableOrigin(settings);
    if (!origin) {
      res.status(404).type('text/plain').send('Not found');
      return;
    }
    res.type('application/xml').send(sitemap(getPublicTree(settings.years), origin));
  });

  router.get('/public', limit, page((req, site) => {
    const index = getPublicTree(site.years);
    const found = readPublicSearch(index, req.query);
    const query = new URLSearchParams(req.originalUrl.split('?')[1] ?? '');
    /* Only the plain list is worth listing. Searches are endless combinations
       of the same people, and a page past the end is empty. */
    const list = !found.filtered && found.data.length > 0;
    return { page: fillSearch(site, index, found, found.filtered ? query : new URLSearchParams()), list };
  }));

  router.get('/public/people/:id', limit, page((req, site) => {
    const entry = getPublicTree(site.years).entries.get(String(req.params.id));
    return entry ? { page: fillPerson(site, entry.person), list: true } : null;
  }));

  return router;
}
