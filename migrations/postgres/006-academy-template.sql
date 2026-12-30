BEGIN;

ALTER TABLE academy.academies
  ADD COLUMN IF NOT EXISTS template text NOT NULL DEFAULT 'grid';

ALTER TABLE academy.academies
  DROP CONSTRAINT IF EXISTS academies_template_check;

ALTER TABLE academy.academies
  ADD CONSTRAINT academies_template_check CHECK (template IN ('grid','list'));

INSERT INTO academy.schema_migrations(version) VALUES(6) ON CONFLICT DO NOTHING;
COMMIT;
