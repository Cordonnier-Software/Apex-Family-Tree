import crypto from 'crypto';
import fs from 'fs';
import { Router } from 'express';
import { requireRole, requireFlag } from '../middleware/auth.js';
import { IntakeRepository } from '../repositories/IntakeRepository.js';
import { AiJobRepository } from '../repositories/AiJobRepository.js';
import { MediaRepository } from '../repositories/MediaRepository.js';
import { SettingsRepository } from '../repositories/SettingsRepository.js';
import { runAiJob } from '../services/aiJobs.js';
import { handleIntakeUpload } from '../services/uploads.js';
import { ensureThumbnail } from '../services/thumbnails.js';
import { extractProposals } from '../services/intake/extraction.js';
import { commitIntakeItem, IntakeCommitError } from '../services/intake/commitService.js';
import { scanForSuggestions } from '../services/intake/suggest.js';
import { applyEdit } from '../services/intake/decisions.js';
import { runReview } from '../services/intake/review.js';
import { syncConflicts } from '../services/intake/conflicts.js';
import { dispositionFor, findSourceFile, withSourcePreview } from '../services/intake/sourceFile.js';
import type { ProposalDecision, ProposalPayload } from '../types/intake.js';

export const intakeRouter = Router();

function paramStr(val: string | string[]): string {
  return Array.isArray(val) ? val[0] : val;
}

function hashSubmission(text: string, filePath?: string): string {
  const hash = crypto.createHash('sha256').update(text);
  // Mixed in, not hashed alone: the same photo with a different caption is a
  // different submission, and hashing only the file would treat them as a
  // duplicate resubmission -- silently returning the first turn and deleting
  // the second upload.
  if (filePath) hash.update(fs.readFileSync(filePath));
  return hash.digest('hex');
}

// GET /intake — recent submissions, for the AI Assistant panel's history.
intakeRouter.get('/', requireRole('admin', 'editor'), requireFlag('ai_intake'), (_req, res) => {
  const items = new IntakeRepository().findAllItems();
  res.json({ items: items.map(withSourcePreview) });
});

// POST /intake/scan-suggestions — #73 Phase 3. Admin-only: this scans
// (and spends LLM tokens on) up to `limit` existing artifacts at once, a
// bulk action the same way GEDCOM import/export are, not a per-item action
// an editor takes on their own work.
intakeRouter.post('/scan-suggestions', requireRole('admin'), requireFlag('ai_intake'), (req, res) => {
  try {
    const limit = typeof req.body?.limit === 'number' && req.body.limit > 0 ? Math.min(req.body.limit, 20) : 5;
    const result = scanForSuggestions(req.user!.userId, limit);
    res.status(202).json(result);
  } catch (error) {
    res.status(500).json({ error: 'Scan failed: ' + String(error instanceof Error ? error.message : error) });
  }
});

// GET /intake/:id — poll status while extraction runs.
intakeRouter.get('/:id', requireRole('admin', 'editor'), requireFlag('ai_intake'), (req, res) => {
  const item = new IntakeRepository().findItemById(paramStr(req.params.id));
  if (!item) {
    res.status(404).json({ error: 'Intake item not found' });
    return;
  }
  const job = item.ai_job_id ? new AiJobRepository().findById(item.ai_job_id) : undefined;
  res.json({ item: withSourcePreview(item), error: job?.error_message ?? null });
});

// GET /intake/:id/file — the document a submission was read from, for
// checking its quotes by eye.
intakeRouter.get('/:id/file', requireRole('admin', 'editor'), requireFlag('ai_intake'), (req, res) => {
  const item = new IntakeRepository().findItemById(paramStr(req.params.id));
  const file = item ? findSourceFile(item) : null;
  if (!file) {
    res.status(404).json({ error: 'No source file for this intake item' });
    return;
  }
  const filename = file.name.replace(/[^\w. -]/g, '_');
  res.setHeader('Content-Type', file.mime_type);
  res.setHeader('Content-Disposition', `${dispositionFor(file.mime_type)}; filename="${filename}"`);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.sendFile(file.path);
});

// GET /intake/:id/proposals — for the review cards.
intakeRouter.get('/:id/proposals', requireRole('admin', 'editor'), requireFlag('ai_intake'), (req, res) => {
  const repo = new IntakeRepository();
  const id = paramStr(req.params.id);
  const item = repo.findItemById(id);
  if (!item) {
    res.status(404).json({ error: 'Intake item not found' });
    return;
  }
  res.json({ proposals: repo.findProposalsByItem(id), conflicts: syncConflicts(id) });
});

// POST /intake — either a JSON { text } body, or multipart/form-data with a
// 'file' field (an image or PDF, #73 Phase 2) and an optional 'text' field
// alongside it. handleIntakeUpload no-ops for a non-multipart request, so
// both shapes go through the same route. Paste/attach, extract proposals
// async.
//
// Deliberately creates no artifact here. An artifact is a visible row in the
// Artifacts list, and most submissions never get that far intact (no API key
// configured, every proposal rejected, a restart orphaning the job) -- #73's
// "no silent writes" rule means nothing lands in the archive before a human
// accepts something. A file is still staged to disk immediately (multer has
// already done that by the time this handler runs), under DATA_DIR rather
// than MEDIA_PATH precisely so an unconverted submission leaves nothing in
// the user's own photo library; commitService.ts creates the citable source
// artifact -- and attaches the staged file to it -- inside the same
// transaction as the first thing it commits, and deletes the staged file
// instead if nothing ever does.
intakeRouter.post('/', requireRole('admin', 'editor'), requireFlag('ai_intake'), handleIntakeUpload('file'), (req, res) => {
  const file = req.file;
  try {
    const text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
    if (!text && !file) {
      res.status(400).json({ error: 'text or a file is required' });
      return;
    }

    const intakeRepo = new IntakeRepository();
    const hash = hashSubmission(text, file?.path);

    const existing = intakeRepo.findPendingByHash(hash);
    if (existing) {
      // A duplicate upload is not kept twice -- the earlier staged copy (or
      // committed artifact) is what the caller should be polling already.
      if (file) fs.unlink(file.path, () => undefined);
      res.status(202).json({ intakeItemId: existing.id });
      return;
    }

    const item = intakeRepo.createItem({
      created_by: req.user!.userId,
      source_text: text,
      source_hash: hash,
      source_file_path: file?.path,
      source_file_mime_type: file?.mimetype,
      source_file_original_name: file?.originalname,
    });
    intakeRepo.setStatus(item.id, 'extracting');

    const settings = new SettingsRepository();
    const providerId = settings.getSettingValue('llm_provider') || 'anthropic';
    const model = settings.getSettingValue('llm_model') || 'unknown';

    const job = runAiJob('extract', req.user!.userId, providerId, model, item.id, async () => {
      try {
        const result = await extractProposals({
          text: text || undefined,
          file: file ? { bytes: fs.readFileSync(file.path), mediaType: file.mimetype } : undefined,
        });
        intakeRepo.createProposals(item.id, result.proposals);
        intakeRepo.setStatus(item.id, 'awaiting_review');
        return {
          data: { proposalCount: result.proposals.length },
          inputTokens: result.inputTokens,
          outputTokens: result.outputTokens,
        };
      } catch (error) {
        intakeRepo.setStatus(item.id, 'failed');
        // A staged upload that will never become an artifact shouldn't sit
        // in DATA_DIR/intake-uploads forever.
        if (file) {
          fs.unlink(file.path, () => undefined);
          intakeRepo.clearSourceFile(item.id);
        }
        throw error;
      }
    });
    intakeRepo.setAiJob(item.id, job.id);

    res.status(202).json({ intakeItemId: item.id });
  } catch (error) {
    if (file) fs.unlink(file.path, () => undefined);
    res.status(500).json({ error: 'Submission failed: ' + String(error instanceof Error ? error.message : error) });
  }
});

// POST /intake/:id/proposals/:proposalId — body { decision, editedPayload? }
intakeRouter.post('/:id/proposals/:proposalId', requireRole('admin', 'editor'), requireFlag('ai_intake'), (req, res) => {
  const repo = new IntakeRepository();
  const itemId = paramStr(req.params.id);
  const proposalId = paramStr(req.params.proposalId);

  const proposal = repo.findProposalById(proposalId);
  if (!proposal || proposal.intake_item_id !== itemId) {
    res.status(404).json({ error: 'Proposal not found' });
    return;
  }

  if (repo.findItemById(itemId)?.status !== 'awaiting_review') {
    res.status(409).json({ error: 'This intake item is no longer awaiting review' });
    return;
  }

  const decision = req.body?.decision as ProposalDecision | undefined;
  if (decision !== 'accept' && decision !== 'edit' && decision !== 'reject') {
    res.status(400).json({ error: "decision must be 'accept', 'edit', or 'reject'" });
    return;
  }
  if (decision === 'edit' && !req.body?.editedPayload) {
    res.status(400).json({ error: 'editedPayload is required when decision is edit' });
    return;
  }
  if (decision === 'edit' && (req.body.editedPayload as ProposalPayload)?.type !== proposal.proposal_type) {
    res.status(400).json({ error: 'editedPayload.type must match the proposal type' });
    return;
  }

  // Accepting or rejecting leaves an earlier correction in place.
  let editedPayload: ProposalPayload | null = proposal.edited_payload;
  if (decision === 'edit') {
    const result = applyEdit(proposal.payload, req.body.editedPayload as Record<string, unknown>);
    if ('error' in result) {
      res.status(400).json({ error: result.error });
      return;
    }
    editedPayload = result.payload;
  }
  repo.recordDecision(proposalId, decision, editedPayload);
  res.json({ proposal: repo.findProposalById(proposalId) });
});

// POST /intake/:id/decisions — body { mode: 'accept_unmatched' }. Accepts every
// undecided proposal except people who may already be in the tree: accepting
// one of those creates a second copy, so each keeps its own review.
intakeRouter.post('/:id/decisions', requireRole('admin', 'editor'), requireFlag('ai_intake'), (req, res) => {
  const repo = new IntakeRepository();
  const itemId = paramStr(req.params.id);
  const item = repo.findItemById(itemId);
  if (!item) {
    res.status(404).json({ error: 'Intake item not found' });
    return;
  }
  if (item.status !== 'awaiting_review') {
    res.status(409).json({ error: 'This intake item is no longer awaiting review' });
    return;
  }
  if (req.body?.mode !== 'accept_unmatched') {
    res.status(400).json({ error: "mode must be 'accept_unmatched'" });
    return;
  }
  res.json({ accepted: repo.acceptUnmatched(itemId) });
});

// POST /intake/:id/conflicts/:conflictId — body { resolution }. Records which
// date the reviewer wants; commit is what writes it.
intakeRouter.post('/:id/conflicts/:conflictId', requireRole('admin', 'editor'), requireFlag('ai_intake'), (req, res) => {
  const repo = new IntakeRepository();
  const itemId = paramStr(req.params.id);
  const item = repo.findItemById(itemId);
  if (item && item.status !== 'awaiting_review') {
    res.status(409).json({ error: 'This intake item is no longer awaiting review' });
    return;
  }
  const conflictId = paramStr(req.params.conflictId);
  if (!item || !syncConflicts(itemId).some((conflict) => conflict.id === conflictId)) {
    res.status(404).json({ error: 'Conflict not found' });
    return;
  }
  const resolution = req.body?.resolution;
  if (resolution !== 'accept_incoming' && resolution !== 'keep_existing') {
    res.status(400).json({ error: "resolution must be 'accept_incoming' or 'keep_existing'" });
    return;
  }
  repo.resolveConflict(conflictId, resolution);
  res.json({ conflicts: repo.findConflictsByItem(itemId) });
});

const MAX_MESSAGE_LENGTH = 2000;

function replyPending(intakeItemId: string): boolean {
  const last = new IntakeRepository().findMessagesByItem(intakeItemId).at(-1);
  if (last?.role !== 'user' || !last.ai_job_id) return false;
  const status = new AiJobRepository().findById(last.ai_job_id)?.status;
  return status === 'pending' || status === 'running';
}

// GET /intake/:id/messages — the conversation about this batch (#113).
intakeRouter.get('/:id/messages', requireRole('admin', 'editor'), requireFlag('ai_intake'), (req, res) => {
  const repo = new IntakeRepository();
  const itemId = paramStr(req.params.id);
  if (!repo.findItemById(itemId)) {
    res.status(404).json({ error: 'Intake item not found' });
    return;
  }
  const messages = repo.findMessagesByItem(itemId).map(({ id, role, content, created_at }) => ({ id, role, content, created_at }));
  res.json({ messages, pending: replyPending(itemId) });
});

// POST /intake/:id/messages — body { message }. The reply arrives later: poll
// the GET above, then reload the proposals. Nothing here commits anything.
intakeRouter.post('/:id/messages', requireRole('admin', 'editor'), requireFlag('ai_intake'), (req, res) => {
  const repo = new IntakeRepository();
  const itemId = paramStr(req.params.id);
  const item = repo.findItemById(itemId);
  if (!item) {
    res.status(404).json({ error: 'Intake item not found' });
    return;
  }
  const message = typeof req.body?.message === 'string' ? req.body.message.trim() : '';
  if (!message || message.length > MAX_MESSAGE_LENGTH) {
    res.status(400).json({ error: `message is required, up to ${MAX_MESSAGE_LENGTH} characters` });
    return;
  }
  if (item.status !== 'awaiting_review') {
    res.status(409).json({ error: 'This intake item is no longer awaiting review' });
    return;
  }
  if (replyPending(itemId)) {
    res.status(409).json({ error: 'Still working on your last message' });
    return;
  }

  const settings = new SettingsRepository();
  const providerId = settings.getSettingValue('llm_provider') || 'anthropic';
  const model = settings.getSettingValue('llm_model') || 'unknown';
  const history = [
    ...repo.findMessagesByItem(itemId),
    { intake_item_id: itemId, role: 'user' as const, content: message, ai_job_id: null, created_by: req.user!.userId, id: '', created_at: '' },
  ];
  // runAiJob defers the work, so the job and the message both exist by then.
  const job = runAiJob('review', req.user!.userId, providerId, model, itemId, () => runReview(itemId, history, () => job.id));
  repo.createMessage({ intake_item_id: itemId, role: 'user', content: message, ai_job_id: job.id, created_by: req.user!.userId });
  res.status(202).json({ jobId: job.id });
});

// POST /intake/:id/commit
intakeRouter.post('/:id/commit', requireRole('admin', 'editor'), requireFlag('ai_intake'), (req, res) => {
  try {
    const result = commitIntakeItem(paramStr(req.params.id), req.user!.userId);
    res.json(result);

    // Best-effort, after the response: thumbnail generation is an async
    // sharp decode with no place inside commitService's synchronous
    // transaction. Mirrors artifacts.ts's own POST /:id/file route.
    if (result.sourceArtifactId) {
      const media = new MediaRepository().findById(result.sourceArtifactId);
      if (media) ensureThumbnail(media).catch(() => undefined);
    }
  } catch (error) {
    if (error instanceof IntakeCommitError) {
      res.status(409).json({ error: error.message });
      return;
    }
    res.status(500).json({ error: 'Commit failed: ' + String(error instanceof Error ? error.message : error) });
  }
});
