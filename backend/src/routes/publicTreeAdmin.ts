import { Router } from 'express';
import { recordChange } from '../services/audit.js';
import { siteUrl } from '../services/email.js';
import { createLogger } from '../services/logger.js';
import {
  getPublicTreeSettings,
  InvalidPublicTreeSettingError,
  parseYears,
  updatePublicTreeSettings,
} from '../services/publicTree/settings.js';
import { buildPublicTree, getPublicTree } from '../services/publicTree/index.js';
import { dayKey } from '../services/publicTree/rules.js';

/** Mounted inside settingsRouter, which is admin-only for its whole length. */
export const publicTreeAdminRouter = Router();
const logger = createLogger();

/* GET /api/v1/admin/public-tree[?years=90] — the settings, and how many people
   they publish and why the rest are hidden. `years` previews another cutoff
   without saving it. */
publicTreeAdminRouter.get('/', (req, res) => {
  try {
    const settings = getPublicTreeSettings();
    const years = req.query.years === undefined ? settings.years : parseYears(req.query.years);
    const index = years === settings.years
      ? getPublicTree(years)
      : buildPublicTree({ years, today: dayKey(new Date()) });
    res.json({ settings, site_url: siteUrl(), stats: { years, ...index.stats } });
  } catch (error) {
    if (error instanceof InvalidPublicTreeSettingError) {
      res.status(400).json({ error: error.message });
      return;
    }
    logger.error('Failed to read public tree settings', error);
    res.status(500).json({ error: 'Failed to read public tree settings' });
  }
});

// PUT /api/v1/admin/public-tree — any of the settings; the rest are left alone
publicTreeAdminRouter.put('/', (req, res) => {
  try {
    const before = getPublicTreeSettings();
    const { enabled, years, title, login_link, invite_requests, search_engines } = (req.body ?? {}) as Record<string, unknown>;
    const settings = updatePublicTreeSettings({
      enabled, years, title, login_link, invite_requests, search_engines,
    });
    // Making part of the archive public is worth being able to look up later.
    recordChange('update', 'setting', 'public_tree', before, settings, { label: 'Public tree' });
    res.json({
      settings,
      site_url: siteUrl(),
      stats: { years: settings.years, ...getPublicTree(settings.years).stats },
    });
  } catch (error) {
    if (error instanceof InvalidPublicTreeSettingError) {
      res.status(400).json({ error: error.message });
      return;
    }
    logger.error('Failed to update public tree settings', error);
    res.status(500).json({ error: 'Failed to update public tree settings' });
  }
});
