-- Rollback for 176-site-url-setting.sql.
DELETE FROM app_settings WHERE key = 'site_url';
