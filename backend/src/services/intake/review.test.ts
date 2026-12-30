import fs from 'fs';
import path from 'path';
import Database from 'better-sqlite3';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { runMigrations } from '../../db/migrator.js';
import type { ProposalPayload } from '../../types/intake.js';

let db: Database.Database;
vi.mock('../../db/connection.js', () => ({ getDatabase: () => db }));

const { IntakeRepository } = await import('../../repositories/IntakeRepository.js');
const { syncConflicts } = await import('./conflicts.js');
const { applyOperations, buildConflictContext, buildReviewContext, failureText, tidyReply } = await import('./review.js');
const { LLMProviderError } = await import('../../providers/llm/LLMProvider.js');

const migrationsDir = path.join(__dirname, '../../migrations');
const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as never;
const citations = [{ quote: 'q', citationStatus: 'verified' as const }];
const match = { personId: 'db-id-123', score: 90, reasons: [], displayName: 'Mary Smythe', birthYear: 1900 };

let itemId: string;
let repo: InstanceType<typeof IntakeRepository>;

beforeEach(() => {
  expect(fs.existsSync(migrationsDir)).toBe(true);
  db = new Database(':memory:');
  runMigrations(db, migrationsDir, logger);
  repo = new IntakeRepository();
  itemId = repo.createItem({ created_by: null, source_text: 'q', source_hash: 'h' }).id;
  repo.setStatus(itemId, 'awaiting_review');
  const payloads = [
    { type: 'person', ref: 'person_1', givenName: 'Mary', surname: 'Smith', birthDate: '1900', citations, matches: [match] },
    { type: 'person', ref: 'person_2', givenName: 'John', surname: 'Smith', citations, matches: [] },
    { type: 'event', personRef: 'person_2', eventType: 'birth', date: '1899', place: null, citations },
    { type: 'event', personRef: 'person_2', eventType: 'occupation', date: null, place: null, citations },
  ] as unknown as ProposalPayload[];
  repo.createProposals(itemId, payloads.map((payload) => ({ proposal_type: payload.type, payload, confidence: null })));
});

const cards = () => repo.findProposalsByItem(itemId);
// Creation order is not guaranteed by id within one timestamp, so find by content.
const alias = (test: (p: Record<string, unknown>) => boolean) => `P${cards().findIndex((c) => test(c.payload as never)) + 1}`;
const mary = () => alias((p) => p.givenName === 'Mary');
const john = () => alias((p) => p.givenName === 'John');
const birth = () => alias((p) => p.eventType === 'birth');
const job = () => alias((p) => p.eventType === 'occupation');
const stored = (a: string) => cards()[Number(a.slice(1)) - 1];
const op = (kind: string, proposalId: string, field: string | null = null, value: string | null = null) =>
  ({ op: kind, proposalId, field, value }) as never;

describe('buildReviewContext (#113)', () => {
  it('names people and never exposes refs or database ids', () => {
    const context = buildReviewContext(cards());
    expect(context).toContain('Mary Smith');
    expect(context).toContain('"about":"John Smith"');
    expect(context).toContain('Mary Smythe');
    expect(context).not.toMatch(/person_\d|db-id-123/);
  });
});

describe('applyOperations (#113)', () => {
  it('applies accepts, edits and rejections to the staged cards', () => {
    const lines = applyOperations(itemId, [
      op('accept', john()), op('edit', birth(), 'date', '1901'), op('accept', birth()), op('reject', job()),
    ]);
    expect(stored(john()).decision).toBe('accept');
    expect(stored(birth())).toMatchObject({ decision: 'accept', edited_payload: { date: '1901' } });
    expect(stored(job()).decision).toBe('reject');
    expect(lines).toContain('Changed date of John Smith’s birth to 1901.');
  });

  it('empties a field only when asked to clear it', () => {
    expect(applyOperations(itemId, [op('clear', birth(), 'date')])).toEqual(['Cleared date of John Smith’s birth.']);
    expect(stored(birth()).edited_payload).toMatchObject({ date: null });
  });

  it('will not decide a possible duplicate without being told which person it is', () => {
    const lines = applyOperations(itemId, [op('accept', mary()), op('edit', mary(), 'birthDate', '1901')]);
    expect(stored(mary())).toMatchObject({ decision: null, edited_payload: null });
    expect(lines[0]).toMatch(/Mary Smith may already be in the tree/);
  });

  it('uses the match or creates a new person when told to', () => {
    applyOperations(itemId, [op('attach', mary(), null, 'M1')]);
    expect(stored(mary()).edited_payload).toMatchObject({ existingPersonId: 'db-id-123' });
    applyOperations(itemId, [op('attach', mary(), null, 'new')]);
    expect(stored(mary()).edited_payload).toMatchObject({ existingPersonId: null });
    expect(stored(mary()).decision).toBe('edit');
  });

  it.each([
    ['an unknown card', () => op('accept', 'P99')],
    ['a field that cannot be edited', () => op('edit', john(), 'ref', 'person_9')],
    ['the match through an edit', () => op('edit', mary(), 'existingPersonId', 'someone')],
    ['an unreadable date', () => op('edit', birth(), 'date', 'spring')],
    ['an edit that carries no value', () => op('edit', birth(), 'date', null)],
    ['an edit to an empty value', () => op('edit', birth(), 'date', ' ')],
    ['a match that is not offered', () => op('attach', mary(), null, 'M7')],
    ['an unknown operation', () => op('delete', john())],
  ])('skips %s and changes nothing', (_name, make) => {
    const before = cards();
    const lines = applyOperations(itemId, [make()]);
    expect(cards()).toEqual(before);
    expect(lines[0]).toMatch(/^Skipped/);
  });

  it('changes nothing once the batch is committed', () => {
    repo.setStatus(itemId, 'committed');
    expect(() => applyOperations(itemId, [op('accept', john())])).toThrow(/no longer awaiting review/);
    expect(cards().every((c) => c.decision === null)).toBe(true);
  });
});

describe('what the reviewer reads (#113)', () => {
  it('swaps the model’s card ids for names', () => {
    const text = tidyReply(`Is ${mary()} the existing person (born 1900, M1)? I left the birth (${birth()}) alone.`, cards());
    expect(text).toBe('Is Mary Smith the existing person (born 1900)? I left the birth alone.');
  });

  it('puts provider failures in plain words', () => {
    expect(failureText(new LLMProviderError('auth', '401 {"type":"error"}'))).toBe('the AI provider rejected the API key. Check it under Settings → AI.');
    expect(failureText(new LLMProviderError('auth', 'No LLM API key is configured. Set one in Admin Settings.'))).toMatch(/^No LLM API key/);
    expect(failureText(new LLMProviderError('rate_limit', '429 {}'))).not.toContain('429');
    expect(failureText(new Error('This intake item is no longer awaiting review'))).toMatch(/no longer/);
  });
});

describe('date conflicts in the conversation (#113)', () => {
  const attach = () => op('attach', mary(), null, 'M1');

  beforeEach(() => {
    db.prepare(`INSERT INTO archive_objects (id, object_type, title) VALUES ('db-id-123', 'person', 'Mary Smythe')`).run();
    db.prepare(`INSERT INTO persons (id) VALUES ('db-id-123')`).run();
    db.prepare(`INSERT INTO events (id, person_id, event_type, event_date) VALUES ('ev1', 'db-id-123', 'birth', '1901')`).run();
  });

  it('asks when a match turns up a different date', () => {
    const lines = applyOperations(itemId, [attach()]);
    expect(lines).toContain('The tree has Mary Smythe’s birth date as 1901; this source says 1900. Which should be kept?');
    expect(syncConflicts(itemId)).toMatchObject([{ resolution: null }]);
  });

  it('records the answer', () => {
    applyOperations(itemId, [attach()]);
    const lines = applyOperations(itemId, [op('resolve', 'C1', null, 'source')]);
    expect(lines).toEqual(['Will replace Mary Smythe’s birth date in the tree (1901) with 1900.']);
    expect(syncConflicts(itemId)).toMatchObject([{ resolution: 'accept_incoming' }]);
  });

  it('will not apply an answer to values the model was not shown', () => {
    applyOperations(itemId, [attach()]);
    const shown = syncConflicts(itemId);
    const lines = applyOperations(itemId, [op('edit', mary(), 'birthDate', '1899'), op('resolve', 'C1', null, 'source')], shown);
    expect(lines).toContain('Skipped: that date difference is no longer as it was.');
    expect(syncConflicts(itemId)).toMatchObject([{ incoming_value: '1899', resolution: null }]);
  });

  it('shows the model both dates without database ids', () => {
    applyOperations(itemId, [attach()]);
    const context = buildConflictContext(syncConflicts(itemId), cards());
    expect(context).toContain('"id":"C1","person":"Mary Smythe","field":"birth date","inTree":"1901","inSource":"1900"');
    expect(context).not.toContain('db-id-123');
  });
});
