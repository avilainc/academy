BEGIN;

ALTER TABLE academy.products
  ADD COLUMN IF NOT EXISTS course_id uuid,
  ADD COLUMN IF NOT EXISTS affiliate_commission_bps integer CHECK(affiliate_commission_bps BETWEEN 0 AND 10000);
ALTER TABLE academy.subscriptions
  ADD COLUMN IF NOT EXISTS product_id uuid,
  ADD COLUMN IF NOT EXISTS grace_days integer NOT NULL DEFAULT 3 CHECK(grace_days BETWEEN 0 AND 90);
ALTER TABLE academy.payment_events
  ADD COLUMN IF NOT EXISTS error text NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS academy.access_grants (
  id uuid PRIMARY KEY, tenant text NOT NULL REFERENCES academy.academies(id),
  product_id uuid NOT NULL, course_id uuid NOT NULL,
  email text NOT NULL DEFAULT '', subject text NOT NULL DEFAULT '',
  subscription_id uuid, reference text NOT NULL,
  status text NOT NULL DEFAULT 'active' CHECK(status IN ('active','suspended','revoked')),
  owns_enrollment boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(tenant,reference),
  FOREIGN KEY(tenant,course_id) REFERENCES academy.courses(tenant,id)
);
CREATE INDEX IF NOT EXISTS access_grants_email ON academy.access_grants(tenant,email);

CREATE TABLE IF NOT EXISTS academy.affiliate_payouts (
  id uuid PRIMARY KEY, tenant text NOT NULL REFERENCES academy.academies(id), affiliate_id uuid NOT NULL,
  amount_cents bigint NOT NULL CHECK(amount_cents>=0), commissions integer NOT NULL,
  reference text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(tenant,reference)
);
ALTER TABLE academy.affiliate_commissions
  ADD COLUMN IF NOT EXISTS product_id uuid,
  ADD COLUMN IF NOT EXISTS available_at timestamptz,
  ADD COLUMN IF NOT EXISTS payout_id uuid;

DO $policies$
DECLARE table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY['access_grants','affiliate_payouts'] LOOP
    EXECUTE format('ALTER TABLE academy.%I ENABLE ROW LEVEL SECURITY',table_name);
    EXECUTE format('ALTER TABLE academy.%I FORCE ROW LEVEL SECURITY',table_name);
    IF NOT EXISTS (SELECT FROM pg_policies WHERE schemaname='academy' AND tablename=table_name AND policyname='tenant_isolation') THEN
      EXECUTE format('CREATE POLICY tenant_isolation ON academy.%I USING (tenant = current_setting(''academy.tenant'',true)) WITH CHECK (tenant = current_setting(''academy.tenant'',true))',table_name);
    END IF;
    EXECUTE format('GRANT SELECT,INSERT,UPDATE,DELETE ON academy.%I TO academy_app',table_name);
  END LOOP;
END
$policies$;

INSERT INTO academy.schema_migrations(version) VALUES(14) ON CONFLICT DO NOTHING;
COMMIT;
