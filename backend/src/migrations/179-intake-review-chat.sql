-- Issue #113: talking to the assistant about a batch under review.
--
-- ai_jobs.kind is CHECK-constrained and SQLite cannot alter a CHECK, so the
-- table is rebuilt under a temporary name and renamed into place (the shape 175
-- used). The migrator runs with foreign keys off, so dropping ai_jobs does not
-- null out intake_items.ai_job_id.
CREATE TABLE _ai_jobs_new (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('transcribe', 'extract', 'review')),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'running', 'completed', 'failed')),
  requested_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  input_ref TEXT,
  result_json TEXT,
  error_message TEXT,
  input_tokens INTEGER,
  output_tokens INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  started_at TEXT,
  completed_at TEXT
);
INSERT INTO _ai_jobs_new (id, kind, status, requested_by, provider, model, input_ref, result_json, error_message, input_tokens, output_tokens, created_at, started_at, completed_at)
  SELECT id, kind, status, requested_by, provider, model, input_ref, result_json, error_message, input_tokens, output_tokens, created_at, started_at, completed_at FROM ai_jobs;
DROP TABLE ai_jobs;
ALTER TABLE _ai_jobs_new RENAME TO ai_jobs;
CREATE INDEX IF NOT EXISTS idx_ai_jobs_status ON ai_jobs(status);
CREATE INDEX IF NOT EXISTS idx_ai_jobs_input_ref ON ai_jobs(input_ref);

CREATE TABLE IF NOT EXISTS intake_messages (
  id TEXT PRIMARY KEY,
  intake_item_id TEXT NOT NULL REFERENCES intake_items(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
  content TEXT NOT NULL,
  ai_job_id TEXT REFERENCES ai_jobs(id) ON DELETE SET NULL,
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_intake_messages_item ON intake_messages(intake_item_id);
