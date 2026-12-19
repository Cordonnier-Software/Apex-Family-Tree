import express from 'express';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';

const countsByKeeper = vi.fn();
vi.mock('../db/connection.js', () => ({ getDatabase: () => { throw new Error('no database in this test'); } }));
vi.mock('../repositories/AnimalRepository.js', () => ({
  AnimalRepository: class { countsByKeeper = countsByKeeper; },
}));

const { treeRouter } = await import('./tree.js');

function buildApp() {
  const app = express();
  app.use('/api/v1/tree', treeRouter);
  return app;
}

describe('GET /api/v1/tree/companions (#50)', () => {
  it('returns pet counts, and is not taken for a person id', async () => {
    countsByKeeper.mockReturnValue({ persons: { sam: 1 }, households: { fam: 2 } });
    const res = await request(buildApp()).get('/api/v1/tree/companions');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ persons: { sam: 1 }, households: { fam: 2 } });
  });

  it('fails with a 500, not a tree, when counting fails', async () => {
    countsByKeeper.mockImplementation(() => { throw new Error('boom'); });
    const res = await request(buildApp()).get('/api/v1/tree/companions');
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ error: 'Failed to count pets' });
  });
});
