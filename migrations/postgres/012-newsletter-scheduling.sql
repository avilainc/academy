BEGIN;

ALTER TABLE academy.newsletter_campaigns
  ADD COLUMN IF NOT EXISTS recipients jsonb NOT NULL DEFAULT '[]'::jsonb;

INSERT INTO academy.schema_migrations(version) VALUES(13) ON CONFLICT DO NOTHING;
COMMIT;
