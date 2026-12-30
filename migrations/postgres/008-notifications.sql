BEGIN;

CREATE TABLE IF NOT EXISTS academy.notifications (
  id uuid PRIMARY KEY,
  tenant text NOT NULL REFERENCES academy.academies(id) ON DELETE CASCADE,
  event text NOT NULL,
  recipient text NOT NULL,
  channel text NOT NULL DEFAULT 'email' CHECK (channel IN ('email','in_app','sms','whatsapp')),
  subject text NOT NULL DEFAULT '',
  body text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','sent','failed','skipped')),
  attempts integer NOT NULL DEFAULT 0,
  idempotency_key text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(tenant,idempotency_key)
);

CREATE TABLE IF NOT EXISTS academy.notification_preferences (
  tenant text NOT NULL REFERENCES academy.academies(id) ON DELETE CASCADE,
  subject text NOT NULL,
  email_enabled boolean NOT NULL DEFAULT true,
  in_app_enabled boolean NOT NULL DEFAULT true,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(tenant,subject)
);

CREATE TABLE IF NOT EXISTS academy.newsletter_campaigns (
  id uuid PRIMARY KEY,
  tenant text NOT NULL REFERENCES academy.academies(id) ON DELETE CASCADE,
  title text NOT NULL,
  subject text NOT NULL,
  body text NOT NULL,
  segment text NOT NULL DEFAULT 'all',
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','scheduled','sending','sent','cancelled')),
  scheduled_for timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE academy.notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE academy.notification_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE academy.newsletter_campaigns ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS notifications_tenant_isolation ON academy.notifications;
DROP POLICY IF EXISTS notification_preferences_tenant_isolation ON academy.notification_preferences;
DROP POLICY IF EXISTS newsletter_campaigns_tenant_isolation ON academy.newsletter_campaigns;
CREATE POLICY notifications_tenant_isolation ON academy.notifications USING (tenant = current_setting('academy.tenant', true)) WITH CHECK (tenant = current_setting('academy.tenant', true));
CREATE POLICY notification_preferences_tenant_isolation ON academy.notification_preferences USING (tenant = current_setting('academy.tenant', true)) WITH CHECK (tenant = current_setting('academy.tenant', true));
CREATE POLICY newsletter_campaigns_tenant_isolation ON academy.newsletter_campaigns USING (tenant = current_setting('academy.tenant', true)) WITH CHECK (tenant = current_setting('academy.tenant', true));
GRANT SELECT, INSERT, UPDATE, DELETE ON academy.notifications, academy.notification_preferences, academy.newsletter_campaigns TO academy_app;
INSERT INTO academy.schema_migrations(version) VALUES(9) ON CONFLICT DO NOTHING;
COMMIT;
