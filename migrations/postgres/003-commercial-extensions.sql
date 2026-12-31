BEGIN;
CREATE TABLE IF NOT EXISTS academy.affiliates (
  id uuid PRIMARY KEY, tenant text NOT NULL REFERENCES academy.academies(id), name text NOT NULL, email text NOT NULL,
  commission_bps integer NOT NULL DEFAULT 0 CHECK(commission_bps BETWEEN 0 AND 10000), status text NOT NULL DEFAULT 'active', created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS academy.leads (
  id uuid PRIMARY KEY, tenant text NOT NULL REFERENCES academy.academies(id), name text NOT NULL, email text NOT NULL,
  phone text NOT NULL DEFAULT '', product text NOT NULL DEFAULT '', status text NOT NULL DEFAULT 'new', notes text NOT NULL DEFAULT '', created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS academy.contracts (
  id uuid PRIMARY KEY, tenant text NOT NULL REFERENCES academy.academies(id), customer text NOT NULL, title text NOT NULL,
  amount_cents bigint NOT NULL DEFAULT 0 CHECK(amount_cents>=0), status text NOT NULL DEFAULT 'pending', starts_at timestamptz, ends_at timestamptz, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS academy.subscriptions (
  id uuid PRIMARY KEY, tenant text NOT NULL REFERENCES academy.academies(id), customer text NOT NULL, title text NOT NULL,
  amount_cents bigint NOT NULL DEFAULT 0 CHECK(amount_cents>=0), interval text NOT NULL DEFAULT 'month', status text NOT NULL DEFAULT 'active', next_charge date, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS academy.refund_requests (
  id uuid PRIMARY KEY, tenant text NOT NULL REFERENCES academy.academies(id), customer text NOT NULL, reference text NOT NULL,
  reason text NOT NULL, amount_cents bigint NOT NULL DEFAULT 0 CHECK(amount_cents>=0), status text NOT NULL DEFAULT 'requested', created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS academy.tracks (
  id uuid PRIMARY KEY, tenant text NOT NULL REFERENCES academy.academies(id), title text NOT NULL,
  description text NOT NULL DEFAULT '', published boolean NOT NULL DEFAULT false, created bigint NOT NULL, UNIQUE(tenant,id)
);
CREATE TABLE IF NOT EXISTS academy.track_courses (
  tenant text NOT NULL, track_id uuid NOT NULL, course_id uuid NOT NULL, position integer NOT NULL DEFAULT 0,
  PRIMARY KEY(tenant,track_id,course_id), FOREIGN KEY(tenant,track_id) REFERENCES academy.tracks(tenant,id),
  FOREIGN KEY(tenant,course_id) REFERENCES academy.courses(tenant,id)
);
DO $policies$
DECLARE table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY['affiliates','leads','contracts','subscriptions','refund_requests','tracks','track_courses'] LOOP
    EXECUTE format('ALTER TABLE academy.%I ENABLE ROW LEVEL SECURITY',table_name);
    EXECUTE format('ALTER TABLE academy.%I FORCE ROW LEVEL SECURITY',table_name);
    IF NOT EXISTS (SELECT FROM pg_policies WHERE schemaname='academy' AND tablename=table_name AND policyname='tenant_isolation') THEN
      EXECUTE format('CREATE POLICY tenant_isolation ON academy.%I USING (tenant = current_setting(''academy.tenant'',true)) WITH CHECK (tenant = current_setting(''academy.tenant'',true))',table_name);
    END IF;
    EXECUTE format('GRANT SELECT,INSERT,UPDATE,DELETE ON academy.%I TO academy_app',table_name);
  END LOOP;
END
$policies$;
INSERT INTO academy.schema_migrations(version) VALUES(3) ON CONFLICT DO NOTHING;
COMMIT;
