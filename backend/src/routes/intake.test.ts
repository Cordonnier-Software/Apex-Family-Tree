import Database from 'better-sqlite3';
import express from 'express';
import fs from 'fs';
import os from 'os';
import path from 'path';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

let db: Database.Database;
let dataDir: string;

vi.mock('../db/connection.js', () => ({ getDatabase: () => db }));

const extractMock = vi.fn();
vi.mock('../providers/llm/factory.js', () => ({
  createLLMProvider: async () => ({ extract: extractMock }),
}));
vi.mock('../services/backup.js', () => ({ createPreImportBackup: vi.fn(() => true) }));
// Real multer writes a real file for the multipart tests below -- staged
// under a throwaway tmpdir standing in for DATA_DIR, never the real one.
vi.mock('../services/init.js', () => ({
  getDataPath: (...segments: string[]) => path.join(dataDir, ...segments),
  getMediaPath: (...segments: string[]) => path.join(dataDir, 'media', ...segments),
}));

const { intakeRouter } = await import('./intake.js');
const { IntakeRepository } = await import('../repositories/IntakeRepository.js');

type Role = 'admin' | 'editor' | 'viewer';

function buildApp(role: Role = 'editor') {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = { userId: 'user-1', email: 'test@example.com', role };
    next();
  });
  app.use('/api/v1/intake', intakeRouter);
  return app;
}

function seedSchema(database: Database.Database) {
  database.exec(`
    CREATE TABLE archive_objects (
      id TEXT PRIMARY KEY, object_type TEXT NOT NULL, title TEXT NOT NULL, summary TEXT,
      privacy_level TEXT NOT NULL DEFAULT 'family', is_deleted INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      created_by TEXT, updated_by TEXT
    );
    CREATE TABLE artifacts (
      id TEXT PRIMARY KEY, artifact_type_id TEXT, evidence_classification_id TEXT,
      original_date_text TEXT, original_date_start TEXT, original_date_end TEXT,
      date_precision TEXT, date_qualifier TEXT, creator_text TEXT, physical_location TEXT,
      original_format TEXT, condition_notes TEXT, language TEXT, transcription TEXT, notes TEXT
    );
    CREATE TABLE artifact_types (id TEXT PRIMARY KEY, name TEXT, sort_order INTEGER DEFAULT 0);
    CREATE TABLE evidence_classifications (id TEXT PRIMARY KEY, name TEXT, sort_order INTEGER DEFAULT 0);
    CREATE TABLE persons (
      id TEXT PRIMARY KEY, sex TEXT DEFAULT 'U', is_living INTEGER NOT NULL DEFAULT 1,
      is_private INTEGER NOT NULL DEFAULT 0, notes TEXT, display_name TEXT, created_by TEXT, gedcom_id TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE names (
      id TEXT PRIMARY KEY, person_id TEXT NOT NULL, name_type TEXT NOT NULL DEFAULT 'birth',
      prefix TEXT, given_name TEXT, middle_name TEXT, surname TEXT, suffix TEXT, nickname TEXT,
      is_primary INTEGER NOT NULL DEFAULT 0, sort_order INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE events (
      id TEXT PRIMARY KEY, person_id TEXT, family_id TEXT, event_type TEXT NOT NULL,
      event_date TEXT, event_date_qualifier TEXT, event_date_sort_key INTEGER,
      event_date_end TEXT, event_date_end_sort_key INTEGER, event_place TEXT,
      plot TEXT, description TEXT, source_url TEXT, source_url_checked_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE families (
      id TEXT PRIMARY KEY, spouse1_id TEXT, spouse2_id TEXT, marriage_date TEXT,
      marriage_date_qualifier TEXT, marriage_date_sort_key INTEGER, marriage_place TEXT,
      divorce_date TEXT, divorce_place TEXT, gedcom_id TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE family_members (
      id TEXT PRIMARY KEY, family_id TEXT NOT NULL, person_id TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'child', sort_order INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE claims (
      id TEXT PRIMARY KEY, statement TEXT NOT NULL, claim_type TEXT, subject_object_id TEXT,
      date_text TEXT, date_start TEXT, date_end TEXT, confidence_level_id TEXT, confidence_score INTEGER,
      status TEXT NOT NULL DEFAULT 'open', notes TEXT, research_section TEXT
    );
    CREATE TABLE claim_subjects (id TEXT PRIMARY KEY, claim_id TEXT, subject_object_id TEXT, role TEXT);
    CREATE TABLE claim_evidence (
      id TEXT PRIMARY KEY, claim_id TEXT, evidence_object_id TEXT, evidence_role TEXT,
      evidence_classification_id TEXT, excerpt TEXT, locator TEXT, weight_score INTEGER,
      confidence_contribution INTEGER, notes TEXT,
      UNIQUE (claim_id, evidence_object_id, evidence_role)
    );
    CREATE TABLE confidence_levels (id TEXT PRIMARY KEY, name TEXT, sort_order INTEGER DEFAULT 0);
    CREATE TABLE users (id TEXT PRIMARY KEY);
    CREATE TABLE media_items (
      id TEXT PRIMARY KEY, filename TEXT, original_filename TEXT, mime_type TEXT,
      file_size INTEGER, file_path TEXT, thumbnail_path TEXT, uploaded_by TEXT, is_external INTEGER DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE artifact_files (
      id TEXT PRIMARY KEY, artifact_id TEXT, file_role TEXT, storage_provider TEXT DEFAULT 'local',
      storage_path TEXT, original_filename TEXT, mime_type TEXT, size_bytes INTEGER,
      width INTEGER, height INTEGER, duration_seconds REAL, created_at TEXT
    );
    CREATE TABLE app_settings (key TEXT PRIMARY KEY, value TEXT, value_type TEXT NOT NULL DEFAULT 'string');
    CREATE TABLE feature_flags (key TEXT PRIMARY KEY, enabled INTEGER NOT NULL DEFAULT 0);

    CREATE TABLE ai_jobs (
      id TEXT PRIMARY KEY, kind TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending',
      requested_by TEXT, provider TEXT NOT NULL, model TEXT NOT NULL,
      input_ref TEXT, result_json TEXT, error_message TEXT, input_tokens INTEGER, output_tokens INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now')), started_at TEXT, completed_at TEXT
    );
    CREATE TABLE intake_items (
      id TEXT PRIMARY KEY, created_by TEXT, source_text TEXT NOT NULL, source_artifact_id TEXT,
      source_hash TEXT NOT NULL, ai_job_id TEXT, status TEXT NOT NULL DEFAULT 'pending', trigger TEXT NOT NULL DEFAULT 'manual',
      source_file_path TEXT, source_file_mime_type TEXT, source_file_original_name TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')), committed_at TEXT
    );
    CREATE TABLE intake_proposals (
      id TEXT PRIMARY KEY, intake_item_id TEXT NOT NULL, proposal_type TEXT NOT NULL,
      payload TEXT NOT NULL, confidence INTEGER, decision TEXT, edited_payload TEXT,
      committed_object_id TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')), decided_at TEXT
    );
    CREATE TABLE intake_conflicts (
      id TEXT PRIMARY KEY, intake_item_id TEXT NOT NULL, proposal_id TEXT NOT NULL,
      record_type TEXT NOT NULL, field_name TEXT NOT NULL, existing_value TEXT, incoming_value TEXT,
      resolution TEXT, resolved_at TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    INSERT INTO feature_flags (key, enabled) VALUES ('ai_intake', 1);
    INSERT INTO artifact_types (id, name) VALUES ('artifact_type_document', 'Document');
  `);
}

beforeEach(() => {
  db = new Database(':memory:');
  seedSchema(db);
  extractMock.mockReset();
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aft-intake-'));
});

afterEach(() => {
  vi.useRealTimers();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

describe('intake routes', () => {
  it('403s for a viewer', async () => {
    const res = await request(buildApp('viewer')).post('/api/v1/intake').send({ text: 'John Smith was born in 1920.' });
    expect(res.status).toBe(403);
  });

  it('403s when the ai_intake flag is off', async () => {
    db.prepare("UPDATE feature_flags SET enabled = 0 WHERE key = 'ai_intake'").run();
    const res = await request(buildApp('editor')).post('/api/v1/intake').send({ text: 'John Smith was born in 1920.' });
    expect(res.status).toBe(403);
  });

  it('400s with no text', async () => {
    const res = await request(buildApp('editor')).post('/api/v1/intake').send({});
    expect(res.status).toBe(400);
  });

  it('submits text, extracts proposals, and allows a full accept + commit cycle', async () => {
    extractMock.mockResolvedValueOnce({
      data: {
        proposals: [{
          type: 'person',
          ref: 'person_1',
          givenName: 'John',
          surname: 'Smith',
          birthDate: '1920',
          citations: [{ quote: 'John Smith was born in 1920', locator: null }],
        }],
      },
      inputTokens: 50,
      outputTokens: 20,
    });

    const text = 'John Smith was born in 1920.';
    const submitRes = await request(buildApp('editor')).post('/api/v1/intake').send({ text });
    expect(submitRes.status).toBe(202);
    const intakeItemId = submitRes.body.intakeItemId as string;

    // runAiJob defers via setImmediate; let it run.
    await new Promise((resolve) => setImmediate(resolve));

    const getRes = await request(buildApp('editor')).get(`/api/v1/intake/${intakeItemId}`);
    expect(getRes.body.item.status).toBe('awaiting_review');

    const proposalsRes = await request(buildApp('editor')).get(`/api/v1/intake/${intakeItemId}/proposals`);
    expect(proposalsRes.body.proposals).toHaveLength(1);
    const proposalId = proposalsRes.body.proposals[0].id as string;

    const decideRes = await request(buildApp('editor'))
      .post(`/api/v1/intake/${intakeItemId}/proposals/${proposalId}`)
      .send({ decision: 'accept' });
    expect(decideRes.status).toBe(200);

    const commitRes = await request(buildApp('editor')).post(`/api/v1/intake/${intakeItemId}/commit`);
    expect(commitRes.status).toBe(200);
    expect(commitRes.body).toMatchObject({ committed: 1, conflicts: 0 });

    const person = db.prepare('SELECT * FROM persons').get() as { id: string } | undefined;
    expect(person).toBeTruthy();
  });

  it('409s a commit while a proposal is still undecided', async () => {
    extractMock.mockResolvedValueOnce({
      data: {
        proposals: [{
          type: 'person', ref: 'person_1', givenName: 'John', surname: 'Smith',
          citations: [{ quote: 'John Smith', locator: null }],
        }],
      },
      inputTokens: 10,
      outputTokens: 5,
    });

    const submitRes = await request(buildApp('editor')).post('/api/v1/intake').send({ text: 'John Smith.' });
    await new Promise((resolve) => setImmediate(resolve));

    const commitRes = await request(buildApp('editor')).post(`/api/v1/intake/${submitRes.body.intakeItemId}/commit`);
    expect(commitRes.status).toBe(409);
  });

  it('returns the same intake item for a resubmission of identical text while it is still pending review', async () => {
    extractMock.mockResolvedValueOnce({ data: { proposals: [] }, inputTokens: 1, outputTokens: 1 });

    const text = 'Duplicate submission text.';
    const first = await request(buildApp('editor')).post('/api/v1/intake').send({ text });
    await new Promise((resolve) => setImmediate(resolve));

    const second = await request(buildApp('editor')).post('/api/v1/intake').send({ text });
    expect(second.body.intakeItemId).toBe(first.body.intakeItemId);
    expect(extractMock).toHaveBeenCalledTimes(1);
  });

  it('accepts a multipart file upload, extracts via the file source, and commits with the file attached to the artifact', async () => {
    extractMock.mockResolvedValueOnce({
      data: {
        proposals: [
          {
            type: 'person', ref: 'person_1', givenName: 'Jane', surname: 'Doe',
            citations: [{ quote: 'anything -- not substring-checked for a file source', locator: null }],
          },
          {
            type: 'fact', statement: 'Shown in the photo.', subjectRef: 'person_1',
            citations: [{ quote: 'anything -- not substring-checked for a file source', locator: null }],
          },
        ],
      },
      inputTokens: 20,
      outputTokens: 10,
    });

    const submitRes = await request(buildApp('editor'))
      .post('/api/v1/intake')
      .attach('file', Buffer.from('fake-jpeg-bytes'), { filename: 'photo.jpg', contentType: 'image/jpeg' });
    expect(submitRes.status).toBe(202);
    const intakeItemId = submitRes.body.intakeItemId as string;

    await new Promise((resolve) => setImmediate(resolve));

    expect(extractMock).toHaveBeenCalledWith(
      expect.objectContaining({ file: { bytes: expect.any(Buffer), mediaType: 'image/jpeg' } }),
      expect.anything(),
    );

    const proposalsRes = await request(buildApp('editor')).get(`/api/v1/intake/${intakeItemId}/proposals`);
    expect(proposalsRes.body.proposals).toHaveLength(2);
    expect(proposalsRes.body.proposals[0].payload.citations[0].citationStatus).toBe('unconfirmed_image');

    for (const proposal of proposalsRes.body.proposals) {
      await request(buildApp('editor'))
        .post(`/api/v1/intake/${intakeItemId}/proposals/${proposal.id}`)
        .send({ decision: 'accept' });
    }

    const commitRes = await request(buildApp('editor')).post(`/api/v1/intake/${intakeItemId}/commit`);
    expect(commitRes.status).toBe(200);
    expect(commitRes.body).toMatchObject({ committed: 2, conflicts: 0 });

    const media = db.prepare('SELECT * FROM media_items').get() as { file_path: string; mime_type: string } | undefined;
    expect(media).toBeTruthy();
    expect(media!.mime_type).toBe('image/jpeg');
    expect(fs.existsSync(media!.file_path)).toBe(true);

    const item = (await request(buildApp('editor')).get(`/api/v1/intake/${intakeItemId}`)).body.item;
    expect(item.source_file_path).toBeNull(); // handed off to the artifact, no longer tracked as staged
  });

  it('deletes the staged upload when extraction fails for a file submission', async () => {
    extractMock.mockRejectedValueOnce(new Error('No LLM API key is configured.'));

    const submitRes = await request(buildApp('editor'))
      .post('/api/v1/intake')
      .attach('file', Buffer.from('fake-jpeg-bytes'), { filename: 'photo.jpg', contentType: 'image/jpeg' });
    const intakeItemId = submitRes.body.intakeItemId as string;

    await new Promise((resolve) => setImmediate(resolve));

    const uploadedFiles = fs.readdirSync(path.join(dataDir, 'intake-uploads'));
    expect(uploadedFiles).toHaveLength(0);

    const item = (await request(buildApp('editor')).get(`/api/v1/intake/${intakeItemId}`)).body.item;
    expect(item.status).toBe('failed');
    expect(item.source_file_path).toBeNull();
  });

  describe('POST /intake/scan-suggestions (#73 Phase 3)', () => {
    beforeEach(() => {
      db.prepare(`INSERT INTO archive_objects (id, object_type, title) VALUES ('art1', 'artifact', 'Letter')`).run();
      db.prepare(`INSERT INTO artifacts (id, artifact_type_id, transcription) VALUES ('art1', 'artifact_type_document', 'John Smith was born in 1920.')`).run();
    });

    it('403s for an editor -- scanning is admin-only', async () => {
      const res = await request(buildApp('editor')).post('/api/v1/intake/scan-suggestions');
      expect(res.status).toBe(403);
    });

    it('queues a suggested intake item per transcribed artifact for an admin', async () => {
      extractMock.mockResolvedValue({ data: { proposals: [] }, inputTokens: 1, outputTokens: 1 });

      const res = await request(buildApp('admin')).post('/api/v1/intake/scan-suggestions');
      expect(res.status).toBe(202);
      expect(res.body).toEqual({ queued: 1 });

      await new Promise((resolve) => setImmediate(resolve));

      const items = (await request(buildApp('admin')).get('/api/v1/intake')).body.items;
      expect(items).toHaveLength(1);
      expect(items[0].trigger).toBe('suggested');
      expect(items[0].source_artifact_id).toBe('art1');
    });

    it('does not re-queue the same artifact on a second scan', async () => {
      extractMock.mockResolvedValue({ data: { proposals: [] }, inputTokens: 1, outputTokens: 1 });
      await request(buildApp('admin')).post('/api/v1/intake/scan-suggestions');
      await new Promise((resolve) => setImmediate(resolve));

      const second = await request(buildApp('admin')).post('/api/v1/intake/scan-suggestions');
      expect(second.body).toEqual({ queued: 0 });
    });
  });
});

describe('intake review decisions (#112)', () => {
  function seedBatch(status: 'awaiting_review' | 'committed' = 'awaiting_review') {
    const repo = new IntakeRepository();
    const item = repo.createItem({ created_by: 'user-1', source_text: 'John Smith', source_hash: 'h' });
    repo.setStatus(item.id, status);
    const citations = [{ quote: 'John Smith', locator: null, region: null, citationStatus: 'verified' as const }];
    const match = { personId: 'p_existing', score: 90, reasons: [], displayName: 'John Smith', birthYear: null };
    const proposals = repo.createProposals(item.id, [
      { proposal_type: 'person', confidence: null, payload: { type: 'person', ref: 'p1', givenName: 'John', surname: 'Smith', birthDate: 'circa 1920', citations, matches: [match] } },
      { proposal_type: 'person', confidence: null, payload: { type: 'person', ref: 'p2', givenName: 'Mary', surname: 'Smith', citations, matches: [] } },
      { proposal_type: 'event', confidence: null, payload: { type: 'event', personRef: 'p1', eventType: 'birth', date: '1920', place: null, citations } },
      { proposal_type: 'fact', confidence: null, payload: { type: 'fact', statement: 'A sailor.', subjectRef: 'p1', citations } },
    ]);
    return { repo, item, proposals };
  }

  const decide = (itemId: string, proposalId: string, body: Record<string, unknown>) =>
    request(buildApp()).post(`/api/v1/intake/${itemId}/proposals/${proposalId}`).send(body);

  it('bulk accepts undecided proposals, leaving matched people and earlier decisions alone', async () => {
    const { repo, item, proposals } = seedBatch();
    repo.recordDecision(proposals[3].id, 'reject', null);

    const res = await request(buildApp()).post(`/api/v1/intake/${item.id}/decisions`).send({ mode: 'accept_unmatched' });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ accepted: 2 });
    expect(repo.findProposalsByItem(item.id).map((p) => p.decision).sort()).toEqual([null, 'accept', 'accept', 'reject'].sort());
    expect(repo.findProposalById(proposals[0].id)!.decision).toBeNull();
    expect(repo.findProposalById(proposals[3].id)!.decision).toBe('reject');
  });

  it('400s an unknown bulk mode and 404s an unknown item', async () => {
    const { item } = seedBatch();
    expect((await request(buildApp()).post(`/api/v1/intake/${item.id}/decisions`).send({ mode: 'all' })).status).toBe(400);
    expect((await request(buildApp()).post('/api/v1/intake/nope/decisions').send({ mode: 'accept_unmatched' })).status).toBe(404);
  });

  it('409s decisions once the item is no longer awaiting review', async () => {
    const { item, proposals } = seedBatch('committed');
    expect((await decide(item.id, proposals[1].id, { decision: 'reject' })).status).toBe(409);
    expect((await request(buildApp()).post(`/api/v1/intake/${item.id}/decisions`).send({ mode: 'accept_unmatched' })).status).toBe(409);
  });

  it.each([
    [2, { date: 'circa 1921' }],
    [2, { date: '1921-13-01' }],
    [2, { eventType: ' ' }],
    [1, { givenName: '' }],
    [3, { statement: '' }],
    [1, { surname: 7 }],
  ])('400s an invalid edit to proposal %i: %j', async (index, change) => {
    const { item, proposals } = seedBatch();
    const res = await decide(item.id, proposals[index].id, { decision: 'edit', editedPayload: { ...proposals[index].payload, ...change } });
    expect(res.status).toBe(400);
  });

  it.each(['1921', '1921-04-30', 'ABT 1921', 'BET 1920 AND 1925', null])('accepts an edited date of %s', async (date) => {
    const { item, proposals } = seedBatch();
    const res = await decide(item.id, proposals[2].id, { decision: 'edit', editedPayload: { ...proposals[2].payload, date } });
    expect(res.status).toBe(200);
  });

  it('keeps refs, citations and matches as extracted, and tolerates an untouched odd date', async () => {
    const { item, proposals } = seedBatch();
    const res = await decide(item.id, proposals[0].id, {
      decision: 'edit',
      editedPayload: { ...proposals[0].payload, ref: 'p9', citations: [], matches: [], existingPersonId: 'p_existing' },
    });
    expect(res.status).toBe(200);
    expect(res.body.proposal.edited_payload).toEqual({ ...proposals[0].payload, existingPersonId: 'p_existing' });
  });
});


describe('intake edits outlive later decisions (#112)', () => {
  it('keeps a saved edit through reject and accept', async () => {
    const repo = new IntakeRepository();
    const item = repo.createItem({ created_by: 'user-1', source_text: 'John Smith', source_hash: 'h2' });
    repo.setStatus(item.id, 'awaiting_review');
    const [proposal] = repo.createProposals(item.id, [{
      proposal_type: 'event', confidence: null,
      payload: { type: 'event', personRef: 'p1', eventType: 'birth', date: '1920', place: null, citations: [] },
    }]);
    const url = `/api/v1/intake/${item.id}/proposals/${proposal.id}`;

    await request(buildApp()).post(url).send({ decision: 'edit', editedPayload: { ...proposal.payload, date: '1921' } });
    await request(buildApp()).post(url).send({ decision: 'reject' });
    await request(buildApp()).post(url).send({ decision: 'accept' });

    expect(repo.findProposalById(proposal.id)).toMatchObject({ decision: 'accept', edited_payload: { date: '1921' } });
  });
});

describe('intake source file (#112)', () => {
  function seedItem(file: { name: string; type: string } | null, status: 'awaiting_review' | 'committed' = 'awaiting_review') {
    const repo = new IntakeRepository();
    let filePath: string | undefined;
    if (file) {
      filePath = path.join(dataDir, file.name);
      fs.writeFileSync(filePath, 'bytes');
    }
    const item = repo.createItem({
      created_by: 'user-1', source_text: '', source_hash: `h-${file?.name ?? 'none'}`,
      source_file_path: filePath, source_file_mime_type: file?.type, source_file_original_name: file?.name,
    });
    repo.setStatus(item.id, status);
    return { repo, item };
  }

  const get = (itemId: string, role: Role = 'editor') => request(buildApp(role)).get(`/api/v1/intake/${itemId}/file`);

  it.each([['scan.jpg', 'image/jpeg'], ['letter.pdf', 'application/pdf']])('serves a staged %s in the browser', async (name, type) => {
    const res = await get(seedItem({ name, type }).item.id);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain(type);
    expect(res.headers['content-disposition']).toContain('inline');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
  });

  it('offers any other type as a download', async () => {
    const res = await get(seedItem({ name: 'page.html', type: 'text/html' }).item.id);
    expect(res.headers['content-disposition']).toContain('attachment');
  });

  it('serves the source artifact\'s file once the item is committed', async () => {
    const { repo, item } = seedItem(null, 'committed');
    const stored = path.join(dataDir, 'kept.jpg');
    fs.writeFileSync(stored, 'bytes');
    db.prepare("INSERT INTO archive_objects (id, object_type, title) VALUES ('art1', 'artifact', 'Scan')").run();
    db.prepare("INSERT INTO artifacts (id, artifact_type_id) VALUES ('art1', 'artifact_type_document')").run();
    db.prepare("INSERT INTO artifact_files (id, artifact_id, file_role, storage_path, original_filename, mime_type) VALUES ('f1', 'art1', 'primary', ?, 'kept.jpg', 'image/jpeg')").run(stored);
    repo.setSourceArtifact(item.id, 'art1');

    expect((await get(item.id)).status).toBe(200);
    const list = await request(buildApp()).get('/api/v1/intake');
    expect(list.body.items[0].source_preview).toEqual({ name: 'kept.jpg', mime_type: 'image/jpeg' });
  });

  it('404s when there is no file, and reports none', async () => {
    const { item } = seedItem(null);
    expect((await get(item.id)).status).toBe(404);
    expect((await get('nope')).status).toBe(404);
    const res = await request(buildApp()).get(`/api/v1/intake/${item.id}`);
    expect(res.body.item.source_preview).toBeNull();
  });

  it('403s for a viewer', async () => {
    expect((await get(seedItem({ name: 'scan.jpg', type: 'image/jpeg' }).item.id, 'viewer')).status).toBe(403);
  });
});

describe('intake review chat (#113)', () => {
  function seedChat() {
    db.exec(`CREATE TABLE intake_messages (
      id TEXT PRIMARY KEY, intake_item_id TEXT NOT NULL, role TEXT NOT NULL, content TEXT NOT NULL,
      ai_job_id TEXT, created_by TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')))`);
    const repo = new IntakeRepository();
    const item = repo.createItem({ created_by: 'user-1', source_text: 'q', source_hash: 'chat' });
    repo.setStatus(item.id, 'awaiting_review');
    repo.createProposals(item.id, [{ proposal_type: 'fact', confidence: null, payload: { type: 'fact', statement: 'A sailor.', subjectRef: 'p1', citations: [] } }]);
    return { repo, item, url: `/api/v1/intake/${item.id}/messages` };
  }
  const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

  it('applies what the model returns and keeps both sides of the conversation', async () => {
    const { repo, item, url } = seedChat();
    extractMock.mockResolvedValueOnce({
      data: { reply: 'Done.', operations: [{ op: 'reject', proposalId: 'P1', field: null, value: null }] },
      inputTokens: 1, outputTokens: 1,
    });

    expect((await request(buildApp()).post(url).send({ message: 'drop the sailor' })).status).toBe(202);
    await settle();

    expect(repo.findProposalsByItem(item.id)[0].decision).toBe('reject');
    const { body } = await request(buildApp()).get(url);
    expect(body.pending).toBe(false);
    expect(body.messages.map((m: { role: string; content: string }) => [m.role, m.content])).toEqual([
      ['user', 'drop the sailor'],
      ['assistant', 'Done.\nRejected A sailor.'],
    ]);
  });

  it('records why a reply failed, leaving the cards alone', async () => {
    const { repo, item, url } = seedChat();
    extractMock.mockRejectedValueOnce(new Error('No LLM API key is configured.'));

    await request(buildApp()).post(url).send({ message: 'accept all' });
    await settle();

    const { body } = await request(buildApp()).get(url);
    expect(body.messages[1].content).toContain('No LLM API key is configured.');
    expect(repo.findProposalsByItem(item.id)[0].decision).toBeNull();
  });

  it('refuses an empty or oversized message, a second one in flight, and a committed batch', async () => {
    const { repo, item, url } = seedChat();
    expect((await request(buildApp()).post(url).send({ message: ' ' })).status).toBe(400);
    expect((await request(buildApp()).post(url).send({ message: 'x'.repeat(2001) })).status).toBe(400);

    extractMock.mockReturnValueOnce(new Promise(() => undefined));
    await request(buildApp()).post(url).send({ message: 'one' });
    expect((await request(buildApp()).post(url).send({ message: 'two' })).status).toBe(409);

    repo.setStatus(item.id, 'committed');
    expect((await request(buildApp()).post(url).send({ message: 'three' })).status).toBe(409);
    expect((await request(buildApp('viewer')).get(url)).status).toBe(403);
  });
});

describe('intake conflict answers (#113)', () => {
  function seedConflict() {
    const repo = new IntakeRepository();
    const item = repo.createItem({ created_by: 'user-1', source_text: 'q', source_hash: 'conflict' });
    repo.setStatus(item.id, 'awaiting_review');
    const [proposal] = repo.createProposals(item.id, [{ proposal_type: 'fact', confidence: null, payload: { type: 'fact', statement: 'x', subjectRef: 'p1', citations: [] } }]);
    const conflict = repo.createConflict({ intake_item_id: item.id, proposal_id: proposal.id, record_type: 'person', field_name: 'birthDate', existing_value: '1901', incoming_value: '1902' });
    return { repo, item, url: `/api/v1/intake/${item.id}/conflicts/${conflict.id}` };
  }

  it('404s for a difference that no longer holds, and 409s once committed', async () => {
    const { repo, item, url } = seedConflict();
    // Nothing on the cards states it, so it is dropped before being answered.
    expect((await request(buildApp()).post(url).send({ resolution: 'keep_existing' })).status).toBe(404);
    repo.setStatus(item.id, 'committed');
    expect((await request(buildApp()).post(url).send({ resolution: 'keep_existing' })).status).toBe(409);
    expect((await request(buildApp('viewer')).post(url).send({})).status).toBe(403);
  });
});
