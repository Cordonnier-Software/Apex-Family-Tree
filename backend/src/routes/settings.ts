import { Router } from 'express';
import { requireRole } from '../middleware/auth.js';
import { SettingsRepository } from '../repositories/SettingsRepository.js';
import { encrypt } from '../services/encryption.js';
import { createEmailService, EmailNotConfiguredError } from '../services/email.js';
import { createLogger } from '../services/logger.js';
import type { AppSetting } from '../types/db.js';
import { PUBLIC_TREE_SETTING_PREFIX } from '../services/publicTree/settings.js';
import { publicTreeAdminRouter } from './publicTreeAdmin.js';

export const settingsRouter = Router();
const settingsRepo = new SettingsRepository();
const logger = createLogger();
const emailService = createEmailService(logger);

// All settings routes require admin role
settingsRouter.use(requireRole('admin'));

settingsRouter.use('/public-tree', publicTreeAdminRouter);

// Sensitive keys that should be encrypted
const ENCRYPTED_KEYS = new Set(['smtp_pass', 'llm_api_key']);

/**
 * POST /api/v1/admin/settings/smtp/test — send a test message to the signed-in
 * admin, using the settings as saved. The SMTP server's own error is passed
 * back, because "535 Username and Password not accepted" is the whole answer
 * when an app password is wrong; it carries no secret.
 */
settingsRouter.post('/settings/smtp/test', async (req, res) => {
  try {
    await emailService.sendTest(req.user!.email);
    res.json({ sent: true, to: req.user!.email });
  } catch (error) {
    if (error instanceof EmailNotConfiguredError) {
      res.status(400).json({ error: error.message });
      return;
    }
    logger.warn('SMTP test failed', error);
    const detail = error instanceof Error ? error.message : String(error);
    res.status(502).json({ error: `The mail server refused the message: ${detail}` });
  }
});

// GET /api/v1/admin/settings — Get all settings
settingsRouter.get('/settings', (_req, res) => {
  try {
    const settings = settingsRepo.getAllSettings();

    // Mask encrypted values in the response
    const masked = settings.map(s => ({
      ...s,
      value: s.value_type === 'encrypted' && s.value ? '••••••••' : s.value,
    }));

    res.json({ settings: masked });
  } catch (error) {
    logger.error('Failed to get settings', error);
    res.status(500).json({ error: 'Failed to get settings' });
  }
});

// PUT /api/v1/admin/settings — Update settings (accepts key-value pairs)
settingsRouter.put('/settings', (req, res) => {
  try {
    const { settings } = req.body;

    if (!settings || typeof settings !== 'object' || Array.isArray(settings)) {
      res.status(400).json({ error: 'Request body must contain a "settings" object with key-value pairs' });
      return;
    }

    /* These decide what strangers can read, so they are checked and audited by
       their own endpoint, and this one, which stores anything, refuses them. */
    if (Object.keys(settings).some((key) => key.trim().startsWith(PUBLIC_TREE_SETTING_PREFIX))) {
      res.status(400).json({ error: 'Public tree settings are changed through /api/v1/admin/public-tree' });
      return;
    }

    const updated: Array<{ key: string; value: string | null }> = [];

    for (const [key, value] of Object.entries(settings)) {
      if (typeof key !== 'string' || key.trim().length === 0) continue;

      const stringValue = value === null || value === '' ? null : String(value);

      // Every link in an email is built on this, so it has to be a real address.
      if (key === 'site_url' && stringValue !== null) {
        let ok = false;
        try {
          ok = ['http:', 'https:'].includes(new URL(stringValue).protocol);
        } catch {
          ok = false;
        }
        if (!ok) {
          res.status(400).json({ error: 'Site address must be a full http(s) address, like https://tree.example.com' });
          return;
        }
      }

      if (ENCRYPTED_KEYS.has(key) && stringValue !== null) {
        const encrypted = encrypt(stringValue);
        settingsRepo.setSetting(key, encrypted, 'encrypted');
        updated.push({ key, value: '••••••••' });
      } else if (key === 'name_display_format') {
        settingsRepo.setNameDisplayFormat(stringValue ?? '');
        updated.push({ key, value: stringValue });
      } else {
        // Detect type from value
        let valueType: AppSetting['value_type'] = 'string';
        if (typeof value === 'number') valueType = 'number';
        else if (typeof value === 'boolean') valueType = 'boolean';
        else if (typeof value === 'object' && value !== null) valueType = 'json';

        const storedValue = valueType === 'json' ? JSON.stringify(value) : stringValue;
        settingsRepo.setSetting(key, storedValue, valueType);
        updated.push({ key, value: storedValue });
      }
    }

    res.json({ updated });
  } catch (error) {
    if (error instanceof Error && (error.message.includes('Global name format') || error.message.includes('Format string'))) {
      res.status(400).json({ error: error.message });
      return;
    }
    logger.error('Failed to update settings', error);
    res.status(500).json({ error: 'Failed to update settings' });
  }
});

// GET /api/v1/admin/features — Get all feature flags
settingsRouter.get('/features', (_req, res) => {
  try {
    const flags = settingsRepo.getAllFlags();
    res.json({ flags });
  } catch (error) {
    logger.error('Failed to get feature flags', error);
    res.status(500).json({ error: 'Failed to get feature flags' });
  }
});

// PUT /api/v1/admin/features/:key — Toggle feature flag
settingsRouter.put('/features/:key', (req, res) => {
  try {
    const { key } = req.params;
    const { enabled, description } = req.body;

    if (typeof enabled !== 'boolean') {
      res.status(400).json({ error: '"enabled" must be a boolean' });
      return;
    }

    settingsRepo.setFlag(key, enabled, description);
    const flag = settingsRepo.getFlag(key);
    res.json({ flag });
  } catch (error) {
    logger.error('Failed to update feature flag', error);
    res.status(500).json({ error: 'Failed to update feature flag' });
  }
});
