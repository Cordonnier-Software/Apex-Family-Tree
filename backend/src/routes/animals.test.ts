import Database from 'better-sqlite3';
import express from 'express';
import path from 'path';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

let db: Database.Database;
vi.mock('../db/connection.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../db/connection.js')>();
  return { ...actual, getDatabase: () => db };
});

const { registerCustomFunctions } = await import('../db/connection.js');
const { runMigrations } = await import('../db/migrator.js');
const { animalsRouter } = await import('./animals.js');
const { peopleRouter } = await import('./people.js');
const { familiesRouter } = await import('./families.js');
const { PersonRepository } = await import('../repositories/PersonRepository.js');
const { FamilyRepository } = await import('../repositories/FamilyRepository.js');

const migrationsDir = path.resolve(process.cwd(), 'src/migrations');
const logger = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} };

function buildApp(role: 'admin' | 'editor' | 'limited_editor' | 'viewer' = 'admin') {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = { userId: 'user-1', email: 'test@example.com', role };
    next();
  });
  app.use('/api/v1/animals', animalsRouter);
  app.use('/api/v1/people', peopleRouter);
  app.use('/api/v1/families', familiesRouter);
  return app;
}

beforeEach(() => {
  db = new Database(':memory:');
  registerCustomFunctions(db);
  runMigrations(db, migrationsDir, logger);
  db.pragma('foreign_keys = ON');
});

afterEach(() => db.close());

describe('/api/v1/animals', () => {
  it('creates, reads, updates and deletes an animal', async () => {
    const app = buildApp();
    const created = await request(app).post('/api/v1/animals')
      .send({ title: 'Juno', species: 'Dog', sex: 'female', birth_date: 'abt 2011' });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ title: 'Juno', object_type: 'animal', birth_date_qualifier: 'about' });
    const id = created.body.id as string;

    const read = await request(app).get(`/api/v1/animals/${id}`);
    expect(read.status).toBe(200);
    expect(read.body).toMatchObject({ title: 'Juno', keepers: [], connected_objects: [] });

    const updated = await request(app).put(`/api/v1/animals/${id}`).send({ breed: 'Labrador Retriever', sex: '' });
    expect(updated.body).toMatchObject({ breed: 'Labrador Retriever', sex: null });

    expect((await request(app).get('/api/v1/animals?q=labrador')).body.total_count).toBe(1);
    expect((await request(app).delete(`/api/v1/animals/${id}`)).status).toBe(204);
    expect((await request(app).get(`/api/v1/animals/${id}`)).status).toBe(404);
  });

  it('rejects bad input with 400 and missing records with 404', async () => {
    const app = buildApp();
    expect((await request(app).post('/api/v1/animals').send({})).status).toBe(400);
    expect((await request(app).post('/api/v1/animals').send({ title: 'Rex', sex: 'neutered' })).status).toBe(400);
    expect((await request(app).post('/api/v1/animals').send({ title: 'Rex', cover_artifact_id: 'nope' })).status).toBe(400);
    expect((await request(app).put('/api/v1/animals/missing').send({ title: 'Rex' })).status).toBe(404);
    expect((await request(app).post('/api/v1/animals/missing/keepers').send({ keeper_id: 'x' })).status).toBe(404);
  });

  it('lets a viewer read but not write', async () => {
    const admin = buildApp();
    const id = (await request(admin).post('/api/v1/animals').send({ title: 'Juno' })).body.id as string;
    const viewer = buildApp('viewer');
    expect((await request(viewer).get(`/api/v1/animals/${id}`)).status).toBe(200);
    expect((await request(viewer).post('/api/v1/animals').send({ title: 'Rex' })).status).toBe(403);
    expect((await request(viewer).delete(`/api/v1/animals/${id}`)).status).toBe(403);
  });

  it('links keepers and shows the animal on the person and family pages', async () => {
    const app = buildApp();
    const people = new PersonRepository();
    const sam = people.create({ display_name: 'Sam Carter' });
    const robert = people.create({ display_name: 'Robert Carter' });
    const family = new FamilyRepository().create({ spouse1_id: robert.id });
    new FamilyRepository().addMember(family.id, sam.id, 'child');

    const juno = (await request(app).post('/api/v1/animals').send({ title: 'Juno' })).body.id as string;
    const biscuit = (await request(app).post('/api/v1/animals').send({ title: 'Biscuit' })).body.id as string;

    const link = await request(app).post(`/api/v1/animals/${juno}/keepers`).send({ keeper_id: sam.id, from: 'Jun 2011', to: 'Aug 2022' });
    expect(link.status).toBe(201);
    expect(link.body).toMatchObject({ keeper_title: 'Sam Carter', keeper_type: 'person', from_text: 'Jun 2011', to_text: 'Aug 2022' });
    expect((await request(app).post(`/api/v1/animals/${biscuit}/keepers`).send({ keeper_id: family.id })).status).toBe(201);
    expect((await request(app).post(`/api/v1/animals/${biscuit}/keepers`).send({ keeper_id: juno })).status).toBe(400);

    const samPage = await request(app).get(`/api/v1/people/${sam.id}/companions`);
    expect(samPage.status).toBe(200);
    expect(samPage.body.own.map((e: { animal: { title: string } }) => e.animal.title)).toEqual(['Juno']);
    expect(samPage.body.households[0].animals.map((e: { animal: { title: string } }) => e.animal.title)).toEqual(['Biscuit']);
    expect((await request(app).get('/api/v1/people/missing/companions')).status).toBe(404);

    const familyPage = await request(app).get(`/api/v1/families/${family.id}/companions`);
    expect(familyPage.body.map((e: { animal: { title: string } }) => e.animal.title)).toEqual(['Biscuit']);

    const linkId = link.body.link_id as string;
    const edited = await request(app).put(`/api/v1/animals/${juno}/keepers/${linkId}`).send({ label: 'Raised from a puppy' });
    expect(edited.body).toMatchObject({ label: 'Raised from a puppy', from_text: 'Jun 2011' });
    expect((await request(app).delete(`/api/v1/animals/${juno}/keepers/${linkId}`)).status).toBe(204);
    expect((await request(app).get(`/api/v1/animals/${juno}/keepers`)).body).toEqual([]);
    expect((await request(app).delete(`/api/v1/animals/${juno}/keepers/${linkId}`)).status).toBe(404);
  });
});
