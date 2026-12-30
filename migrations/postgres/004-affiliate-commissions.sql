BEGIN;
CREATE TABLE IF NOT EXISTS academy.affiliate_commissions (
  id uuid PRIMARY KEY, tenant text NOT NULL REFERENCES academy.academies(id), affiliate_id uuid NOT NULL,
  payment_reference text NOT NULL, amount_cents bigint NOT NULL CHECK(amount_cents>=0),
  commission_cents bigint NOT NULL CHECK(commission_cents>=0), status text NOT NULL DEFAULT 'pending'
    CHECK(status IN ('pending','approved','paid','cancelled')), created_at timestamptz NOT NULL DEFAULT now(), paid_at timestamptz,
  UNIQUE(tenant,payment_reference), FOREIGN KEY(affiliate_id) REFERENCES academy.affiliates(id)
);
ALTER TABLE academy.affiliate_commissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE academy.affiliate_commissions FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON academy.affiliate_commissions USING (tenant = current_setting('academy.tenant',true)) WITH CHECK (tenant = current_setting('academy.tenant',true));
GRANT SELECT,INSERT,UPDATE,DELETE ON academy.affiliate_commissions TO academy_app;
INSERT INTO academy.schema_migrations(version) VALUES(4) ON CONFLICT DO NOTHING;
COMMIT;
