BEGIN;

ALTER TABLE academy.domains
  ADD COLUMN IF NOT EXISTS provider text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS provider_id text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS provider_status text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS provider_response jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS provider_updated timestamptz;

INSERT INTO academy.schema_migrations(version) VALUES(10) ON CONFLICT DO NOTHING;
COMMIT;
