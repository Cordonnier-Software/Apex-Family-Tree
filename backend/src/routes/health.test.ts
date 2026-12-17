import { expect, it } from 'vitest';
import express from 'express';
import request from 'supertest';
import { healthRouter } from './health.js';

it('reports health without saying which version is running', async () => {
  const response = await request(express().use('/api', healthRouter)).get('/api/health');
  expect(response.status).toBe(200);
  expect(response.body).toEqual({ status: 'ok', service: 'apex-family-tree', timestamp: expect.any(String) });
});
