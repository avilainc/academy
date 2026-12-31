BEGIN;

ALTER TABLE academy.academies
  ADD COLUMN IF NOT EXISTS theme text NOT NULL DEFAULT 'dark';

ALTER TABLE academy.academies
  DROP CONSTRAINT IF EXISTS academies_theme_check;

ALTER TABLE academy.academies
  ADD CONSTRAINT academies_theme_check CHECK (theme IN ('dark','light'));

INSERT INTO academy.schema_migrations(version) VALUES(7) ON CONFLICT DO NOTHING;
COMMIT;
