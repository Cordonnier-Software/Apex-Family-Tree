import { Router } from 'express';
import { requireRole } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { recordChange } from '../services/audit.js';
import { AnimalRepository } from '../repositories/AnimalRepository.js';
import { AnimalService, AnimalValidationError } from '../services/animal.js';
import { RelationshipValidationError } from '../services/relationship.js';
import { ArchiveObjectRepository } from '../repositories/ArchiveObjectRepository.js';
import { ANIMAL_SEXES, type AnimalSex } from '../types/animal.js';
import type { ArchivePrivacyLevel } from '../types/archive.js';

/**
 * Companion animals (#50). The app calls them pets; the archive object type is
 * 'animal' so a working horse fits the same record (see migration 178).
 */
export const animalsRouter = Router();

const PRIVACY_LEVELS: ArchivePrivacyLevel[] = ['public', 'family', 'private', 'restricted'];
const EDIT_ROLES = ['admin', 'editor', 'limited_editor'] as const;

function paramStr(val: string | string[]): string {
  return Array.isArray(val) ? val[0] : val;
}

function cleanOptional(value: unknown): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

function animalBody(body: Record<string, unknown>) {
  return {
    title: typeof body.title === 'string' ? body.title.trim() : undefined,
    summary: cleanOptional(body.summary),
    privacy_level: typeof body.privacy_level === 'string' ? body.privacy_level as ArchivePrivacyLevel : undefined,
    species: cleanOptional(body.species),
    breed: cleanOptional(body.breed),
    sex: cleanOptional(body.sex) as AnimalSex | null | undefined,
    description: cleanOptional(body.description),
    cover_artifact_id: cleanOptional(body.cover_artifact_id),
    birth_date: cleanOptional(body.birth_date),
    death_date: cleanOptional(body.death_date),
  };
}

function keeperBody(body: Record<string, unknown>) {
  return {
    from: cleanOptional(body.from),
    to: cleanOptional(body.to),
    label: cleanOptional(body.label),
    notes: cleanOptional(body.notes),
  };
}

const ANIMAL_FIELDS = [
  { field: 'title', type: 'string' as const, maxLength: 200 },
  { field: 'summary', type: 'string' as const, maxLength: 2000 },
  { field: 'privacy_level', type: 'string' as const, enum: PRIVACY_LEVELS },
  { field: 'species', type: 'string' as const, maxLength: 100 },
  { field: 'breed', type: 'string' as const, maxLength: 200 },
  { field: 'sex', type: 'string' as const, enum: [...ANIMAL_SEXES, ''] },
  { field: 'description', type: 'string' as const, maxLength: 50000 },
  { field: 'cover_artifact_id', type: 'string' as const, maxLength: 100 },
  { field: 'birth_date', type: 'string' as const, maxLength: 100 },
  { field: 'death_date', type: 'string' as const, maxLength: 100 },
];

const KEEPER_FIELDS = [
  { field: 'from', type: 'string' as const, maxLength: 100 },
  { field: 'to', type: 'string' as const, maxLength: 100 },
  { field: 'label', type: 'string' as const, maxLength: 200 },
  { field: 'notes', type: 'string' as const, maxLength: 5000 },
];

function sendError(res: import('express').Response, error: unknown, fallback: string): void {
  if (error instanceof AnimalValidationError || error instanceof RelationshipValidationError) {
    res.status(400).json({ error: error.message });
    return;
  }
  res.status(500).json({ error: fallback });
}

animalsRouter.get('/', (req, res) => {
  try {
    const limit = Math.min(Math.max(parseInt(req.query.limit as string) || 50, 1), 200);
    const cursor = req.query.cursor as string | undefined;
    const search = req.query.q as string | undefined;
    res.json(new AnimalRepository().findAll({ limit, cursor, search }));
  } catch {
    res.status(500).json({ error: 'Failed to list animals' });
  }
});

animalsRouter.get('/:id', (req, res) => {
  try {
    const animal = new AnimalRepository().findDetail(paramStr(req.params.id));
    if (!animal) {
      res.status(404).json({ error: 'Animal not found' });
      return;
    }
    res.json(animal);
  } catch {
    res.status(500).json({ error: 'Failed to get animal' });
  }
});

animalsRouter.post(
  '/',
  requireRole(...EDIT_ROLES),
  validate([{ field: 'title', required: true, type: 'string', maxLength: 200 }, ...ANIMAL_FIELDS.slice(1)]),
  (req, res) => {
    try {
      const body = animalBody(req.body as Record<string, unknown>);
      if (!body.title) {
        res.status(400).json({ error: 'title is required' });
        return;
      }
      const animal = new AnimalService().create({ ...body, title: body.title, created_by: req.user?.userId ?? null });
      recordChange('create', 'animal', animal.id, null, animal, { label: animal.title });
      res.status(201).json(animal);
    } catch (error) {
      sendError(res, error, 'Failed to create animal');
    }
  },
);

animalsRouter.put('/:id', requireRole(...EDIT_ROLES), validate(ANIMAL_FIELDS), (req, res) => {
  try {
    const id = paramStr(req.params.id);
    const before = new AnimalRepository().findById(id);
    if (!before) {
      res.status(404).json({ error: 'Animal not found' });
      return;
    }
    const animal = new AnimalService().update(id, {
      ...animalBody(req.body as Record<string, unknown>),
      updated_by: req.user?.userId ?? null,
    });
    recordChange('update', 'animal', id, before, animal ?? null, { label: animal?.title ?? before.title });
    res.json(animal);
  } catch (error) {
    sendError(res, error, 'Failed to update animal');
  }
});

animalsRouter.delete('/:id', requireRole('admin', 'editor'), (req, res) => {
  try {
    const id = paramStr(req.params.id);
    const repo = new AnimalRepository();
    const before = repo.findById(id);
    if (!before || !repo.delete(id, req.user?.userId ?? null)) {
      res.status(404).json({ error: 'Animal not found' });
      return;
    }
    recordChange('delete', 'animal', id, before, null, { label: before.title });
    res.status(204).send();
  } catch {
    res.status(500).json({ error: 'Failed to delete animal' });
  }
});

// ─── Keepers: who the animal lived with, and when ───────────────────────────

animalsRouter.get('/:id/keepers', (req, res) => {
  try {
    const repo = new AnimalRepository();
    const id = paramStr(req.params.id);
    if (!repo.findById(id)) {
      res.status(404).json({ error: 'Animal not found' });
      return;
    }
    res.json(repo.findKeepers(id));
  } catch {
    res.status(500).json({ error: 'Failed to list keepers' });
  }
});

animalsRouter.post(
  '/:id/keepers',
  requireRole(...EDIT_ROLES),
  validate([{ field: 'keeper_id', required: true, type: 'string', maxLength: 100 }, ...KEEPER_FIELDS]),
  (req, res) => {
    try {
      const animalId = paramStr(req.params.id);
      if (!new AnimalRepository().findById(animalId)) {
        res.status(404).json({ error: 'Animal not found' });
        return;
      }
      const keeperId = cleanOptional((req.body as Record<string, unknown>).keeper_id);
      if (!keeperId) {
        res.status(400).json({ error: 'keeper_id is required' });
        return;
      }
      const link = new AnimalService().addKeeper(animalId, {
        ...keeperBody(req.body as Record<string, unknown>),
        keeper_id: keeperId,
        created_by: req.user?.userId ?? null,
      });
      recordChange('create', 'relationship', link.link_id, null, link, {
        label: `${link.keeper_title} as keeper`,
        type_code: 'companion_of',
        member_ids: [animalId, keeperId],
      });
      res.status(201).json(link);
    } catch (error) {
      sendError(res, error, 'Failed to add keeper');
    }
  },
);

animalsRouter.put('/:id/keepers/:linkId', requireRole(...EDIT_ROLES), validate(KEEPER_FIELDS), (req, res) => {
  try {
    const animalId = paramStr(req.params.id);
    const linkId = paramStr(req.params.linkId);
    const repo = new AnimalRepository();
    const before = repo.findKeeperLink(animalId, linkId);
    if (!before) {
      res.status(404).json({ error: 'Keeper link not found' });
      return;
    }
    const link = new AnimalService().updateKeeper(animalId, linkId, {
      ...keeperBody(req.body as Record<string, unknown>),
      updated_by: req.user?.userId ?? null,
    });
    recordChange('update', 'relationship', linkId, before, link ?? null, { label: `${before.keeper_title} as keeper` });
    res.json(link);
  } catch (error) {
    sendError(res, error, 'Failed to update keeper');
  }
});

/** Ends the link, not the stint's history: a soft delete, like every other
    relationship removed through the API. */
animalsRouter.delete('/:id/keepers/:linkId', requireRole(...EDIT_ROLES), (req, res) => {
  try {
    const animalId = paramStr(req.params.id);
    const linkId = paramStr(req.params.linkId);
    const before = new AnimalRepository().findKeeperLink(animalId, linkId);
    if (!before) {
      res.status(404).json({ error: 'Keeper link not found' });
      return;
    }
    new ArchiveObjectRepository().softDelete(linkId, req.user?.userId ?? null);
    recordChange('delete', 'relationship', linkId, before, null, { label: `${before.keeper_title} as keeper` });
    res.status(204).send();
  } catch {
    res.status(500).json({ error: 'Failed to remove keeper' });
  }
});
