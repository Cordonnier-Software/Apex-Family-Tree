-- Rollback for 179-intake-review-chat.sql. A 'review' job cannot exist under the
-- old constraint, so those rows are dropped along with the conversations.
DROP INDEX IF EXISTS idx_intake_messages_item;
DROP TABLE IF EXISTS intake_messages;
DELETE FROM ai_jobs WHERE kind = 'review';

CREATE TABLE _ai_jobs_new (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('transcribe', 'extract')),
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
