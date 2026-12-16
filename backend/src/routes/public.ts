import { Router, type Request, type Response, type NextFunction } from 'express';
import { rateLimit } from '../middleware/rateLimit.js';
import { verifyAccessToken } from '../services/auth.js';
import { createLogger } from '../services/logger.js';
import { SettingsRepository } from '../repositories/SettingsRepository.js';
import { getPublicTreeSettings, publicTreeTitle } from '../services/publicTree/settings.js';
import { getPublicTree } from '../services/publicTree/index.js';
import { readPublicSearch } from '../services/publicTree/query.js';

/**
 * The public tree (#95): the only part of /api/v1 that answers without a
 * sign-in. Mounted ahead of requireAuth, so it must never fall through to a
 * later router -- the catch-all at the bottom sees to that.
 *
 * Everything it returns comes from services/publicTree, which holds published
 * facts and nothing else.
 */
export const publicRouter = Router();
const logger = createLogger();

/* One answer for switched off, hidden and never existed. Telling them apart
   would let a visitor confirm that somebody is in the tree. */
function notFound(res: Response): void {
  res.status(404).json({ error: 'Not found' });
}

/** Admins can look before switching it on. */
export function isAdmin(req: Request): boolean {
  const token = req.cookies?.access_token;
  return typeof token === 'string' && verifyAccessToken(token)?.role === 'admin';
}

/** Checked per request, so switching it off takes effect at once. */
function requirePublicTree(req: Request, res: Response, next: NextFunction): void {
  res.setHeader('Cache-Control', 'no-cache');
  if (!getPublicTreeSettings().enabled && !isAdmin(req)) {
    notFound(res);
    return;
  }
  next();
}

publicRouter.use(rateLimit({
  limit: 120,
  windowMs: 60 * 1000,
  message: 'Too many requests. Please wait a minute and try again.',
}));
publicRouter.use(requirePublicTree);

// GET /api/v1/public — what this public tree is and how much is in it
publicRouter.get('/', (_req, res) => {
  const settings = getPublicTreeSettings();
  res.json({
    title: publicTreeTitle(settings),
    years: settings.years,
    people: getPublicTree(settings.years).entries.size,
    // Only an admin looking early ever sees false.
    enabled: settings.enabled,
    account_requests:
      settings.invite_requests && new SettingsRepository().getSettingValue('allow_registration') === 'true',
  });
});

// GET /api/v1/public/surnames — most common first
publicRouter.get('/surnames', (_req, res) => {
  res.json({ data: getPublicTree(getPublicTreeSettings().years).surnames });
});

// GET /api/v1/public/people — search, by birth year
publicRouter.get('/people', (req, res) => {
  const { filtered: _filtered, ...page } = readPublicSearch(getPublicTree(getPublicTreeSettings().years), req.query);
  res.json(page);
});

// GET /api/v1/public/people/:id — one person's public facts and family
publicRouter.get('/people/:id', (req, res) => {
  const entry = getPublicTree(getPublicTreeSettings().years).entries.get(String(req.params.id));
  if (!entry) {
    notFound(res);
    return;
  }
  res.json(entry.person);
});

publicRouter.use((_req, res) => notFound(res));

// Express hands a thrown error to the next error handler; this one says nothing about it.
publicRouter.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
  logger.error('Public tree request failed', error);
  res.status(500).json({ error: 'Something went wrong' });
});
