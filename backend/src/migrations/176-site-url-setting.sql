-- Issue #88: emails need absolute links (an invitation, "sign in now"), and
-- the request's Host header is not something to build them from -- a
-- registration is an anonymous request. The admin states the address instead.
INSERT OR IGNORE INTO app_settings (key, value, value_type, description) VALUES
  ('site_url', NULL, 'string', 'Public address of this instance, used for links in emails (e.g. https://tree.example.com)');
