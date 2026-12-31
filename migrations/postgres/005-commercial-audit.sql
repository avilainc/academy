BEGIN;
CREATE TABLE IF NOT EXISTS academy.commercial_audit (
  id uuid PRIMARY KEY, tenant text NOT NULL REFERENCES academy.academies(id), resource text NOT NULL,
  resource_id uuid NOT NULL, from_status text, to_status text NOT NULL, actor text NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE academy.commercial_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE academy.commercial_audit FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON academy.commercial_audit USING (tenant = current_setting('academy.tenant',true)) WITH CHECK (tenant = current_setting('academy.tenant',true));
GRANT SELECT,INSERT,UPDATE,DELETE ON academy.commercial_audit TO academy_app;
INSERT INTO academy.schema_migrations(version) VALUES(5) ON CONFLICT DO NOTHING;
COMMIT;
