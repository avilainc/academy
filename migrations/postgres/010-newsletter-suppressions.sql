BEGIN;

CREATE TABLE IF NOT EXISTS academy.newsletter_suppressions (
  tenant text NOT NULL REFERENCES academy.academies(id) ON DELETE CASCADE,
  recipient text NOT NULL,
  reason text NOT NULL DEFAULT 'unsubscribe',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(tenant, recipient)
);

ALTER TABLE academy.newsletter_suppressions ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS newsletter_suppressions_tenant_isolation ON academy.newsletter_suppressions;
CREATE POLICY newsletter_suppressions_tenant_isolation ON academy.newsletter_suppressions USING (tenant = current_setting('academy.tenant', true)) WITH CHECK (tenant = current_setting('academy.tenant', true));
GRANT SELECT, INSERT, UPDATE, DELETE ON academy.newsletter_suppressions TO academy_app;
INSERT INTO academy.schema_migrations(version) VALUES(11) ON CONFLICT DO NOTHING;
COMMIT;
