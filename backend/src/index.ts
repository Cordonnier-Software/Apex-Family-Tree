import 'dotenv/config';
import express from 'express';
import morgan from 'morgan';
import cookieParser from 'cookie-parser';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { initializeDataDirectories } from './services/init.js';
import { createLogger } from './services/logger.js';
import { healthRouter } from './routes/health.js';
import { authRouter } from './routes/auth.js';
import { apiRouter } from './routes/api.js';
import { createPublicPagesRouter } from './routes/publicPages.js';
import { initializeDatabase, closeDatabase } from './db/connection.js';
import { runMigrations, hasPendingMigrations } from './db/migrator.js';
import { applyRetentionPolicy, createPreMigrationBackup, createStartupBackup } from './services/backup.js';
import { pruneExpiredTokens } from './services/tokenPruning.js';
import { sweepOrphanedAiJobs } from './services/aiJobs.js';
import { sweepOrphanedIntakeItems } from './services/intake/sweep.js';
import { firstRunCheck } from './middleware/firstRun.js';
import { inlineScriptsIn, securityHeaders } from './middleware/securityHeaders.js';
import { PREFILL_SCRIPT } from './services/publicTree/pages.js';
import { checkSecrets } from './services/secrets.js';
import { APP_VERSION } from './services/version.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const PORT = parseInt(process.env.PORT || '3000', 10);
const logger = createLogger();

const isProduction = process.env.NODE_ENV === 'production';
const frontendDist = path.join(__dirname, '../../frontend/dist');
const indexHtml = path.join(frontendDist, 'index.html');

// Middleware
app.use(securityHeaders([
  PREFILL_SCRIPT,
  // Read from the built page, so the policy always matches what is served.
  ...(isProduction && fs.existsSync(indexHtml) ? inlineScriptsIn(fs.readFileSync(indexHtml, 'utf8')) : []),
]));
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true }));
app.use(cookieParser());
app.use(morgan(process.env.LOG_FORMAT === 'json' ? 'combined' : 'dev'));
app.use(firstRunCheck);

// API routes
app.use('/api', healthRouter);
app.use('/api/auth', authRouter);
app.use('/api', apiRouter);

// Serve frontend static files in production
if (isProduction) {
  // The public tree's pages (#95), robots.txt and the sitemap.
  app.use(createPublicPagesRouter(() => fs.readFileSync(indexHtml, 'utf8')));

  // Hashed assets (e.g. /assets/PeoplePage-abc123.js) are safe to cache long-term.
  // index.html must never be cached — it references those hashed filenames and must
  // always be fresh so stale chunk errors don't occur after a redeploy.
  app.use(express.static(frontendDist, {
    setHeaders(res, filePath) {
      if (filePath.endsWith('index.html')) {
        res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
        res.setHeader('X-Robots-Tag', 'noindex');
      }
    },
  }));
  app.get('*', (_req, res) => {
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    // Everything but the public tree is for members.
    res.setHeader('X-Robots-Tag', 'noindex');
    res.sendFile(indexHtml);
  });
}

// Initialize and start
async function start() {
  try {
    // Before anything is opened or written: with a known JWT_SECRET, anybody
    // can sign themselves in as an admin.
    const secrets = checkSecrets(process.env);
    for (const warning of secrets.warnings) logger.warn(`${warning}. Use: openssl rand -hex 32`);
    if (secrets.errors.length > 0) {
      for (const error of secrets.errors) logger.error(error);
      logger.error('Refusing to start. Set each to its own value from: openssl rand -hex 32');
      process.exit(1);
    }

    initializeDataDirectories(logger);

    const db = initializeDatabase(logger);

    // A restore point for this boot, taken before anything here can write.
    createStartupBackup(logger);

    const migrationsDir = path.join(__dirname, 'migrations');

    /* A second copy when the schema is about to change. It duplicates the
       startup backup taken moments ago, deliberately: retention is per type,
       so this one keeps its place through the next ten restarts, while the
       startup copy of the old schema would be pushed out long before anyone
       noticed a migration had gone wrong. */
    if (hasPendingMigrations(db, migrationsDir)) {
      createPreMigrationBackup(logger);
    }

    runMigrations(db, migrationsDir, logger);

    // Data backfills (idempotent — only process rows missing computed values)
    const { backfillMarriageSortKeys, backfillFamilyLifecycleEvents, backfillArtifactBridge } =
      await import('./db/backfill.js');
    backfillMarriageSortKeys(db, logger);
    // After the sort keys, so an event created here inherits a date the
    // family already understands.
    backfillFamilyLifecycleEvents(db, logger);
    // Repairs any media_items/person_media row a direct database write left
    // without its artifact identity -- see backfillArtifactBridge's own
    // comment. Cheap (indexed NOT EXISTS lookups), so it runs here rather
    // than deferred like the thumbnail backfill below.
    backfillArtifactBridge(logger);

    pruneExpiredTokens(logger);

    // A process restart mid-LLM-call leaves its ai_jobs row stuck 'running'
    // forever -- there is no worker to resume it, so mark it failed instead
    // of leaving a client polling a job that will never move again.
    sweepOrphanedAiJobs();
    sweepOrphanedIntakeItems();

    // After this boot's backups exist, so they count towards their own caps.
    applyRetentionPolicy(logger);

    logger.info(`Starting AFT server v${APP_VERSION} on port ${PORT}`);
    app.listen(PORT, '0.0.0.0', () => {
      logger.info(`AFT server running at http://0.0.0.0:${PORT}`);

      // Thumbnails are generated after the server is already answering
      // requests, never before: decoding a few hundred scans must not delay
      // startup, and every card falls back to the original until its
      // thumbnail lands. Idempotent, so it also self-heals any row whose
      // upload-time generation failed.
      import('./services/thumbnails.js')
        .then(({ backfillThumbnails }) => backfillThumbnails(logger))
        .catch((error) => logger.error('Thumbnail backfill failed to start:', error));
    });
  } catch (error) {
    logger.error('Failed to start server:', error);
    process.exit(1);
  }
}

// Graceful shutdown
function shutdown(signal: string) {
  logger.info(`Received ${signal}, shutting down gracefully...`);
  closeDatabase(logger);
  process.exit(0);
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

start();

export { app };
