BEGIN;
CREATE TABLE IF NOT EXISTS academy.products (
  id uuid PRIMARY KEY, tenant text NOT NULL REFERENCES academy.academies(id), type text NOT NULL,
  title text NOT NULL, sales_url text NOT NULL DEFAULT '', description text NOT NULL DEFAULT '', category text NOT NULL DEFAULT '',
  guarantee_days integer NOT NULL DEFAULT 7 CHECK(guarantee_days BETWEEN 0 AND 3650),
  billing_type text NOT NULL DEFAULT 'one_time' CHECK(billing_type IN ('one_time','subscription')),
  price_cents bigint NOT NULL DEFAULT 0 CHECK(price_cents >= 0), currency text NOT NULL DEFAULT 'BRL' CHECK(currency IN ('BRL','USD')),
  terms_enabled boolean NOT NULL DEFAULT false, terms_text text NOT NULL DEFAULT '',
  payment_methods jsonb NOT NULL DEFAULT '[]'::jsonb, details_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','active','archived')),
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE academy.products ENABLE ROW LEVEL SECURITY;
ALTER TABLE academy.products FORCE ROW LEVEL SECURITY;
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_policies WHERE schemaname='academy' AND tablename='products' AND policyname='tenant_isolation') THEN
    CREATE POLICY tenant_isolation ON academy.products USING (tenant = current_setting('academy.tenant',true)) WITH CHECK (tenant = current_setting('academy.tenant',true));
  END IF;
END $$;
GRANT SELECT,INSERT,UPDATE,DELETE ON academy.products TO academy_app;
INSERT INTO academy.schema_migrations(version) VALUES(8) ON CONFLICT DO NOTHING;
COMMIT;
