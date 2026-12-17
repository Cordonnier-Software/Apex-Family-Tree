import { Router } from 'express';

export const healthRouter = Router();

// Answers anybody, so it says nothing about which version is running.
healthRouter.get('/health', (_req, res) => {
  res.json({
    status: 'ok',
    service: 'apex-family-tree',
    timestamp: new Date().toISOString(),
  });
});
